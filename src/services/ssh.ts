import { existsSync, rmSync, statSync, writeFileSync } from "node:fs";
import { DEV, HETZNER_FINGERPRINTS, HETZNER_FP_URL, MARKER, P, SSH_ALIAS } from "../constants.ts";
import { cfg } from "../config/store.ts";
import { t } from "../i18n/index.ts";
import { c } from "../lib/colors.ts";
import { sleep } from "../lib/format.ts";
import { readSafe, which } from "../lib/fsutil.ts";
import { escapeRe, pad } from "../lib/text.ts";
import { makeTmpDir, secureDir, writeFileAct } from "../system/fs.ts";
import { must, run } from "../system/process.ts";
import { CancelError, emit, log, StepError, task } from "../ui/page.ts";
import { record } from "../system/session.ts";
import { confirm } from "../ui/widgets/index.ts";

export function sshBlock(text = readSafe(P.sshConfig)): Record<string, string> | null {
  if (!text) return null;
  let inBlock = false;
  let found = false;
  const res: Record<string, string> = {};
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const [k, ...v] = line.split(/\s+|=/).filter(Boolean);
    const key = (k ?? "").toLowerCase();
    if (key === "host" || key === "match") {
      inBlock = key === "host" && v.includes(SSH_ALIAS);
      if (inBlock) found = true;
      continue;
    }
    if (inBlock && !(key in res)) res[key] = v.join(" ");
  }
  return found ? res : null;
}

export function buildSshBlock(): string {
  return [
    `Host ${SSH_ALIAS}`,
    `    # ${MARKER}`,
    `    HostName ${cfg.host}`,
    `    User ${cfg.user}`,
    `    Port ${cfg.port}`,
    `    IdentityFile ${P.sshKey}`,
    `    IdentitiesOnly yes`,
    `    StrictHostKeyChecking yes`,
    // A Storage Box that stops answering is given up on after 5 minutes (not hours), so
    // backup.sh can retry instead of hanging. Keepalives are answered even while restic is idle.
    `    ServerAliveInterval 60`,
    `    ServerAliveCountMax ${SSH_ALIVE_MAX}`,
  ].join("\n");
}

export const SSH_ALIVE_MAX = 5;

export function ownSshBlock(text = readSafe(P.sshConfig)): boolean {
  let inBlock = false;
  for (const raw of text.split("\n")) {
    const tr = raw.trim();
    if (/^(host|match)\s/i.test(tr)) inBlock = /^host\s/i.test(tr) && tr.split(/\s+/).slice(1).includes(SSH_ALIAS);
    else if (inBlock && tr.startsWith("#") && tr.includes(MARKER)) return true;
  }
  return false;
}

export function withoutSshBlock(old: string): string {
  const kept: string[] = [];
  let skip = false;
  for (const l of old.split("\n")) {
    const tr = l.trim();
    if (/^(host|match)\s/i.test(tr)) skip = /^host\s/i.test(tr) && tr.split(/\s+/).slice(1).includes(SSH_ALIAS);
    if (!skip) kept.push(l);
  }
  const rest = kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return rest ? rest + "\n" : "";
}

export function mergeSshConfig(old: string, block: string): string {
  const rest = withoutSshBlock(old).trim();
  if (!rest) return block + "\n";
  const restLines = rest.split("\n");
  const idx = restLines.findIndex((l) => /^\s*(host|match)\s/i.test(l));
  if (idx === -1) return rest + "\n\n" + block + "\n";
  const head = restLines.slice(0, idx).join("\n").trim();
  return (head ? head + "\n\n" : "") + block + "\n\n" + restLines.slice(idx).join("\n") + "\n";
}

/** How known_hosts names a host on a port. */
export const knownHostTarget = (host: string, port = 23) => (port === 22 ? host : `[${host}]:${port}`);

async function hostKeyKnown(host: string, port?: number): Promise<boolean> {
  if (!existsSync(P.knownHosts) || !which("ssh-keygen")) return false;
  const r = await run("ssh-keygen", ["-F", knownHostTarget(host, port), "-f", P.knownHosts], { timeout: 8000 });
  return r.code === 0 && r.out.trim() !== "";
}

