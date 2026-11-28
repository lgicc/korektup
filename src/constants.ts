/**
 * Static configuration: version, file locations, fixed identifiers.
 * Nothing in here has side effects beyond reading the environment.
 */
import os from "node:os";
import path from "node:path";

/** Must match `version` in package.json (checked by a test and the release workflow). */
export const VERSION = "2.0.0";
/** GitHub repository that `korektup upgrade` pulls releases from. */
export const REPO = "lgicc/korektup";

const DEV_RAW = (process.env.DEV ?? "").trim().toLowerCase();
/** Simulation mode: every change is only shown, nothing is written or executed. */
export const DEV = DEV_RAW !== "" && !["0", "false", "no", "off"].includes(DEV_RAW);
export const ARGS = process.argv.slice(2);

/** true when running as a standalone binary built with `bun build --compile`. */
export const COMPILED =
  /\$bunfs|~BUN/i.test(decodeURIComponent(import.meta.url)) ||
  (!!process.versions.bun && !/^(bun|node)(\.exe)?$/i.test(path.basename(process.execPath)));

export const INSTALL_DIR = "/opt/korektup";

/** Every file korektup reads or writes on the server. */
export const P = {
  installDir: INSTALL_DIR,
  /** The installed copy of the compiled executable */
  installExe: `${INSTALL_DIR}/korektup`,
  tmp: `${INSTALL_DIR}/tmp`,
  config: `${INSTALL_DIR}/config.json`,
  script: `${INSTALL_DIR}/backup.sh`,
  envFile: `${INSTALL_DIR}/restic.env`,
  smtp: `${INSTALL_DIR}/smtp.conf`,
  state: `${INSTALL_DIR}/state`,
  notes: `${INSTALL_DIR}/notes`,
  launcher: "/usr/local/sbin/korektup",
  sshDir: "/root/.ssh",
  sshKey: "/root/.ssh/storagebox",
  sshConfig: "/root/.ssh/config",
  knownHosts: "/root/.ssh/known_hosts",
  passFile: "/root/.config/restic/storagebox.pass",
  cron: "/etc/cron.d/korektup",
  logrotate: "/etc/logrotate.d/korektup",
  log: "/var/log/korektup.log",
  backupLock: "/run/korektup.lock",
  /** Live progress of a running backup (written by backup.sh, read by the menu) */
  progress: "/run/korektup.progress",
  setupLock: "/run/korektup-setup.lock",
  /** PID of a running update (korektup or restic). It holds backupLock meanwhile. */
  updating: "/run/korektup.updating",
  /** Backup paths that were missing at the last backup ("<epoch> <path>" per line, by backup.sh) */
  missing: `${INSTALL_DIR}/missing`,
  /** When backup.sh last pruned the repository (epoch seconds) */
  pruned: `${INSTALL_DIR}/pruned`,
  /** Cached "latest version" lookups (GitHub API), so --status/monitoring does not hammer it */
  latestCache: `${INSTALL_DIR}/latest.json`,
  /** When the last integrity check ran and which part of the data is next ("<epoch> <part>") */
  checked: `${INSTALL_DIR}/checked`,
  /** Storage Box disk space ("<epoch> <size> <used> <avail> <use%>", by backup.sh and the menu) */
  space: `${INSTALL_DIR}/space`,
  /** Containers korektup stopped and has not started again yet (one name per line) */
  stopped: `${INSTALL_DIR}/stopped`,
  /** Own scripts run before / after every backup (pre-backup, post-backup) */
  hooksDir: `${INSTALL_DIR}/hooks`,
  resticBin: "/usr/local/bin/restic",
  coolify: "/data/coolify",
} as const;

/** Host alias in /root/.ssh/config that restic uses to reach the Storage Box. */
export const SSH_ALIAS = "storagebox";
/** restic tag on every snapshot. */
export const TAG = "coolify";
/**
 * Written into every generated file. Used to recognise "our" files, so it must never be
 * translated or changed.
 */
export const MARKER = "managed by korektup";
/** PATH used when running as root, so no binary from a user-writable directory is ever executed. */
export const SAFE_PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/snap/bin";
export const UA = { "User-Agent": "korektup", Accept: "application/vnd.github+json" };

/**
 * Host key fingerprints published by Hetzner for Storage Boxes
 * (https://docs.hetzner.com/storage/storage-box/general/ → "SSH host keys", as of 2026-11-27).
 * A scanned key matching one of these is accepted without asking; otherwise the user must
 * confirm the fingerprint themselves.
 */
export const HETZNER_FINGERPRINTS = new Set([
  "SHA256:XqONwb1S0zuj5A1CDxpOSuD2hnAArV1A3wKY7Z3sdgM", // ED25519
  "SHA256:EMlfI8GsRIfpVkoW1H2u0zYVpFGKkIMKHFZIRkf2ioI", // RSA
  "SHA256:oDHZqKXnoMtgvPBjjC57pcuFez28roaEuFcfwyg8O5c", // ECDSA
]);
export const HETZNER_FP_URL = "https://docs.hetzner.com/storage/storage-box/general/";

export const HOSTNAME = os.hostname();
export const HOST_SAFE = HOSTNAME.replace(/[^A-Za-z0-9._-]/g, "") || "localhost";
export const USERNAME = (() => { try { return os.userInfo().username; } catch { return "?"; } })();
