/**
 * Drives the real setup wizard without a terminal – run as its own process with DEV=1 (so
 * nothing is written), see tests/wizard.test.ts:
 *
 *   DEV=1 KOREKTUP_LANG=en bun tests/helpers/wizard-driver.ts <scenario>
 *
 * The UI runs "suspended": widgets work, nothing is drawn. Each step of a scenario waits for a
 * widget whose rendered text matches, then presses keys. Prints one JSON line with the result,
 * everything the pages showed and the changes the session recorded.
 */
import { DEV } from "../../src/constants.ts";
import { setLocale } from "../../src/i18n/index.ts";
import { strip } from "../../src/lib/text.ts";
import { wizard } from "../../src/screens/wizard.ts";
import { actions } from "../../src/system/session.ts";
import type { Key } from "../../src/ui/keys.ts";
import { activePage, Page } from "../../src/ui/page.ts";
import { ui } from "../../src/ui/screen.ts";

if (!DEV) { console.log(JSON.stringify({ error: "DEV=1 required" })); process.exit(2); }
setLocale("en");
ui.active = true;
ui.suspended = true;

const shown: string[] = [];
const push = Page.prototype.push;
Page.prototype.push = function (text: string) { shown.push(strip(text)); push.call(this, text); };

const K = (name: string): Key => ({ name });
/** Typed text, then keys by name ("enter", "escape", …) or single characters ("y"). */
type Press = string | Key;