export function parseFingerprints(text: string): { fp: string; type: string }[] {
  const res: { fp: string; type: string }[] = [];
  for (const line of text.split("\n")) {
    const m = /^\d+\s+(SHA256:[A-Za-z0-9+/=]+)\s.*\(([A-Z0-9-]+)\)\s*$/.exec(line.trim());
    if (m) res.push({ fp: m[1]!, type: m[2]! });
  }
  return res;
}

/** The host keys ssh-keyscan reports (not verified yet) and their fingerprints. */
async function scanHostKeys(host: string, port = 23): Promise<{ lines: string[]; fps: { fp: string; type: string }[] }> {
  const r = await run("ssh-keyscan", ["-p", String(port), "-T", "10", "-t", "ed25519,ecdsa,rsa", host], { timeout: 20000 });
  const lines = r.out.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
  if (!lines.length) return { lines, fps: [] };
  const fps = parseFingerprints((await run("ssh-keygen", ["-lf", "-"], { input: lines.join("\n") + "\n", timeout: 8000 })).out);
  return { lines, fps };
}

/**
 * Verifies the host key BEFORE the first connection: otherwise ssh accepts any key on first
 * contact, and an attacker in the network could capture the Storage Box password entered right after.
 */
export async function ensureHostKey() {
  if (DEV) {
    log.dev(t("services.ssh.devScan", { port: cfg.port ?? 23, host: cfg.host ?? "?", file: P.knownHosts }));
    await sleep(300);
    return;
  }
  if (await hostKeyKnown(cfg.host!, cfg.port)) { log.ok(t("services.ssh.hostKeyKnown", { host: cfg.host! })); return; }
  const scan = await task(t("services.ssh.scanning", { host: cfg.host! }), async () => {
    const s = await scanHostKeys(cfg.host!, cfg.port);
    if (!s.lines.length) throw new StepError(t("services.ssh.noHostKey", { host: cfg.host!, port: cfg.port! }), [t("services.ssh.reachabilityHint")]);
    return s;
  });
  if (!scan.fps.length) throw new StepError(t("services.ssh.noFingerprints"));
  const allKnown = scan.fps.every((f) => HETZNER_FINGERPRINTS.has(f.fp));
  for (const f of scan.fps) {
    const ok = HETZNER_FINGERPRINTS.has(f.fp);
    emit(`   ${ok ? c.green("✔") : c.yellow("?")} ${pad(f.type, 8)} ${ok ? c.gray(f.fp) : c.yellow(f.fp)}`);
  }
  if (allKnown) {
    log.ok(t("services.ssh.matchesHetzner"));
  } else {
    log.warn(t("services.ssh.unknownFingerprint"));
    log.info(t("services.ssh.compareWith", { url: HETZNER_FP_URL }));
    if (!(await confirm(t("services.ssh.trustServer"), false))) throw new CancelError();
  }
  await secureDir(P.sshDir);
  const old = readSafe(P.knownHosts);
  await writeFileAct(P.knownHosts, old + (old && !old.endsWith("\n") ? "\n" : "") + scan.lines.join("\n") + "\n", 0o600);
  record(t("services.ssh.recordHostKey", { host: cfg.host! }));
}

type Box = { host?: string; user?: string; port?: number };

async function loginWorks(key: string, box: Box = cfg, knownHosts?: string): Promise<boolean> {
  if (!box.host || !box.user || !existsSync(key) || !which("ssh")) return false;
  const r = await run("ssh", [
    "-i", key, "-p", String(box.port ?? 23),
    "-o", "BatchMode=yes", "-o", "ConnectTimeout=8", "-o", "IdentitiesOnly=yes", "-o", "StrictHostKeyChecking=yes",
    ...(knownHosts ? ["-o", `UserKnownHostsFile=${knownHosts}`] : []),
    `${box.user}@${box.host}`, "pwd",
  ], { timeout: 15000 });
  return r.code === 0;
}

export const sshWorks = () => loginWorks(P.sshKey);

