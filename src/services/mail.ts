/**
 * E-mail via curl. The SMTP credentials only ever live in smtp.conf (root, 0600), which curl reads
 * with `-K` – never on a command line. TLS is always required (ssl-reqd).
 */
import { rmSync, writeFileSync } from "node:fs";
import { DEV, HOST_SAFE, MARKER, P } from "../constants.ts";
import type { MailCfg } from "../config/schema.ts";
import { cfg } from "../config/store.ts";
import { curlQuote } from "../lib/shell.ts";
import { makeTmpDir } from "../system/fs.ts";
import { act, type Res } from "../system/process.ts";

/** curl config file with the SMTP account. */
export function smtpConf(m: MailCfg, password: string): string {
  const L = [
    `# ${MARKER} – SMTP credentials, root only (0600)`,
    `url = ${curlQuote(`${m.security === "tls" ? "smtps" : "smtp"}://${m.host}:${m.port}`)}`,
    "ssl-reqd",
  ];
  if (m.user) L.push(`user = ${curlQuote(`${m.user}:${password}`)}`);
  return L.join("\n") + "\n";
}

/** Reads the stored SMTP password from an existing smtp.conf (for "keep unchanged"). */
export function smtpPasswordFrom(conf: string): string | null {
  const m = /^user = "((?:[^"\\]|\\.)*)"\s*$/m.exec(conf);
  if (!m) return null;
  const raw = m[1]!.replace(/\\(.)/g, "$1");
  const i = raw.indexOf(":");
  return i >= 0 ? raw.slice(i + 1) : null;
}

/** Complete RFC 5322 message; the body is base64 so any language/charset is safe. */
export function buildMail(from: string, to: string[], subject: string, body: string): string {
  const b64 = Buffer.from(body, "utf8").toString("base64").replace(/(.{76})/g, "$1\n");
  return [
    `From: korektup <${from}>`,
    `To: ${to.join(",")}`,
    `Subject: ${subject.replace(/[^\x20-\x7e]/g, "?")}`,
    `Date: ${new Date().toUTCString().replace("GMT", "+0000")}`,
    `Message-ID: <${Date.now()}.${process.pid}@${HOST_SAFE}>`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "Auto-Submitted: auto-generated",
    "",
    b64,
    "",
  ].join("\n");
}

export async function sendMail(subject: string, body: string): Promise<Res> {
  const m = cfg.mail!;
  const dir = await makeTmpDir();
  const file = `${dir}/mail.eml`;
  const args = [
    "-sS", "--crlf", "--connect-timeout", "15", "--max-time", "60", "-K", P.smtp,
    "--mail-from", m.from, ...m.to.flatMap((x) => ["--mail-rcpt", x]), "--upload-file", file,
  ];
  try {
    if (!DEV) writeFileSync(file, buildMail(m.from, m.to, subject, body), { mode: 0o600, flag: "wx" });
    return await act("curl", args, { timeout: 70000 });
  } finally {
    if (!DEV) rmSync(dir, { recursive: true, force: true });
  }
}
