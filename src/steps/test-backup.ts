/**
 * Step 13 (optional) – run backup.sh once right now and show the result ("Back up now").
 *
 * While backup.sh runs it keeps /run/korektup.progress up to date (restic's progress). This step
 * shows it as a progress bar – for its own run, and also for a backup that is already running
 * (e.g. started by cron): then it only watches, esc returns and the backup keeps running.
 */
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { DEV, P } from "../constants.ts";
import { readBackupState, runningBackup, type BackupProgress } from "../config/backup-state.ts";
import { retentionLabel } from "../config/labels.ts";
import { cfg, repoUrl, S } from "../config/store.ts";
import { fill, t, template, tn, type MessageKey } from "../i18n/index.ts";
import { c } from "../lib/colors.ts";
import { fmtDuration, sleep } from "../lib/format.ts";
import { clean, escapeRe, truncate } from "../lib/text.ts";
import { repo } from "../services/restic.ts";
import { run } from "../system/process.ts";
import { record } from "../system/session.ts";
import { ask, CancelError, log, logWidth, StepError, task, type Widget } from "../ui/page.ts";
import { animate, progressBar } from "../ui/screen.ts";
import { confirm } from "../ui/widgets/index.ts";
import { backup } from "./state.ts";
import { defineStep } from "./types.ts";

/** Lines of the backup output worth showing afterwards (restic summary, warnings, result). */
function interesting(): RegExp {
  /** Fixed text before the first placeholder of a message. */
  const lead = (k: MessageKey) => escapeRe(template(k).split("{")[0]!.trim());
  const words = [
    escapeRe(t("script.tag.warn")), escapeRe(t("script.tag.error")),
    lead("script.log.mailSent"), lead("script.result.ok"), lead("script.result.warn"),
  ].filter(Boolean);
  return new RegExp(`^(Files:|Added to the repository|processed |snapshot .* saved)|${words.join("|")}`);
}

/**
 * The progress of a running backup in a few lines (used here and in the menu):
 *   Backing up · 42.0 % · about 0:35 left · for 1 min 05 s
 *   ━━━━━━━━━━━━━━━━━━━━━━━━  1.200 GiB of 10.000 GiB · 120 of 1000 files
 *   /data/coolify/…/file.txt
 */
export function progressLines(p: BackupProgress, w: number, now = Date.now()): string[] {
  const head = [c.accent(t(`progress.phase.${p.phase}` as const))];
  if (p.phase === "backup" && p.percent !== undefined) head.push(c.bold(`${p.percent.toFixed(1)} %`));
  if (p.phase === "backup" && p.eta) head.push(t("progress.eta", { eta: p.eta }));
  if (p.start) head.push(c.gray(t("progress.since", { duration: fmtDuration(Math.max(0, Math.round(now / 1000 - p.start))) })));
  const L = [truncate(head.join(c.faint("  ·  ")), w)];
  if (p.phase !== "backup") return L;
  const barW = Math.max(10, Math.min(30, w - 50));
  if (p.totalBytes && p.files !== undefined) {
    const amount = t("progress.amount", { bytes: p.bytes ?? "0 B", total: p.totalBytes, files: p.files, totalFiles: p.totalFiles ?? 0 });
    L.push(truncate(`${progressBar(p.percent ?? 0, 100, barW)}  ${amount}`, w));
  } else {
    const counted = p.files !== undefined ? t("progress.amountNoTotal", { files: p.files, bytes: p.bytes ?? "0 B" }) : "";
    L.push(truncate(`${progressBar(0, 100, barW)}  ${c.gray(t("progress.counting"))}${counted ? "  " + counted : ""}`, w));
  }
  if (p.errors) L.push(c.yellow(tn("progress.errors", p.errors)));
  if (p.file) L.push(c.gray(truncate(p.file, w)));
  return L;
}

/** DEV: a made-up run, so the progress bar can be seen without restic. */
function* devProgress(): Generator<BackupProgress> {
  const start = Math.floor(Date.now() / 1000);
  const base = { pid: process.pid, start };
  yield { ...base, phase: "paths" };
  yield { ...base, phase: "backup", files: 3120, bytes: "412.000 MiB", errors: 0, file: "/data/coolify/databases/postgres/base/16384/2619" };
  for (let i = 1; i <= 20; i++) {
    const pct = i * 5;
    yield {
      ...base, phase: "backup", percent: pct, eta: `0:${String(Math.max(0, 40 - i * 2)).padStart(2, "0")}`,
      files: Math.round(48211 * pct / 100), bytes: `${(6.214 * pct / 100).toFixed(3)} GiB`, totalFiles: 48211, totalBytes: "6.214 GiB", errors: 0,
      file: `/data/coolify/applications/app-${i}/storage/cache/data-${i * 37}.bin`,
    };
  }
  yield { ...base, phase: "retention" };
  yield { ...base, phase: "finish" };
}

