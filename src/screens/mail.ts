/**
 * E-mail reports (optional) – configured from the settings, not part of the setup.
 * Changes here are applied immediately: smtp.conf is written and backup.sh regenerated.
 */
import { existsSync } from "node:fs";
import { DEV, HOST_SAFE, HOSTNAME, P } from "../constants.ts";
import { mailModeLabel, mailModeOptions, retentionLabel } from "../config/labels.ts";
import { RE_HOST, RE_MAIL, RE_SMTP_USER, type MailCfg } from "../config/schema.ts";
import { cfg, repoUrl, S, saveConfig } from "../config/store.ts";
import { t } from "../i18n/index.ts";
import { c } from "../lib/colors.ts";
import { clock, nowStr, timeZone } from "../lib/format.ts";
import { readSafe, which } from "../lib/fsutil.ts";
import { lastLines, pad, vis } from "../lib/text.ts";
import { sendMail, smtpConf, smtpPasswordFrom } from "../services/mail.ts";
import { regenerate } from "../steps/state.ts";
import { removeAct, secureDir, writeFileAct } from "../system/fs.ts";
import { record } from "../system/session.ts";
import { log, StepError, task } from "../ui/page.ts";
import { confirm, fill, select, type Get } from "../ui/widgets/index.ts";

const validPort = (v: string) => (/^\d+$/.test(v) && +v > 0 && +v < 65536 ? null : t("validate.port"));

/** One-line state for the settings form and the dashboard. */
export function mailSummary(): string {
  const m = cfg.mail;
  if (!m) return t("mail.notSetUp");
  if (!existsSync(P.smtp) && !DEV) return t("mail.credentialsMissing");
  if (m.mode === "off") return mailModeLabel("off");
  return `${m.to.join(", ")} · ${mailModeLabel(m.mode)}`;
}

const splitList = (v: string) => v.split(",").map((x) => x.trim()).filter(Boolean);
const STD_PORT = { starttls: "587", tls: "465" } as const;

/** All SMTP fields in one form (tab between them); changing an existing setup starts from its values. */
async function askMail(old = cfg.mail): Promise<{ m: MailCfg; password: string }> {
  const stored = old ? smtpPasswordFrom(readSafe(P.smtp)) : null;
  /** The stored password is kept if the user is unchanged and the field is left empty. */
  const kept = (get: Get) => (stored !== null && old?.user === get("user") ? stored : null);
  const v = await fill({
    message: t("mail.formTitle"),
    submitLabel: t("mail.submit"),
    summary: (get) => `   ${c.green("✔")} ${t("mail.summary", { server: `${get("user") ? get("user") + " @ " : ""}${get("host")}:${get("port")}` })}`,
    fields: [
      {
        id: "host", label: t("mail.server"), value: old?.host, placeholder: "smtp.example.com",
        validate: (x) => (RE_HOST.test(x.toLowerCase()) && x.includes(".") ? null : t("validate.hostname")),
      },
      {
        id: "security", label: t("mail.security"), value: old?.security ?? "starttls",
        options: [
          { label: "STARTTLS", value: "starttls", hint: t("mail.starttlsHint") },
          { label: "TLS (SMTPS)", value: "tls", hint: t("mail.tlsHint") },
        ],
        // a standard port follows the encryption; a custom one stays
        onChange: (get, set) => { if (Object.values(STD_PORT).includes(get("port") as "587")) set("port", ""); },
      },
      {
        id: "port", label: t("mail.port"), value: old ? String(old.port) : undefined,
        default: (get) => STD_PORT[get("security") as MailCfg["security"]], validate: validPort,
      },
      {
        id: "user", label: t("mail.user"), value: old?.user, placeholder: "backup@example.com", optional: () => true,
        hint: () => t("mail.userHint"),
        validate: (x) => (RE_SMTP_USER.test(x) ? null : t("validate.smtpUser")),
      },
      {
        id: "password", label: t("mail.password"), mask: true, hidden: (get) => !get("user"),
        optional: (get) => kept(get) !== null,
        hint: (get) => (kept(get) !== null ? t("mail.passwordKeep") : t("mail.passwordHint")),
      },
      {
        id: "from", label: t("mail.from"), value: old?.from, placeholder: "backup@example.com",
        default: (get) => (RE_MAIL.test(get("user")) ? get("user") : undefined),
        validate: (x) => (RE_MAIL.test(x) ? null : t("validate.email")),
      },
      {
        id: "to", label: t("mail.to"), value: old?.to.join(", "), default: (get) => get("from"),
        hint: () => t("mail.toHint"),
        validate: (x) => {
          const l = splitList(x);
          return l.length && l.length <= 10 && l.every((y) => RE_MAIL.test(y)) ? null : t("validate.emails");
        },
      },
      { id: "mode", label: t("mail.when"), value: old?.mode ?? "always", options: mailModeOptions() },
    ],
  });
  const user = v.user!;
  const password = user ? v.password! || kept(() => user) || "" : "";
  return {
    m: {
      host: v.host!.toLowerCase(), port: Number(v.port), security: v.security as MailCfg["security"], user,
      from: v.from!, to: splitList(v.to!), mode: v.mode as MailCfg["mode"],
    },
    password,
  };
}