/**
 * known_hosts if it already knows the box. Otherwise a scan is accepted only when every key matches
 * Hetzner's published fingerprints; it goes to a temp file, so nothing is written before setup.
 */
async function trustedHostKeys(box: Box & { host: string }, dir: string): Promise<string | null> {
  if (!which("ssh-keygen") || !which("ssh-keyscan")) return null;
  if (await hostKeyKnown(box.host, box.port)) return P.knownHosts;
  const { lines, fps } = await scanHostKeys(box.host, box.port);
  if (!fps.length || !fps.every((f) => HETZNER_FINGERPRINTS.has(f.fp))) return null;
  const file = `${dir}/known_hosts`;
  writeFileSync(file, lines.join("\n") + "\n", { mode: 0o600, flag: "wx" });
  return file;
}

const globMatch = (pattern: string, name: string) =>
  new RegExp(`^${escapeRe(pattern).replace(/\\\*/g, ".*").replace(/\\\?/g, ".")}$`, "i").test(name);

/** ssh's Host patterns: a negated match ("!x") excludes the block. */
function hostMatches(patterns: string[], name: string): boolean {
  let hit = false;
  for (const p of patterns) {
    if (!globMatch(p.replace(/^!/, ""), name)) continue;
    if (p.startsWith("!")) return false;
    hit = true;
  }
  return hit;
}

/** IdentityFiles /root/.ssh/config names for `host`: before the first Host, or in a Host block matching it by pattern or HostName. */
export function configIdentityFiles(text: string, host: string): string[] {
  const home = P.sshDir.replace(/\/\.ssh$/, "");
  const blocks: { applies: boolean; files: string[] }[] = [{ applies: true, files: [] }];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    const h = /^(host|match)\s*[=\s]\s*(.*)$/i.exec(line);
    if (h) {
      blocks.push({ applies: h[1]!.toLowerCase() === "host" && hostMatches(h[2]!.split(/\s+/).filter(Boolean), host), files: [] });
      continue;
    }
    const b = blocks[blocks.length - 1]!;
    if (/^hostname\s*[=\s]\s*(\S+)/i.exec(line)?.[1]?.toLowerCase() === host.toLowerCase()) b.applies = true;
    const m = /^identityfile\s*[=\s]\s*"?([^"#]+?)"?\s*(#.*)?$/i.exec(line);
    if (m) b.files.push(m[1]!.replace(/^~(?=\/)/, home).replace(/^%d(?=\/)/, home));
  }
  return blocks.filter((b) => b.applies).flatMap((b) => b.files);
}

const DEFAULT_KEYS = ["id_ed25519", "id_ecdsa", "id_rsa", "id_ed25519_sk", "id_ecdsa_sk"];

/** Only keys meant for this host or ssh's default names, so no unrelated key is offered to the Storage Box. */
function candidateKeys(host: string): string[] {
  const files = [P.sshKey, ...configIdentityFiles(readSafe(P.sshConfig), host), ...DEFAULT_KEYS.map((k) => `${P.sshDir}/${k}`)];
  return [...new Set(files)].filter((f) => {
    try { const st = statSync(f); return !f.endsWith(".pub") && st.isFile() && st.size < 20000; }
    catch { return false; }
  }).filter((f) => readSafe(f).includes("PRIVATE KEY-----"));
}

/**
 * A key that was set up by hand before korektup (e.g. /root/.ssh/id_ed25519) and already logs in
 * to this Storage Box. Only keys without passphrase count (BatchMode), since cron runs unattended.
 */
