/** Step 2 – Storage Box host, user, port and repository path. */
import { P } from "../constants.ts";
import { repoPathLabel } from "../config/labels.ts";
import { RE_HOST, RE_REPO, RE_USER, REPO_HOME } from "../config/schema.ts";
import { cfg, saveConfig } from "../config/store.ts";
import { t } from "../i18n/index.ts";
import { clean } from "../lib/text.ts";
import { sshBlock } from "../services/ssh.ts";
import { tcpReachable } from "../system/net.ts";
import { record } from "../system/session.ts";
import { log, task } from "../ui/page.ts";
import { input } from "../ui/widgets/index.ts";
import { defineStep } from "./types.ts";

export interface Creds { host: string; user: string; port: number; repoPath: string }

const validPort = (v: string) => (/^\d+$/.test(v) && +v > 0 && +v < 65536 ? null : t("validate.port"));

/** Asks for the Storage Box access. Defaults: `prev`, then the config, then the SSH config. */
export async function askCreds(prev: Partial<Creds> = cfg): Promise<Creds> {
  const b = sshBlock() ?? {};
  const host = (await input({
    message: t("steps.creds.host"), default: prev.host ?? (b.hostname && RE_HOST.test(b.hostname) ? b.hostname : undefined),
    placeholder: "u123456-sub1.your-storagebox.de",
    validate: (v) => (RE_HOST.test(v) && v.includes(".") ? null : t("validate.hostname")),
  })).toLowerCase();
  if (!host.endsWith(".your-storagebox.de")) log.warn(t("steps.creds.notStorageBox"));
  const user = await input({
    message: t("steps.creds.user"), default: prev.user ?? (b.user && RE_USER.test(b.user) ? b.user : host.split(".")[0]),
    validate: (v) => (RE_USER.test(v) ? null : t("validate.username")),
  });
  const port = Number(await input({
    message: t("steps.creds.port"), default: String(prev.port ?? (b.port && /^\d+$/.test(b.port) ? b.port : 23)),
    hint: t("steps.creds.portHint"),
    validate: validPort,
  }));
  // Sub-account (u123456-sub1): usually one per server, so the repository goes straight into its
  // home – empty input. Main account: a folder by default. "." always means the home.
  const isSub = /-sub\d+$/i.test(user);
  const def = prev.repoPath === REPO_HOME ? undefined : prev.repoPath ?? (isSub ? undefined : "restic-coolify");
  const raw = await input({
    message: t("steps.creds.repoPath"), default: def, allowEmpty: true,
    hint: t("steps.creds.repoPathHint"),
    validate: (v) => (v === "" || (RE_REPO.test(v) && !v.split("/").includes("..")) ? null : t("validate.repoPath")),
  });
  const trimmed = raw.replace(/^(\.\/)+/, "").replace(/\/+$/, "");
  const repoPath = trimmed === "" || trimmed === "." ? REPO_HOME : trimmed;
  if (repoPath === REPO_HOME) log.info(t("steps.creds.repoInHome"));
  try {
    await task(t("steps.creds.checkingReachability", { host, port }), async () => {
      if (!(await tcpReachable(host, port))) throw new Error("unreachable");
    });
  } catch {
    log.warn(t("steps.creds.unreachable"));
  }
  return { host, user, port, repoPath };
}

export async function saveCreds(c: Creds) {
  Object.assign(cfg, c);
  await saveConfig();
  record(t("steps.creds.record", { user: c.user, host: c.host, port: c.port, repo: repoPathLabel(c.repoPath) }));
}

export const creds = defineStep({
  id: "creds", deps: [], local: true, free: true,
  touches: () => [P.config],
  async check() {
    if (cfg.host && cfg.user && cfg.port && cfg.repoPath) return { state: "done", note: `${cfg.user}@${cfg.host}:${cfg.port}` };
    const b = sshBlock();
    if (b?.hostname) return { state: "ready", note: t("steps.creds.foundInSshConfig", { host: clean(b.hostname) }) };
    return { state: "ready", note: t("steps.creds.notConfigured") };
  },
  async run() {
    await saveCreds(await askCreds());
  },
});