async function saveMail(m: MailCfg, password: string) {
  await secureDir(P.installDir);
  await writeFileAct(P.smtp, smtpConf(m, password), 0o600);
  cfg.mail = m;
  await saveConfig();
  await regenerate(t("mail.reasonSetup"));
  log.ok(`${t("mail.saved")} ${c.gray(`(${P.smtp}, ${t("mail.rootOnly")})`)}`);
  record(t("mail.recordSetup", { to: m.to.join(", "), mode: mailModeLabel(m.mode) }));
}

export async function sendTestMail() {
  if (!which("curl") && !DEV) throw new StepError(t("mail.noCurl"), ["apt install curl"]);
  const m = cfg.mail!;
  const s = S();
  const rows: [string, string][] = [
    [t("mail.test.server"), HOSTNAME],
    [t("mail.test.repository"), repoUrl()],
    [t("mail.test.schedule"), t("mail.test.daily", { time: clock(s.backupTime), tz: timeZone() })],
    [t("mail.test.retention"), retentionLabel(s)],
    [t("mail.test.reports"), mailModeLabel(m.mode)],
  ];
  const w = Math.max(...rows.map(([l]) => vis(l))) + 2;
  const body = [t("mail.test.intro"), "", ...rows.map(([l, v]) => pad(l + ":", w) + v), "", t("mail.test.outro"), ""].join("\n");
  const r = await task(t("mail.sendingTest", { to: m.to.join(", ") }), () =>
    sendMail(`[korektup] TEST - ${HOST_SAFE} - ${nowStr().slice(0, 16)}`, body),
  ).catch((e) => ({ code: 1, out: "", err: String((e as Error).message) }));
  if (r.code !== 0) {
    throw new StepError(t("mail.sendFailed", { detail: lastLines(r.err, 2) || t("common.exitCode", { code: r.code }) }), [
      t("mail.hintCredentials"), t("mail.hintPort"), t("mail.hintSender"),
    ]);
  }
  log.ok(DEV ? t("mail.devSent") : t("mail.sent"));
}

/** Settings → E-mail reports: set up, or test / change / pause / remove existing reports. */
export async function mailMenu() {
  let action = "setup";
  if (cfg.mail && (existsSync(P.smtp) || DEV)) {
    action = await select(t("mail.title"), [
      { label: t("mail.actions.test"), value: "test", hint: t("mail.actions.testHint", { to: cfg.mail.to.join(", ") }) },
      { label: t("mail.actions.mode"), value: "mode", hint: t("mail.actions.modeHint", { mode: mailModeLabel(cfg.mail.mode) }) },
      { label: t("mail.actions.setup"), value: "setup", hint: `${cfg.mail.user || t("mail.actions.noAuth")} @ ${cfg.mail.host}:${cfg.mail.port}` },
      { label: t("mail.actions.remove"), value: "remove", hint: t("mail.actions.removeHint") },
    ]);
  } else {
    log.info(t("mail.intro"));
  }
  if (action === "remove") {
    if (!(await confirm(t("mail.confirmRemove"), false))) return;
    await removeAct(P.smtp);
    cfg.mail = undefined;
    await saveConfig();
    await regenerate(t("mail.reasonRemoved"));
    log.ok(t("mail.removed"));
    record(t("mail.reasonRemoved"));
    return;
  }
  if (action === "mode") {
    const m = cfg.mail!;
    const modes = mailModeOptions();
    m.mode = await select(t("mail.whenQuestion"), modes, modes.findIndex((x) => x.value === m.mode));
    await saveConfig();
    await regenerate(t("mail.reasonMode"));
    record(t("mail.recordMode", { mode: mailModeLabel(m.mode) }));
    return;
  }
  if (action === "setup") {
    const { m, password } = await askMail();
    await saveMail(m, password);
    if (!(await confirm(t("mail.sendTestNow"), true))) return;
  }
  await sendTestMail();
}
