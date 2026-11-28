import { closeSync, openSync, writeSync } from "node:fs";
import { DEV, P } from "../constants.ts";
import { readBackupState, runningBackup, type BackupProgress } from "../config/backup-state.ts";
import { retentionLabel } from "../config/labels.ts";
import { cfg, repoUrl, S } from "../config/store.ts";
import { fill, t, template, tn, type MessageKey } from "../i18n/index.ts";
import { c } from "../lib/colors.ts";
import { fmtBytes, fmtDuration, sleep } from "../lib/format.ts";
import { clean, escapeRe, truncate } from "../lib/text.ts";
import { repo } from "../services/restic.ts";
import { run } from "../system/process.ts";
import { record } from "../system/session.ts";
import { ask, CancelError, log, logWidth, StepError, task, type Widget } from "../ui/page.ts";
import { animate, progressBar } from "../ui/screen.ts";
import { confirm } from "../ui/widgets/index.ts";
import { backup } from "./state.ts";
import { defineStep } from "./types.ts";

function interesting(): RegExp {
  const lead = (k: MessageKey) => escapeRe(template(k).split("{")[0]!.trim());
  const words = [
    escapeRe(t("script.tag.warn")), escapeRe(t("script.tag.error")),
    lead("script.log.mailSent"), lead("script.result.ok"), lead("script.result.warn"),
  ].filter(Boolean);
  return new RegExp(`^(Files:|Added to the repository|processed |snapshot .* saved)|${words.join("|")}`);
}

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
  if (p.upload) {
    const rate = p.upload.rate !== undefined ? c.faint("  ·  ") + `${fmtBytes(p.upload.rate)}/s` : "";
    L.push(truncate(`${c.accent("↑")} ${t("progress.uploaded", { bytes: fmtBytes(p.upload.bytes) })}${rate}`, w));
  }
  if (p.errors) L.push(c.yellow(tn("progress.errors", p.errors)));
  // restic has read everything but keeps sending what it buffered, the last file is long done
  if (p.totalBytes && (p.percent ?? 0) >= 100) L.push(c.gray(truncate(t("progress.uploadRest"), w)));
  else if (p.file) L.push(c.gray(truncate(p.file, w)));
  return L;
}

function* devProgress(): Generator<BackupProgress> {
  const start = Math.floor(Date.now() / 1000);
  const base = { pid: process.pid, start };
  yield { ...base, phase: "paths" };
  yield { ...base, phase: "backup", files: 3120, bytes: "412.000 MiB", errors: 0, file: "/data/coolify/databases/postgres/base/16384/2619" };
  const rate = 14.5 * 1024 ** 2;
  for (let i = 1; i <= 26; i++) {
    const pct = Math.min(100, i * 5);
    yield {
      ...base, phase: "backup", percent: pct, eta: pct < 100 ? `0:${String(Math.max(0, 40 - i * 2)).padStart(2, "0")}` : undefined,
      files: Math.round(48211 * pct / 100), bytes: `${(6.214 * pct / 100).toFixed(3)} GiB`, totalFiles: 48211, totalBytes: "6.214 GiB", errors: 0,
      file: `/data/coolify/applications/app-${i}/storage/cache/data-${i * 37}.bin`,
      upload: { bytes: Math.min(i, 24) * 0.075 * 1024 ** 3, rate: i > 1 && i <= 24 ? rate : undefined },
    };
  }
  yield { ...base, phase: "retention" };
  yield { ...base, phase: "finish" };
}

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
          if (p.phase === "backup" && i === 0) { tc.detail(out[0]!); lines.push(out[i++]!); }
          if (p.phase === "retention") while (i < 5) { tc.detail(out[i]!); lines.push(out[i++]!); }
          await sleep(p.phase === "backup" ? 250 : 600);
        }
        while (i < out.length) { tc.detail(out[i]!); lines.push(out[i++]!); }
        return { code: 0, out: "", err: "" };
      }
      let fd: number | null = null;
      try { fd = openSync(P.log, "a", 0o600); } catch { /* shown on screen anyway */ }
      const poll = setInterval(() => { const p = runningBackup(); tc.extra(p ? progressLines(p, logWidth() - 4) : []); }, 500);
      try {
        return await run("bash", [P.script], {
          onLine: (l) => {
            const x = clean(l);
            tc.detail(x);
            lines.push(x);
            if (fd !== null) try { writeSync(fd, x + "\n"); } catch { /* ignore */ }
          },
        });
      } finally {
        clearInterval(poll);
        if (fd !== null) closeSync(fd);
      }
    });
    const re = interesting();
    for (const l of lines.filter((x) => re.test(x.replace(/^\[[^\]]*\] /, ""))).slice(-8)) log.sub(c.gray(l));
    if (r.code !== 0) throw new StepError(t("steps.test.failed", { code: r.code }), lines.slice(-6));
    record(t("steps.test.record"));
  },
});
