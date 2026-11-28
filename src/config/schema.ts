/** Used unattended by cron as root: sanitizeConfig only keeps values known to be safe. */
import { isLocale, type Locale } from "../i18n/index.ts";

export interface Settings {
  backupTime: string; // HH:MM
  keepDaily: number;
  keepWeekly: number;
  keepMonthly: number;
  keepYearly: number;
  scan: "daily" | "hourly" | "off";
  autoInclude: boolean;
  excludes: string[];
  extraPaths: string[];
  stopContainers: string[];
  /** docker save the images built on this server (no registry digest) into every backup */
  saveImages: boolean;
  /** Retention of the snapshots made after every Coolify database dump. */
  dumpKeepHourly: number;
  dumpKeepDaily: number;
  checkPercent: number; // 0 = off, otherwise check x % of the data once a week (rotating through all data)
  /** "minor": only within the current major version. */
  autoUpdate: "off" | "minor" | "all";
  resticAutoUpdate: boolean;
  monitorUrl?: string;
  language?: Locale;
}

export const DEFAULT_SETTINGS: Settings = {
  backupTime: "03:00",
  keepDaily: 7,
  keepWeekly: 4,
  keepMonthly: 6,
  keepYearly: 1,
  scan: "daily",
  autoInclude: true,
  excludes: ["node_modules", ".git", "cache", ".cache"],
  extraPaths: [],
  stopContainers: [],
  saveImages: false,
  dumpKeepHourly: 48,
  dumpKeepDaily: 14,
  checkPercent: 5,
  autoUpdate: "off",
  resticAutoUpdate: true,
};

export interface MailCfg {
  host: string;
  port: number;
  security: "starttls" | "tls";
  user: string;
  from: string;
  to: string[];
  mode: "always" | "problems" | "off";
}

export interface Config {
  host?: string;
  user?: string;
  port?: number;
  repoPath?: string;
  paths?: string[];
  excluded?: string[];
  known?: string[];
  /**
   * Fixed name the snapshots are kept under (restic --host). Only set when this server took over
   * the backups of another one (recovery after a server loss) – otherwise the hostname is used.
   */
  hostTag?: string;
  /**
   * Since when (epoch seconds) this server backs up under `hostTag`. Snapshots of another machine
   * under the same name that are newer than this mean two servers use one name – then neither
   * applies the retention (it would delete the other's backups).
   */
  hostTagSince?: number;
  scheduledAt?: number;
  settings?: Partial<Settings>;
  mail?: MailCfg;
}

