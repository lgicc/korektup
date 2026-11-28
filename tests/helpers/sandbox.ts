/**
 * Runs the generated backup.sh for real – with fake restic/curl/ssh/hostname binaries in a temp dir.
 * Linux only (bash, flock, GNU date).
 */
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { setConfig } from "../../src/config/store.ts";
import { generateScript } from "../../src/generators/backup-script.ts";

export interface Sandbox {
  dir: string;
  run(env?: Record<string, string>, args?: string[]): { code: number; out: string };
  read(f: string): string;
  calls(): string[];
}

export function sandbox(o: { mailMode?: "always" | "problems" | "off"; paths?: string[]; settings?: Record<string, unknown>; hostTag?: string; dumps?: boolean } = {}): Sandbox {
  const dir = mkdtempSync(path.join(os.tmpdir(), "korektup-test-"));
  const bin = path.join(dir, "bin");
  mkdirSync(bin);
  mkdirSync(path.join(dir, "data"));
  const fake = (name: string, body: string) => {
    writeFileSync(path.join(bin, name), `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(path.join(bin, name), 0o755);
  };
  fake("restic", [
    `echo "restic $*" >> "${dir}/calls"`,
    // FAKE_BACKUP_FAILS=n: the first n backups fail like a network error (exit 1)
    `if [[ "$1" == backup && -n "\${FAKE_BACKUP_FAILS:-}" ]]; then n=$(cat "${dir}/fails" 2>/dev/null || echo 0);`,
    `  if (( n < FAKE_BACKUP_FAILS )); then echo $((n + 1)) > "${dir}/fails"; echo "Fatal: unable to open repository: connection lost"; exit 1; fi; fi`,
    'case "$1" in',
    // An image backup: runs the command after "--" like restic, FAKE_IMAGE_SNAPS → snapshots --tag korektup-image lists these
    `  backup) if [[ "$2" == --help ]]; then if [[ -z "\${FAKE_NO_STDIN_CMD:-}" ]]; then echo "  --stdin-from-command"; fi; exit 0; fi;`,
    `          if [[ "$2" == --stdin-from-command ]]; then while [[ "$1" != -- ]]; do shift; done; shift; "$@" > "${dir}/image-stream" || exit 1; echo "snapshot 1mage000 saved"; exit 0; fi ;;`,
    '  snapshots) if [[ "$*" == *korektup-image* ]]; then echo "[${FAKE_IMAGE_SNAPS:-}]"; exit "${FAKE_SNAPSHOTS_RC:-0}"; fi ;;',
    "esac",
    'case "$1" in',
    // Progress like restic prints it with RESTIC_PROGRESS_FPS (status line + files being read).
    '  backup) echo "[0:00] 0 files, 0 B, 0 errors"; echo "[0:01] 50.00%  6 files 1.500 MiB, total 12 files 3.000 MiB, 0 errors ETA 0:01";',
    '          echo "/data/coolify/source/app/file.txt"; echo "[0:02] 75.00%  9 files 2.250 MiB, total 12 files 3.000 MiB, 0 errors ETA 0:00";',
    `          sleep 0.3; cp "${dir}/progress" "${dir}/progress-seen" 2>/dev/null; echo "RESTIC_PROGRESS_FPS=$RESTIC_PROGRESS_FPS" >> "${dir}/calls";`,
    '          echo "Files:          12 new,     0 changed,     0 unmodified"; echo "Added to the repository: 1.5 MiB (0.5 MiB stored)";',
    '          echo "processed 12 files, 3.0 MiB in 0:01"; rc="${FAKE_BACKUP_RC:-0}";',
    '          if [[ "$rc" == 0 || "$rc" == 3 ]]; then echo "snapshot 4f2a9c1e saved"; fi; exit "$rc" ;;',
    `  snapshots) echo '[{"short_id":"aaaa1111"},{"short_id":"4f2a9c1e"}]' ;;`,
    '  check) exit "${FAKE_CHECK_RC:-0}" ;;',
    '  forget) echo "keep 2 snapshots"; exit "${FAKE_FORGET_RC:-0}" ;;',
    '  prune) echo "this removes 0 B of unused data" ;;',
    "esac",
    "exit 0",
  ].join("\n"));
  fake("curl", [
    `echo "curl $*" >> "${dir}/calls"`,
    'while (( $# )); do if [[ "$1" == "--upload-file" ]]; then cp "$2" "' + dir + '/mail.eml"; fi; shift; done',
    'exit "${FAKE_CURL_RC:-0}"',
  ].join("\n"));
  fake("ssh", `echo "Filesystem Size Used Avail Use% Mounted on"; echo "u1 100G 10G 90G 10% /home"`);
  fake("hostname", "echo test-host");
  // docker: FAKE_RUNNING=false → the container is not running; FAKE_START_RC → docker start fails;
  // FAKE_IDS → docker ps lists these containers (one fake rustfs container in the image list);
  // FAKE_LOCAL=1 → its image was built on the server (no digest); FAKE_SAVE_RC → docker save fails
  fake("docker", [
    `echo "docker $*" >> "${dir}/calls"`,
    'case "$1" in',
    '  ps) if [[ -n "${FAKE_IDS:-}" ]]; then echo "$FAKE_IDS"; fi ;;',
    `  inspect) if [[ "$3" == c* ]]; then printf 'c\\t/rustfs-1\\trustfs/rustfs:latest\\tsha256:%s\\ttrue\\tp\\tprod\\ts3\\t/data;;\\n' "$(printf 'a%.0s' {1..64})";`,
    '           else echo "${FAKE_RUNNING:-true}"; fi ;;',
    `  image) if [[ -n "\${FAKE_LOCAL:-}" ]]; then printf 'i\\tsha256:%s\\t\\tapp:abc\\t1000\\n' "$(printf 'a%.0s' {1..64})"; exit 0; fi;
           printf 'i\\tsha256:%s\\trustfs/rustfs@sha256:%s\\trustfs/rustfs:latest\\n' "$(printf 'a%.0s' {1..64})" "$(printf 'd%.0s' {1..64})" ;;`,
    // FAKE_DUMP=<epoch>: Coolify's database answers with this finish time; unset: it cannot be read
    '  exec) if [[ -n "${FAKE_DUMP:-}" ]]; then echo "$FAKE_DUMP"; exit 0; fi; exit 1 ;;',
    '  start) exit "${FAKE_START_RC:-0}" ;;',
    '  save) echo "image $*"; exit "${FAKE_SAVE_RC:-0}" ;;',
    "esac",
    "exit 0",
  ].join("\n"));
  // korektup --retention-guard: FAKE_GUARD=2 → another server backs up under the same name
  fake("korektup", [
    `echo "korektup $*" >> "${dir}/calls"`,
    'if [[ "${FAKE_GUARD:-0}" == 2 ]]; then echo "Another server made a backup under the name test-host"; exit 2; fi',
    "exit 0",
  ].join("\n"));

  setConfig({
    host: "u1.your-storagebox.de", user: "u1", port: 23, repoPath: "restic-coolify",
    settings: o.settings, hostTag: o.hostTag,
    mail: o.mailMode ? { host: "smtp.example.com", port: 587, security: "starttls", user: "u", from: "b@example.com", to: ["a@example.com", "c@example.com"], mode: o.mailMode } : undefined,
  });
  const sh = generateScript(o.paths ?? [path.join(dir, "data"), path.join(dir, "missing")])
    .replace(/^export PATH=.*$/m, `export PATH="${bin}:/usr/bin:/bin"`)
    .replace('"/run/korektup.lock"', `"${dir}/lock"`)
    .replace('"/run/korektup.progress"', `"${dir}/progress"`)
    .replace('"/opt/korektup/state"', `"${dir}/state"`)
    .replace(/^DUMPS_DIR=.*$/m, o.dumps ? `DUMPS_DIR="${dir}/dumps"` : 'DUMPS_DIR=""')
    .replace('"/opt/korektup/dumps-seen"', `"${dir}/dumps-seen"`)
    .replace('"/opt/korektup/dumps-unreadable"', `"${dir}/dumps-unreadable"`)
    .replace('"/opt/korektup/state-dumps"', `"${dir}/state-dumps"`)
    .replace('"/opt/korektup/notes"', `"${dir}/notes"`)
    .replace('"/opt/korektup/smtp.conf"', `"${dir}/smtp.conf"`)
    .replace('"/opt/korektup/missing"', `"${dir}/missing-state"`)
    .replace('"/opt/korektup/pruned"', `"${dir}/pruned"`)
    .replace('"/run/korektup.updating"', `"${dir}/updating"`)
    .replace('"/opt/korektup/checked"', `"${dir}/checked"`)
    .replace('"/opt/korektup/space"', `"${dir}/space"`)
    .replace('"/opt/korektup/stopped"', `"${dir}/stopped"`)
    .replace('"/opt/korektup/images.tsv"', `"${dir}/images.tsv"`)
    .replace('"/opt/korektup/images"', `"${dir}/images"`)
    .replace('"/opt/korektup/hooks"', `"${dir}/hooks"`)
    .replace('KOREKTUP_BIN="/opt/korektup/korektup"', `KOREKTUP_BIN="${bin}/korektup"`)
    .replace(/^RETRY_WAITS=\(.*$/m, "RETRY_WAITS=(0 0)")
    .replace(/^UPDATE_WAIT=\d+/m, 'UPDATE_WAIT="${TEST_UPDATE_WAIT:-10}"');
  if (o.dumps) mkdirSync(path.join(dir, "dumps"));
  writeFileSync(path.join(dir, "backup.sh"), sh, { mode: 0o700 });
  writeFileSync(path.join(dir, "smtp.conf"), 'url = "smtp://x"\n', { mode: 0o600 });
  writeFileSync(path.join(dir, "notes"), "+ new in the backup: /data/coolify/services/abc\n");
  return {
    dir,
    run(env = {}, args = []) {
      const r = spawnSync("bash", [path.join(dir, "backup.sh"), ...args], { env: { ...process.env, TMPDIR: dir, ...env }, encoding: "utf8" });
      return { code: r.status ?? -1, out: (r.stdout ?? "") + (r.stderr ?? "") };
    },
    read: (f) => { try { return readFileSync(path.join(dir, f), "utf8"); } catch { return ""; } },
    calls() { try { return readFileSync(path.join(dir, "calls"), "utf8").trim().split("\n"); } catch { return []; } },
  };
}

/** Decoded body of the mail that curl "sent". */
export const mailBody = (sb: Sandbox) =>
  Buffer.from(sb.read("mail.eml").split("\n\n").slice(1).join("").replace(/\s/g, ""), "base64").toString("utf8");

/** Temp files of the script that were not cleaned up. */
export const leftovers = (sb: Sandbox) =>
  spawnSync("bash", ["-c", `ls "${sb.dir}" | grep -E 'korektup-(run|mail)' || true`], { encoding: "utf8" }).stdout.trim();
