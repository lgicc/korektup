/**
 * The loaded config. `cfg` is a single shared object: mutate its fields, then `saveConfig()`.
 * (It is never reassigned, so every module always sees the current state.)
 */
import { existsSync } from "node:fs";
import { HOST_SAFE, HOSTNAME, P, SSH_ALIAS } from "../constants.ts";
import { locale } from "../i18n/index.ts";
import { readSafe, shaOf, which } from "../lib/fsutil.ts";
import { writeFileAct } from "../system/fs.ts";
import { DEFAULT_SETTINGS, sanitizeConfig, type Config, type Settings } from "./schema.ts";

const load = (): Config => { try { return sanitizeConfig(JSON.parse(readSafe(P.config) || "{}")); } catch { return sanitizeConfig({}); } };

export const cfg: Config = load();

/** Replaces the whole config (validated). Used by tests and for reloading. */
export function setConfig(next: unknown) {
  for (const k of Object.keys(cfg) as (keyof Config)[]) delete cfg[k];
  Object.assign(cfg, sanitizeConfig(next));
}

/** Effective settings (defaults + stored values). */
export const S = (): Settings => ({ ...DEFAULT_SETTINGS, ...cfg.settings });

/** Writes config.json. The current language is stored the first time, so cron uses it too. */
export async function saveConfig() {
  if (!cfg.settings?.language) cfg.settings = { ...cfg.settings, language: locale() };
  await writeFileAct(P.config, JSON.stringify(cfg, null, 2) + "\n", 0o600, { quiet: true });
}

/** The name the snapshots are kept under (restic --host). */
export const hostTag = () => cfg.hostTag ?? HOST_SAFE;

let machine: string | null = null;
/**
 * Tag that tells this machine's snapshots apart from another server's under the same name
 * ("m-" + 12 hex of the machine id – the id itself never leaves the server).
 */
export function machineTag(): string {
  if (machine) return machine;
  const id = (readSafe("/etc/machine-id") || readSafe("/var/lib/dbus/machine-id")).trim() || HOSTNAME;
  machine = `m-${shaOf(id).slice(0, 12)}`;
  return machine;
}

export const repoUrl = () => `sftp:${SSH_ALIAS}:${cfg.repoPath ?? "restic-coolify"}`;
export const resticEnv = (): Record<string, string> => ({ RESTIC_REPOSITORY: repoUrl(), RESTIC_PASSWORD_FILE: P.passFile });
export const resticPath = () => (existsSync(P.resticBin) ? P.resticBin : which("restic"));
