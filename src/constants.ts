import os from "node:os";
import path from "node:path";

/** Must match `version` in package.json (checked by a test and the release workflow). */
export const VERSION = "0.2.5";
export const REPO = "lgicc/korektup";

const DEV_RAW = (process.env.DEV ?? "").trim().toLowerCase();
export const DEV = DEV_RAW !== "" && !["0", "false", "no", "off"].includes(DEV_RAW);
export const ARGS = process.argv.slice(2);

export const COMPILED =
  /\$bunfs|~BUN/i.test(decodeURIComponent(import.meta.url)) ||
  (!!process.versions.bun && !/^(bun|node)(\.exe)?$/i.test(path.basename(process.execPath)));

export const INSTALL_DIR = "/opt/korektup";

export const P = {
  installDir: INSTALL_DIR,
  installExe: `${INSTALL_DIR}/korektup`,
  tmp: `${INSTALL_DIR}/tmp`,
  config: `${INSTALL_DIR}/config.json`,
  script: `${INSTALL_DIR}/backup.sh`,
  envFile: `${INSTALL_DIR}/restic.env`,
  smtp: `${INSTALL_DIR}/smtp.conf`,
  state: `${INSTALL_DIR}/state`,
  /** Result of the last dump run, kept apart so it never hides a failed full backup. */
  dumpState: `${INSTALL_DIR}/state-dumps`,
  /** Finish time (epoch) of the newest Coolify dump that is in a snapshot. */
  dumpsSeen: `${INSTALL_DIR}/dumps-seen`,
  dumpsUnreadable: `${INSTALL_DIR}/dumps-unreadable`,
  dumpsDir: "/data/coolify/backups",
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
  progress: "/run/korektup.progress",
  setupLock: "/run/korektup-setup.lock",
  updating: "/run/korektup.updating",
  /** Backup paths that were missing at the last backup ("<epoch> <path>" per line, by backup.sh) */
  missing: `${INSTALL_DIR}/missing`,
  pruned: `${INSTALL_DIR}/pruned`,
  latestCache: `${INSTALL_DIR}/latest.json`,
  /** When the last integrity check ran and which part of the data is next ("<epoch> <part>") */
  checked: `${INSTALL_DIR}/checked`,
  /** Storage Box disk space ("<epoch> <size> <used> <avail> <use%>", by backup.sh and the menu) */
  space: `${INSTALL_DIR}/space`,
  stopped: `${INSTALL_DIR}/stopped`,
  /** Image of every container at backup time, written by backup.sh into each snapshot (see services/images.ts) */
  images: `${INSTALL_DIR}/images.tsv`,
  /** Where versions before image snapshots saved the tars, inside the main snapshot. */
  imagesDir: `${INSTALL_DIR}/images`,
  hooksDir: `${INSTALL_DIR}/hooks`,
  resticBin: "/usr/local/bin/restic",
  coolify: "/data/coolify",
} as const;

export const SSH_ALIAS = "storagebox";
export const TAG = "coolify";
/** One snapshot per self-built image, file "/<id hex>.tar" (save_images in generators/backup-script.ts). */
export const IMAGE_TAG = "korektup-image";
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