const found = new Map<string, string | null>();
export async function findExistingKey(box: Box = cfg): Promise<string | null> {
  if (DEV || !box.host || !box.user || !existsSync(P.sshDir)) return null;
  const id = `${box.user}@${box.host}:${box.port}`;
  if (found.has(id)) return found.get(id)!;
  let result: string | null = null;
  const dir = await makeTmpDir();
  try {
    const known = await trustedHostKeys({ ...box, host: box.host }, dir);
    if (known) {
      const keys = candidateKeys(box.host);
      const works = await Promise.all(keys.map((k) => loginWorks(k, box, known)));
      result = keys[works.indexOf(true)] ?? null;
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  found.set(id, result);
  return result;
}

/**
 * Uploaded under a temporary name and renamed over authorized_keys, so an interrupted upload
 * never leaves a truncated file that locks out the other keys.
 */
export async function removeRemoteKey(pub: string): Promise<"removed" | "absent"> {
  const body = pub.trim().split(/\s+/)[1];
  if (!body) return "absent";
  if (DEV) { log.dev(`sftp ${SSH_ALIAS}: get .ssh/authorized_keys → ${t("services.ssh.devRemoveKey")} → put + rename`); await sleep(400); return "removed"; }
  const dir = await makeTmpDir();
  const local = `${dir}/authorized_keys`;
  const remote = ".ssh/authorized_keys";
  const tmp = `${remote}.korektup-new`;
  const sftp = (batch: string) => run("sftp", ["-b", "-", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", SSH_ALIAS], { input: batch, timeout: 60000 });
  try {
    const got = await sftp(`get ${remote} ${local}\n`);
    if (got.code !== 0 || !existsSync(local)) return "absent";
    const lines = readSafe(local).split("\n");
    const kept = lines.filter((l) => !l.split(/\s+/).includes(body));
    if (kept.length === lines.length) return "absent";
    writeFileSync(local, kept.join("\n"), { mode: 0o600 });
    must(await sftp(`-rm ${tmp}\nput ${local} ${tmp}\n`), `sftp put ${tmp}`);
    // OpenSSH's sftp renames atomically over an existing file (posix-rename). A server without that
    // extension refuses to overwrite, then the old file is removed right before the rename.
    if ((await sftp(`rename ${tmp} ${remote}\n`)).code !== 0) {
      must(await sftp(`rm ${remote}\nrename ${tmp} ${remote}\n`), `sftp rename ${tmp}`);
    }
    return "removed";
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export interface BoxSpace { at: number; size: string; used: string; avail: string; percent: number }

export function parseDf(out: string): Omit<BoxSpace, "at"> | null {
  const last = out.trim().split("\n").pop() ?? "";
  const f = last.trim().split(/\s+/);
  const size = /^[\d.,]+[KMGTPE]?i?B?$/i;
  if (f.length < 5 || !size.test(f[1]!) || !size.test(f[2]!) || !size.test(f[3]!) || !/^\d{1,3}%$/.test(f[4]!)) return null;
  return { size: f[1]!, used: f[2]!, avail: f[3]!, percent: Number(f[4]!.slice(0, -1)) };
}

export function readBoxSpace(text = readSafe(P.space)): BoxSpace | null {
  const [at, ...rest] = text.trim().split(/\s+/);
  const p = parseDf(`x ${rest.join(" ")}`);
  const n = Number(at);
  return p && Number.isInteger(n) && n > 0 ? { at: n, ...p } : null;
}

let lastSpace: BoxSpace | null = null;

export const boxSpace = (): BoxSpace | null => {
  const stored = readBoxSpace();
  return lastSpace && (!stored || lastSpace.at >= stored.at) ? lastSpace : stored;
};

export async function refreshBoxSpace(): Promise<BoxSpace | null> {
  if (DEV) return (lastSpace = { at: Math.floor(Date.now() / 1000), size: "1.0T", used: "184G", avail: "840G", percent: 18 });
  if (!cfg.host || !existsSync(P.sshKey) || !which("ssh")) return null;
  const r = await run("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10", SSH_ALIAS, "df", "-h"], { timeout: 25000, detached: true });
  const p = r.code === 0 ? parseDf(r.out) : null;
  if (!p) return null;
  const space = (lastSpace = { at: Math.floor(Date.now() / 1000), ...p });
  if (process.getuid?.() === 0 && existsSync(P.installDir)) {
    try { writeFileSync(P.space, `${space.at} ${p.size} ${p.used} ${p.avail} ${p.percent}%\n`, { mode: 0o600 }); } catch { /* only a cache */ }
  }
  return space;
}
