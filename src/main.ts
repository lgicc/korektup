#!/usr/bin/env bun
/**
 * korektup – encrypted restic backups of a Coolify server to a Hetzner Storage Box.
 *
 *   korektup               first start: setup wizard · afterwards: menu (full-screen, as root)
 *   korektup setup         run the setup wizard again (answers prefilled)
 *   korektup --rescan      for cron: add new folders/volumes to the backup
 *   korektup --status      status as text (exit code 1 if the last backup failed or is overdue)
 *   korektup upgrade       update to the latest release (--auto: for cron, only if switched on)
 *   korektup uninstall     remove korektup from this server (the backups stay on the Storage Box)
 *   DEV=1 korektup         simulation – nothing is changed
 *
 * Build:  bun run build   →  dist/korektup-linux-x64 (standalone, no bun needed on the server)
 */
import { rescanCommand } from "./commands/rescan.ts";
import { guardCommand } from "./commands/guard.ts";
import { interactiveCommand } from "./commands/setup.ts";
import { statusCommand } from "./commands/status.ts";
import { postUpgradeCommand, upgradeCommand } from "./commands/upgrade.ts";
import { fatal } from "./commands/util.ts";
import { ARGS, COMPILED, DEV, REPO, SAFE_PATH, VERSION } from "./constants.ts";
import { cfg } from "./config/store.ts";
import { detectLocale, isLocale, setLocale, t } from "./i18n/index.ts";
import { c } from "./lib/colors.ts";
import { clean } from "./lib/text.ts";
import { uiReset } from "./ui/screen.ts";

function usage() {
  console.log(`korektup v${VERSION} – restic → Hetzner Storage Box

  korektup               ${t("cli.usage.menu")}
  korektup setup         ${t("cli.usage.setup")}
  korektup --rescan      ${t("cli.usage.rescan")}
  korektup --status      ${t("cli.usage.status")}
                         ${t("cli.usage.statusFull")}
  korektup upgrade       ${t("cli.usage.upgrade", { repo: REPO })}
                         ${t("cli.usage.force")}
                         ${t("cli.usage.auto")}
  korektup uninstall     ${t("cli.usage.uninstall")}
  korektup --version     ${t("cli.usage.version")}
  DEV=1 korektup         ${t("cli.usage.dev")}
  KOREKTUP_LANG=de       ${t("cli.usage.lang")}
`);
}

async function main() {
  // Language: KOREKTUP_LANG beats the stored setting, which beats the terminal's locale.
  const forced = (process.env.KOREKTUP_LANG ?? "").trim().toLowerCase();
  const stored = cfg.settings?.language;
  setLocale(isLocale(forced) ? forced : isLocale(stored) ? stored : detectLocale());

  if (ARGS.includes("--help") || ARGS.includes("-h")) { usage(); return; }
  if (ARGS.includes("--version") || ARGS.includes("-v")) { console.log(VERSION); return; }
  const upgrade = ARGS.includes("upgrade") || ARGS.includes("--upgrade");
  const setup = ARGS.includes("setup") || ARGS.includes("--setup");
  const uninstall = ARGS.includes("uninstall") || ARGS.includes("--uninstall");
  const known = ["--rescan", "--status", "--retention-guard", "setup", "--setup", "upgrade", "--upgrade", "--post-upgrade", "uninstall", "--uninstall", ...(upgrade ? ["--force", "--auto"] : []), ...(ARGS.includes("--status") ? ["--full"] : [])];
  const unknown = ARGS.find((a) => !known.includes(a));
  if (unknown) { usage(); fatal(t("cli.unknownOption", { option: clean(unknown) })); }

  // korektup is one executable. The sources (`bun src/main.ts`) are for development: they may
  // simulate (DEV=1) and show the status, but never set up or change a real server.
  if (!COMPILED && !DEV && !ARGS.includes("--status")) fatal(t("cli.sourceNeedsDev"), t("cli.sourceNeedsDevHint"));

  // As root, never run programs from a foreign PATH, and create everything readable for root only.
  if (!DEV && process.platform === "linux") process.env.PATH = SAFE_PATH;
  try { process.umask(0o077); } catch { /* not available everywhere */ }

  if (ARGS.includes("--retention-guard")) process.exit(await guardCommand());
  if (ARGS.includes("--rescan")) process.exit(await rescanCommand());
  if (ARGS.includes("--status")) process.exit(await statusCommand());
  if (upgrade) process.exit(await upgradeCommand());
  if (ARGS.includes("--post-upgrade")) process.exit(await postUpgradeCommand());
  await interactiveCommand({ wizard: setup, uninstall });
}

if (import.meta.main) {
  main().catch((e) => {
    uiReset();
    console.error(c.red(`\n✘ ${t("cli.unexpectedError")} `) + ((e as Error)?.stack ?? String(e)));
    process.exit(1);
  });
}