/** Shows a backup that is already running until it ends (true) or the user presses esc (false). */
async function watch(): Promise<boolean> {
  log.info(t("progress.attach"));
  let timer: ReturnType<typeof setInterval> | null = null;
  let live = runningBackup();
  const w: Widget<boolean> = {
    render: (width) => (live ? progressLines(live, width - 4) : [c.gray(t("progress.finished"))]).map((l) => `  ${l}`),
    key: (k, done) => { if (k.name === "escape" || k.name === "enter" || k.name === "q") done(false); },
    hints: t("progress.hints"),
    attach: (done) => {
      timer = setInterval(() => { live = runningBackup(); if (!live) done(true); }, 1000);
    },
  };
  animate(true);
  try { return await ask(w); }
  finally { if (timer) clearInterval(timer); animate(false); }
}

/** After a backup that was only watched: its result from the state file. */
function reportState() {
  const st = readBackupState();
  backup.state = st;
  if (!st) { log.ok(t("progress.finished")); return; }
  if (st.status === "ok") log.ok(st.message ?? t("script.result.ok"));
  else if (st.status === "warn") log.warn(st.message ?? t("script.result.warn"));
  else log.err(st.message ?? t("steps.test.failed", { code: 1 }));
}

export const testBackup = defineStep({
  id: "test", deps: ["script", "repo"], local: true, optional: true, free: true, invalidates: ["repo"],
  touches: () => [t("steps.test.touches"), P.log],
  async check() {
    if (!repo.info) return { state: "ready", note: t("steps.test.notTested") };
    return repo.info.count > 0
      ? { state: "done", note: t("steps.test.snapshots", { n: repo.info.count }) }
      : { state: "ready", note: t("steps.test.noSnapshot") };
  },
  async run(auto) {
    // A backup is already running (cron or another session): show it instead of starting a second one.
    if (runningBackup()) {
      if (await watch()) reportState();
      else log.info(t("progress.keepsRunning"));
      return;
    }
    if (!auto && !(await confirm(t("steps.test.confirm"), true))) throw new CancelError();
    const lines: string[] = [];
    const r = await task(t("steps.test.running"), async (tc) => {
      if (DEV) {
        const out = [
          fill(template("script.log.starting"), { n: cfg.paths?.length || 14, repo: repoUrl() }), "Files:       48211 new,     0 changed,     0 unmodified",
          "Added to the repository: 1.902 GiB (812.4 MiB stored)", "processed 48211 files, 6.214 GiB in 2:41", "snapshot 4f2a9c1e saved",
          fill(template("script.log.retention"), { retention: retentionLabel(S()) }),
          fill(template("script.log.finished"), { message: t("script.result.ok"), s: 175, snapshot: "4f2a9c1e" }),
        ];
        let i = 0;
        for (const p of devProgress()) {
          tc.extra(progressLines(p, logWidth() - 4));
          // The output lines appear where the real run prints them: start, after the backup, at the end.
          if (p.phase === "backup" && i === 0) { tc.detail(out[0]!); lines.push(out[i++]!); }
          if (p.phase === "retention") while (i < 5) { tc.detail(out[i]!); lines.push(out[i++]!); }
          await sleep(p.phase === "backup" ? 250 : 600);
        }
        while (i < out.length) { tc.detail(out[i]!); lines.push(out[i++]!); }
        return { code: 0, out: "", err: "" };
      }
      if (!existsSync(P.log)) writeFileSync(P.log, "", { mode: 0o600 });
      const poll = setInterval(() => { const p = runningBackup(); tc.extra(p ? progressLines(p, logWidth() - 4) : []); }, 500);
      try {
        return await run("bash", [P.script], {
          onLine: (l) => { const x = clean(l); tc.detail(x); lines.push(x); try { appendFileSync(P.log, x + "\n"); } catch { /* ignore */ } },
        });
      } finally { clearInterval(poll); }
    });
    const re = interesting();
    for (const l of lines.filter((x) => re.test(x.replace(/^\[[^\]]*\] /, ""))).slice(-8)) log.sub(c.gray(l));
    if (r.code !== 0) throw new StepError(t("steps.test.failed", { code: r.code }), lines.slice(-6));
    record(t("steps.test.record"));
  },
});
