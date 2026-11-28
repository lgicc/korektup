/**
 * Recovery info (Settings → Recovery info, and the hint at the end of the setup): everything that
 * is needed to get the backups back when this server is gone – and that therefore must be kept
 * somewhere else (password manager, printed).
 *
 *   Storage Box access · repository · repository password · the name the backups are kept under
 *   + the steps for a new server, and the restic command for any other machine
 */
import { HOST_SAFE, HOSTNAME, REPO } from "../constants.ts";
import { repoPathLabel } from "../config/labels.ts";
import { REPO_HOME } from "../config/schema.ts";
import { cfg } from "../config/store.ts";
import { t } from "../i18n/index.ts";
import { c } from "../lib/colors.ts";
import { pad, vis, wrap } from "../lib/text.ts";
import { storedPassword } from "../steps/password.ts";
import { ask, log, withPage, type Widget } from "../ui/page.ts";
import { box, out } from "../ui/screen.ts";

/** restic's URL form (needed for the port) – usable on any machine, without korektup's SSH config. */
export function resticUrl(o: { user?: string; host?: string; port?: number; repoPath?: string } = cfg): string {
  const path = !o.repoPath || o.repoPath === REPO_HOME ? "." : o.repoPath;
  return `sftp://${o.user ?? "?"}@${o.host ?? "?"}:${o.port ?? 23}/${path}`;
}

/** The recovery sheet as plain text lines (also what is copied). */
export function recoverySheet(pw: string, date = new Date()): string[] {
  const rows: [string, string][] = [
    [t("recovery.box"), t("recovery.boxValue", { user: cfg.user ?? "?", host: cfg.host ?? "?", port: cfg.port ?? 23 })],
    [t("recovery.repo"), repoPathLabel(cfg.repoPath ?? "restic-coolify")],
    [t("recovery.password"), pw],
    [t("recovery.name"), cfg.hostTag ?? HOST_SAFE],
  ];
  const w = Math.max(...rows.map(([l]) => vis(l))) + 2;
  return [
    t("recovery.sheetTitle", { server: HOSTNAME, date: date.toISOString().slice(0, 10) }),
    "",
    ...rows.map(([l, v]) => `${pad(l, w)}${v}`),
    "",
    t("recovery.boxPassword"),
    "",
    t("recovery.stepsTitle"),
    `  1. ${t("recovery.step1")}`,
    `     curl -fsSL https://github.com/${REPO}/releases/latest/download/install.sh | sudo bash`,
    `  2. ${t("recovery.step2")}`,
    `  3. ${t("recovery.step3")}`,
    "",
    t("recovery.manualTitle"),
    `  restic -r ${resticUrl()} snapshots`,
    `  restic -r ${resticUrl()} restore latest --target /root/restore`,
  ];
}

/** Shows the sheet only while it is open; c copies it (OSC 52) – like the password display. */
function sheetWidget(lines: string[]): Widget<void> {
  let copied = false;
  return {
    hints: t("ui.secret.hints"),
    summary: () => `   ${c.green("✔")} ${t("recovery.summary")}`,
    render(w) {
      const width = Math.min(w - 4, 96);
      const body = lines.flatMap((l) => (l ? wrap(l, width - 4) : [""]));
      return [
        ...box([...body, "", c.yellow(t("recovery.keepElsewhere"))], { title: c.bold(t("recovery.title")), color: c.yellow, width }).split("\n"),
        copied ? c.green(`  ✔ ${t("ui.secret.copied")}`) : c.gray(`  ${t("ui.secret.disappears")}`),
      ];
    },
    key(k, done) {
      if (k.name === "c") { out.write(`\x1b]52;c;${Buffer.from(lines.join("\n") + "\n").toString("base64")}\x07`); copied = true; }
      else if (k.name === "enter" || k.name === "escape") done();
    },
  };
}

/** Shows the recovery info on the current page. */
export async function showRecovery(): Promise<void> {
  const pw = storedPassword();
  if (!cfg.host || !pw) { log.warn(t("recovery.notSetUp")); return; }
  await ask(sheetWidget(recoverySheet(pw)));
}

/** Settings → Recovery info, on its own page. */
export const recoveryScreen = () => withPage(t("recovery.title"), showRecovery);
