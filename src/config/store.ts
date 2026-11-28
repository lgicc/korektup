/** `cfg` is never reassigned: mutate its fields, then saveConfig(). */
import { existsSync } from "node:fs";
import { HOST_SAFE, HOSTNAME, P, SSH_ALIAS } from "../constants.ts";
import { locale } from "../i18n/index.ts";
import { readSafe, shaOf, which } from "../lib/fsutil.ts";
import { writeFileAct } from "../system/fs.ts";
import { DEFAULT_SETTINGS, sanitizeConfig, type Config, type Settings } from "./schema.ts";

const load = (): Config => { try { return sanitizeConfig(JSON.parse(readSafe(P.config) || "{}")); } catch { return sanitizeConfig({}); } };

export const cfg: Config = load();

export function setConfig(next: unknown) {
  for (const k of Object.keys(cfg) as (keyof Config)[]) delete cfg[k];
  Object.assign(cfg, sanitizeConfig(next));
}

export const S = (): Settings => ({ ...DEFAULT_SETTINGS, ...cfg.settings });

export async function saveConfig() {
  if (!cfg.settings?.language) cfg.settings = { ...cfg.settings, language: locale() };
  await writeFileAct(P.config, JSON.stringify(cfg, null, 2) + "\n", 0o600, { quiet: true });
}

export const hostTag = () => cfg.hostTag ?? HOST_SAFE;

let machine: string | null = null;
/** "m-" + 12 hex of the machine id (the id itself never leaves the server). */
export function machineTag(): string {
  if (machine) return machine;
  const id = (readSafe("/etc/machine-id") || readSafe("/var/lib/dbus/machine-id")).trim() || HOSTNAME;
  machine = `m-${shaOf(id).slice(0, 12)}`;
  return machine;
}

export const repoUrl = () => `sftp:${SSH_ALIAS}:${cfg.repoPath ?? "restic-coolify"}`;
export const resticEnv = (): Record<string, string> => ({ RESTIC_REPOSITORY: repoUrl(), RESTIC_PASSWORD_FILE: P.passFile });
export const resticPath = () => (existsSync(P.resticBin) ? P.resticBin : which("restic"));