export const RE_HOST = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i;
export const RE_USER = /^[a-z0-9_-]+$/i;
export const RE_REPO = /^[\w.-][\w./-]*$/;
export const REPO_HOME = ".";
export const RE_HOSTTAG = /^[A-Za-z0-9._-]{1,64}$/;
export const RE_CONTAINER = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
export const RE_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
export const RE_MAIL = /^[^\s@<>"',;:\\()[\]]+@[a-z0-9]([a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$/i;
export const RE_SMTP_USER = /^[^\s:"\\]+$/;
/** http(s) URL without spaces, quotes or shell-special characters (it ends up in backup.sh and curl). */
export const RE_URL = /^https?:\/\/[A-Za-z0-9.-]+(:\d{1,5})?(\/[A-Za-z0-9._~!&()*+,;=:@%/?-]*)?$/;

export function isSafePath(p: unknown): p is string {
  return typeof p === "string" && p.startsWith("/") && p.length > 1 && p.length < 4096 &&
    !/[\x00-\x1f\x7f]/.test(p) && !p.split("/").includes("..");
}

const clampInt = (v: unknown, min: number, max: number, def: number) =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : def;

export function sanitizeConfig(raw: unknown): Config {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const out: Config = {};
  if (typeof r.host === "string" && RE_HOST.test(r.host)) out.host = r.host.toLowerCase();
  if (typeof r.user === "string" && RE_USER.test(r.user)) out.user = r.user;
  if (typeof r.port === "number" && Number.isInteger(r.port) && r.port > 0 && r.port < 65536) out.port = r.port;
  if (typeof r.repoPath === "string" && RE_REPO.test(r.repoPath) && !r.repoPath.split("/").includes("..")) out.repoPath = r.repoPath;
  const list = (v: unknown) => (Array.isArray(v) ? [...new Set(v.filter(isSafePath))] : undefined);
  out.paths = list(r.paths);
  out.excluded = list(r.excluded);
  out.known = list(r.known);
  if (typeof r.hostTag === "string" && RE_HOSTTAG.test(r.hostTag)) out.hostTag = r.hostTag;
  const epoch = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v > 0 && v < 1e11 ? v : undefined);
  if (out.hostTag && epoch(r.hostTagSince)) out.hostTagSince = epoch(r.hostTagSince);
  if (epoch(r.scheduledAt)) out.scheduledAt = epoch(r.scheduledAt);

  const s = (r.settings && typeof r.settings === "object" ? r.settings : {}) as Record<string, unknown>;
  const d = DEFAULT_SETTINGS;
  out.settings = {
    backupTime: typeof s.backupTime === "string" && RE_TIME.test(s.backupTime) ? s.backupTime : d.backupTime,
    keepDaily: clampInt(s.keepDaily, 0, 999, d.keepDaily),
    keepWeekly: clampInt(s.keepWeekly, 0, 999, d.keepWeekly),
    keepMonthly: clampInt(s.keepMonthly, 0, 999, d.keepMonthly),
    keepYearly: clampInt(s.keepYearly, 0, 999, d.keepYearly),
    scan: s.scan === "hourly" || s.scan === "off" ? s.scan : "daily",
    autoInclude: typeof s.autoInclude === "boolean" ? s.autoInclude : d.autoInclude,
    excludes: Array.isArray(s.excludes)
      ? s.excludes.filter((e): e is string => typeof e === "string" && e.length > 0 && e.length < 300 && !/[\x00-\x1f\x7f]/.test(e)).slice(0, 100)
      : d.excludes,
    extraPaths: Array.isArray(s.extraPaths) ? [...new Set(s.extraPaths.filter(isSafePath))].slice(0, 100) : [],
    stopContainers: Array.isArray(s.stopContainers)
      ? [...new Set(s.stopContainers.filter((x): x is string => typeof x === "string" && RE_CONTAINER.test(x)))].slice(0, 50)
      : [],
    saveImages: s.saveImages === true,
    dumpKeepHourly: clampInt(s.dumpKeepHourly, 0, 999, d.dumpKeepHourly),
    dumpKeepDaily: clampInt(s.dumpKeepDaily, 0, 999, d.dumpKeepDaily),
    checkPercent: clampInt(s.checkPercent, 0, 100, d.checkPercent),
    autoUpdate: s.autoUpdate === "minor" || s.autoUpdate === "all" ? s.autoUpdate : "off",
    resticAutoUpdate: typeof s.resticAutoUpdate === "boolean" ? s.resticAutoUpdate : d.resticAutoUpdate,
    ...(typeof s.monitorUrl === "string" && s.monitorUrl.length < 500 && RE_URL.test(s.monitorUrl) ? { monitorUrl: s.monitorUrl } : {}),
    ...(isLocale(s.language) ? { language: s.language } : {}),
  };
  const st = out.settings;
  if (!st.keepDaily && !st.keepWeekly && !st.keepMonthly && !st.keepYearly) st.keepDaily = d.keepDaily;
  if (!st.dumpKeepHourly && !st.dumpKeepDaily) st.dumpKeepHourly = d.dumpKeepHourly;

  const m = (r.mail && typeof r.mail === "object" ? r.mail : null) as Record<string, unknown> | null;
  if (m && typeof m.host === "string" && RE_HOST.test(m.host) && typeof m.from === "string" && RE_MAIL.test(m.from) && Array.isArray(m.to)) {
    const to = m.to.filter((x): x is string => typeof x === "string" && RE_MAIL.test(x)).slice(0, 10);
    if (to.length) {
      out.mail = {
        host: m.host.toLowerCase(),
        port: clampInt(m.port, 1, 65535, 587),
        security: m.security === "tls" ? "tls" : "starttls",
        user: typeof m.user === "string" && (m.user === "" || RE_SMTP_USER.test(m.user)) ? m.user : "",
        from: m.from,
        to,
        mode: m.mode === "problems" || m.mode === "off" ? m.mode : "always",
      };
    }
  }
  return out;
}
