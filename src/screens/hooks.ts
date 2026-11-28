/**
 * Settings → "Own scripts": the pre-/post-backup hooks in /opt/korektup/hooks.
 *
 * backup.sh runs them only if they are regular, executable files owned by root that nobody else
 * can write (otherwise refused with a warning). korektup never writes their content except for
 * an empty template – what they do is up to the server's admin.
 */
import { existsSync, lstatSync } from "node:fs";
import { DEV, P } from "../constants.ts";
import { t } from "../i18n/index.ts";
import { c } from "../lib/colors.ts";
import { secureDir, writeFileAct } from "../system/fs.ts";
import { emit, log } from "../ui/page.ts";
import { confirm } from "../ui/widgets/index.ts";

export const HOOKS = ["pre-backup", "post-backup"] as const;
export type Hook = (typeof HOOKS)[number];

export type HookState = "none" | "active" | "unsafe";

/** Same rules as run_hook in backup.sh: regular file, executable, owned by root, no g/o write. */
export function hookState(file: string): HookState {
  let st: ReturnType<typeof lstatSync>;
  try { st = lstatSync(file); } catch { return "none"; }
  if (!st.isFile() || (st.mode & 0o100) === 0 || (st.mode & 0o022) !== 0) return "unsafe";
  if (!DEV && st.uid !== 0) return "unsafe";
  return "active";
}

const hookFile = (h: Hook) => `${P.hooksDir}/${h}`;

export function hooksSummary(): string {
  const active = HOOKS.filter((h) => hookState(hookFile(h)) === "active");
  const unsafe = HOOKS.filter((h) => hookState(hookFile(h)) === "unsafe");
  if (unsafe.length) return c.red(t("settings.hooks.unsafe", { names: unsafe.join(", ") }));
  return active.length ? active.join(", ") : c.gray(t("common.off"));
}

const template = (h: Hook) => [
  "#!/usr/bin/env bash",
  `# korektup ${h} – ${t(h === "pre-backup" ? "settings.hooks.templatePre" : "settings.hooks.templatePost")}`,
  "# KOREKTUP_HOOK=pre-backup|post-backup  KOREKTUP_STATUS=ok|warn|fail  KOREKTUP_SNAPSHOT=<id>",
  "set -euo pipefail",
  "",
  "exit 0",
  "",
].join("\n");

/** Shows the hooks and their rules; offers to create the missing ones as empty templates. */
export async function hooksMenu() {
  emit("");
  for (const h of HOOKS) {
    const st = hookState(hookFile(h));
    const mark = st === "active" ? c.green("✔") : st === "unsafe" ? c.red("✘") : c.gray("○");
    emit(`   ${mark} ${hookFile(h)}  ${c.gray(t(`settings.hooks.state.${st}` as const))}`);
  }
  emit("");
  log.info(t("settings.hooks.pre"));
  log.info(t("settings.hooks.post"));
  log.sub(c.gray(t("settings.hooks.rules")));
  log.sub(c.gray(t("settings.hooks.env")));
  const missing = HOOKS.filter((h) => hookState(hookFile(h)) === "none");
  if (!missing.length) return;
  if (!(await confirm(t("settings.hooks.create", { names: missing.join(", ") }), false))) return;
  await secureDir(P.hooksDir, 0o700);
  for (const h of missing) {
    if (!DEV && existsSync(hookFile(h))) continue;
    await writeFileAct(hookFile(h), template(h), 0o700);
    log.ok(t("settings.hooks.created", { file: hookFile(h) }));
  }
}