async function widgetText(match: RegExp, timeout = 30000): Promise<string> {
  const end = Date.now() + timeout;
  for (;;) {
    const w = activePage()?.widget;
    const text = w ? strip(w.w.render(120, 40).join("\n")) : "";
    if (w && match.test(text)) return text;
    if (Date.now() > end) throw new Error(`timeout waiting for ${match} – last widget: ${text.slice(0, 300) || "(none)"}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

async function answer(match: RegExp, ...keys: Press[]) {
  await widgetText(match);
  const page = activePage()!;
  for (const k of keys) {
    if (typeof k !== "string") page.key(k);
    else if (k.length === 1) page.key({ name: k.toLowerCase(), ch: k });
    else for (const ch of k) page.key({ name: ch === " " ? "space" : ch.toLowerCase(), ch });
  }
  await new Promise((r) => setTimeout(r, 5));
}
const enter = K("enter"), esc = K("escape"), down = K("down");

/** The Storage Box section with a host that answers immediately (connection refused). */
async function box() {
  await answer(/Storage Box host/i, "127.0.0.1", enter);
  await answer(/user/i, enter);
  await answer(/port/i, enter);
  await answer(/repository/i, "restic-test", enter);
  await answer(/password/i, "box-pw", enter);
}

const scenarios: Record<string, () => Promise<unknown>> = {
  /** All questions answered, review → start, everything runs (simulated). */
  async happy() {
    const run = wizard({ firstRun: true, fromMenu: false });
    await answer(/Language/, enter);
    await box();
    await answer(/Generate a random password/, enter);          // repository password: generate
    await answer(/What should be backed up/, enter);                             // paths: take the preselection
    await answer(/Recommended|Keep/i, enter);                    // schedule
    await answer(/first backup right after/, "n");                           // no test backup
    await answer(/Start/, enter);                                // review → start
    await answer(/restic repository password/i, enter);          // the generated password is shown once
    await answer(/Exit|menu/i, enter);
    return run;
  },
  /** esc on the first question, "really cancel" → yes: nothing runs. */
  async cancelEarly() {
    const run = wizard({ firstRun: true, fromMenu: false });
    await answer(/Language/, esc);
    await answer(/cancel/i, "y");
    return run;
  },
  /** All answers given, then "cancel" in the review: nothing may be changed. */
  async cancelInReview() {
    const run = wizard({ firstRun: true, fromMenu: false });
    await answer(/Language/, enter);
    await box();
    await answer(/Generate a random password/, enter);
    await answer(/What should be backed up/, enter);
    await answer(/Recommended|Keep/i, enter);
    await answer(/first backup right after/, "n");
    await answer(/Start/, "7");                                  // 7 = cancel
    return run;
  },
  /** Own password, repeated wrongly: the error is shown and the question comes again. */
  async passwordMismatch() {
    const run = wizard({ firstRun: true, fromMenu: false });
    await answer(/Language/, enter);
    await box();
    await answer(/Generate a random password/, down, enter);    // enter my own
    await answer(/Repository password/, "secret-one", enter);
    await answer(/Repeat/, "secret-two", enter);
    await answer(/Generate a random password/, down, enter);    // asked again
    await answer(/Repository password/, "secret-one", enter);
    await answer(/Repeat/, "secret-one", enter);
    await answer(/What should be backed up/, enter);
    await answer(/Recommended|Keep/i, enter);
    await answer(/first backup right after/, "n");
    await answer(/Start/, "7");
    return run;
  },
  /** The review can change a section; the new answer is used. */
  async changeInReview() {
    const run = wizard({ firstRun: true, fromMenu: false });
    await answer(/Language/, enter);
    await box();
    await answer(/Generate a random password/, enter);
    await answer(/What should be backed up/, enter);
    await answer(/Recommended|Keep/i, enter);
    await answer(/first backup right after/, "n");
    await answer(/Start/, "6");                                  // 6 = change "test backup"
    await answer(/first backup right after/, "y");
    await answer(/Start/, "7");
    return run.then((r) => ({ r }));
  },
};

/** Menu → Restore with DEV example data: one app from the list (its data and saved image) into a new folder. */
scenarios.restore = async () => {
  const { restoreScreen } = await import("../../src/screens/restore.ts");
  const run = restoreScreen();
  await answer(/Which backup/, enter);
  await answer(/What do you want to restore/, enter);          // apps, databases and volumes
  await answer(/Select what to restore/, "k8s3j2wq", down, down, K("space"), enter); // search, the app group: all of it
  await answer(/Where to/, enter);                              // into a new folder
  await answer(/Target folder/, enter);                         // suggested folder
  await answer(/Start the restore/, enter);
  await answer(/Roll k8s3j2wq back to commit/, enter);         // Coolify rollback with the loaded image
  await answer(/back to menu/, enter);
  return run;
};

/** Menu → Restore by browsing: one backed-up path into a new target folder. */
scenarios.restoreBrowse = async () => {
  const { restoreScreen } = await import("../../src/screens/restore.ts");
  const run = restoreScreen();
  await answer(/Which backup/, enter);
  await answer(/What do you want to restore/, down, enter);    // a folder or file
  await answer(/Backed-up paths/, enter);                       // first backed-up path
  await answer(/restore this folder/, enter);
  await answer(/Where to/, enter);                              // into a new folder
  await answer(/Target folder/, enter);                         // suggested folder
  await answer(/Start the restore/, enter);
  await answer(/back to menu/, enter);
  return run;
};

/** Menu → Restore, everything back to the original place exactly: containers stop and start again. */
scenarios.restoreExact = async () => {
  const { restoreScreen } = await import("../../src/screens/restore.ts");
  const run = restoreScreen();
  await answer(/Which backup/, enter);
  await answer(/What do you want to restore/, down, down, enter); // everything
  await answer(/Where to/, down, down, enter);                  // back to the original place, exactly
  await answer(/Stop them for the restore/, enter);
  await answer(/Really overwrite/, "y");
  await answer(/back to menu/, enter);
  return run;
};

/** korektup uninstall (DEV): the confirmation word is required, then everything is removed. */
scenarios.uninstall = async () => {
  const { uninstallScreen } = await import("../../src/commands/uninstall.ts");
  const run = uninstallScreen();
  await answer(/to remove korektup/, "nope", enter);            // wrong word → error, asked again
  await answer(/Please type exactly/, K("backspace"), K("backspace"), K("backspace"), K("backspace"), "uninstall", enter);
  await answer(/exit/, enter);
  return run;
};

/** Settings → Version: pick the older version, the downgrade warning, confirm (simulated install). */
scenarios.downgrade = async () => {
  const { chooseVersion } = await import("../../src/screens/version.ts");
  const { withPage } = await import("../../src/ui/page.ts");
  const run = withPage("Version", () => chooseVersion());
  await answer(/Which version should be installed/, down, enter);  // the one below the installed = older
  await answer(/Really install the older/, "y");
  return run;
};

/** Settings → Recovery info: everything needed to restore on a new server. */
scenarios.recovery = async () => {
  const { setConfig } = await import("../../src/config/store.ts");
  const { recoverySheet } = await import("../../src/screens/recovery.ts");
  setConfig({ host: "u123456-sub1.your-storagebox.de", user: "u123456-sub1", port: 23, repoPath: "." });
  return recoverySheet("s3cret-PW", new Date("2026-11-28T00:00:00Z"));
};

/** A new server finds the backups of the old one: continue them under the old name. */
scenarios.takeover = async () => {
  const { repo } = await import("../../src/services/restic.ts");
  const { cfg } = await import("../../src/config/store.ts");
  const { offerTakeover } = await import("../../src/steps/repo.ts");
  repo.info = { count: 12, hosts: [{ name: "coolify-old", count: 12, lastTime: 1795000000 }] };
  const { withPage } = await import("../../src/ui/page.ts");
  const run = withPage("Repository", () => offerTakeover());
  await answer(/Does this server replace one of them/, enter);
  await run;
  return cfg.hostTag;
};

const name = process.argv[2] ?? "";
const scenario = scenarios[name];
if (!scenario) { console.log(JSON.stringify({ error: `unknown scenario ${name}` })); process.exit(2); }
const timer = setTimeout(() => { console.log(JSON.stringify({ error: "scenario timeout", shown })); process.exit(3); }, 90000);
try {
  const result = await scenario();
  clearTimeout(timer);
  console.log(JSON.stringify({ result, shown, actions }));
  process.exit(0);
} catch (e) {
  console.log(JSON.stringify({ error: String((e as Error).stack ?? e), shown }));
  process.exit(1);
}
