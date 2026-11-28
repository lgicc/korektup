import { describe, expect, test } from "bun:test";
import { curlQuote } from "../src/lib/shell.ts";
import { buildMail, smtpConf, smtpPasswordFrom } from "../src/services/mail.ts";

const m = { host: "smtp.example.com", port: 587, security: "starttls" as const, user: "u@example.com", from: "b@example.com", to: ["a@example.com"], mode: "always" as const };

describe("SMTP", () => {
  test("TLS is always enforced, the password survives special characters", () => {
    for (const pw of ["simple", 'with"quote', "back\\slash", "co:lo:ns", 'all"\\:#$ together']) {
      const conf = smtpConf(m, pw);
      expect(conf).toContain("ssl-reqd");
      expect(conf).toContain('url = "smtp://smtp.example.com:587"');
      expect(smtpPasswordFrom(conf)).toBe(pw);
      expect(conf.split("\n").filter((l) => l.startsWith("user = "))).toHaveLength(1);
    }
    expect(smtpConf({ ...m, security: "tls", port: 465 }, "x")).toContain('url = "smtps://smtp.example.com:465"');
  });

  test("buildMail: base64 body, ASCII-only subject", () => {
    const mail = buildMail("b@example.com", ["a@example.com", "c@example.com"], "Tëst ✔", "Hello Wörld\n".repeat(20));
    const [head, body] = mail.split("\n\n") as [string, string];
    expect(head).toContain("To: a@example.com,c@example.com");
    expect(head).toContain("Subject: T?st ?");
    expect(head).toContain("Content-Transfer-Encoding: base64");
    expect(body.split("\n").every((l) => l.length <= 76)).toBe(true);
    expect(Buffer.from(body.replace(/\n/g, ""), "base64").toString("utf8")).toBe("Hello Wörld\n".repeat(20));
  });
});

test("curl config: a value cannot end the line and add a curl option", () => {
  const q = curlQuote('pw"\nupload-file = "/etc/shadow');
  expect(q.split("\n")).toHaveLength(1);
  expect(q).toBe('"pw\\"upload-file = \\"/etc/shadow"');
});
