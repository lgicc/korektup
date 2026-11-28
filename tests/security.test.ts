/** Release signatures, restic's GPG check, the restore parsers and new config values. */
import { describe, expect, test } from "bun:test";
import { generateKeyPairSync, sign } from "node:crypto";
import { sanitizeConfig } from "../src/config/schema.ts";
import { RELEASE_PUBKEY, RESTIC_GPG_FPR, RESTIC_GPG_KEY } from "../src/keys.ts";
import { parseLs, parseSnapshots } from "../src/screens/restore.ts";
import { gpgValid, snapshotHosts } from "../src/services/restic.ts";
import { withoutSshBlock } from "../src/services/ssh.ts";
import { validSignature } from "../src/system/net.ts";

describe("release signature (SHA256SUMS.sig)", () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const pub = publicKey.export({ type: "spki", format: "pem" }).toString();
  const sums = Buffer.from("abc123  korektup-linux-x64\n");
  const sig = sign(null, sums, privateKey).toString("base64");

  test("valid signature is accepted, anything else is not", () => {
    expect(validSignature(sums, sig, pub)).toBe(true);
    expect(validSignature(sums, sig + "\n", pub)).toBe(true);
    expect(validSignature(Buffer.from("abc124  korektup-linux-x64\n"), sig, pub)).toBe(false);
    expect(validSignature(sums, "", pub)).toBe(false);
    expect(validSignature(sums, "not base64 at all!", pub)).toBe(false);
    // signed with another key → not ours
    expect(validSignature(sums, sig)).toBe(false);
  });

  test("the built-in release key is a valid Ed25519 public key", () => {
    expect(RELEASE_PUBKEY).toMatch(/^-----BEGIN PUBLIC KEY-----\n[A-Za-z0-9+/=]+\n-----END PUBLIC KEY-----\n$/);
    expect(validSignature(sums, sig, RELEASE_PUBKEY)).toBe(false); // must not throw
  });
});

describe("restic GPG check", () => {
  const line = (fpr: string) => `[GNUPG:] VALIDSIG ${fpr} 2026-11-19 1795087821 0 4 0 1 10 00 ${fpr}`;
  test("only a VALIDSIG whose primary key is restic's counts", () => {
    expect(gpgValid(`[GNUPG:] GOODSIG 91A6868BD3F7A907 x\n${line(RESTIC_GPG_FPR)}\n`, RESTIC_GPG_FPR)).toBe(true);
    expect(gpgValid(line("0".repeat(40)), RESTIC_GPG_FPR)).toBe(false);
    expect(gpgValid("[GNUPG:] GOODSIG 91A6868BD3F7A907 x\n[GNUPG:] BADSIG x", RESTIC_GPG_FPR)).toBe(false);
    expect(gpgValid("", RESTIC_GPG_FPR)).toBe(false);
  });
  test("the embedded key is an OpenPGP public key packet", () => {
    const b = Buffer.from(RESTIC_GPG_KEY, "base64");
    expect(b.length).toBeGreaterThan(1000);
    expect(b[0]! & 0x80).toBe(0x80); // packet tag bit
  });
});

describe("restore parsers", () => {
  test("snapshots: newest first, invalid entries dropped", () => {
    const json = JSON.stringify([
      { id: "a".repeat(64), short_id: "aaaaaaaa", time: "2026-11-20T03:00:00Z", hostname: "h1", paths: ["/data/coolify", "relative", "/x/../y"], summary: { total_bytes_processed: 1024 } },
      { id: "b".repeat(64), short_id: "bbbbbbbb", time: "2026-11-27T03:00:00Z", hostname: "h\x1b[31m2", paths: ["/srv"] },
      { id: "nothex", time: "2026-11-27T03:00:00Z" },
      { id: "c".repeat(64), time: "garbage" },
    ]);
    const s = parseSnapshots(json);
    expect(s.map((x) => x.short)).toEqual(["bbbbbbbb", "aaaaaaaa"]);
    expect(s[0]!.host).toBe("h2");
    expect(s[1]!.paths).toEqual(["/data/coolify"]);
    expect(s[1]!.bytes).toBe(1024);
    expect(parseSnapshots("not json")).toEqual([]);
  });

  test("ls: only direct children of the folder, folders first", () => {
    const out = [
      JSON.stringify({ struct_type: "snapshot", id: "x", paths: ["/data"] }),
      JSON.stringify({ struct_type: "node", name: "data", type: "dir", path: "/data" }),
      JSON.stringify({ struct_type: "node", name: "z.txt", type: "file", path: "/data/z.txt", size: 12 }),
      JSON.stringify({ struct_type: "node", name: "apps", type: "dir", path: "/data/apps" }),
      JSON.stringify({ struct_type: "node", name: "deep", type: "file", path: "/data/apps/deep" }),
      "garbage",
    ].join("\n");
    expect(parseLs(out, "/data")).toEqual([
      { name: "apps", path: "/data/apps", type: "dir", size: undefined },
      { name: "z.txt", path: "/data/z.txt", type: "file", size: 12 },
    ]);
  });
});

describe("config and ssh", () => {
  test("heartbeat URL: only plain http(s) URLs are kept", () => {
    const url = (u: unknown) => sanitizeConfig({ settings: { monitorUrl: u } }).settings?.monitorUrl;
    expect(url("https://hc-ping.com/1234-abcd")).toBe("https://hc-ping.com/1234-abcd");
    expect(url("https://kuma.example.com:3001/api/push/Ab12?status=up&msg=OK")).toBe("https://kuma.example.com:3001/api/push/Ab12?status=up&msg=OK");
    for (const bad of ["ftp://x.de/a", "https://x.de/$(id)", "https://x.de/`id`", 'https://x.de/"a', "https://x.de/a b", "https://x.de/\n", 42]) {
      expect(url(bad)).toBeUndefined();
    }
  });

  test("restic updates are on by default and can be switched off", () => {
    expect(sanitizeConfig({}).settings?.resticAutoUpdate).toBe(true);
    expect(sanitizeConfig({ settings: { resticAutoUpdate: false } }).settings?.resticAutoUpdate).toBe(false);
  });

  test("hostTag (after a server move): only a plain name is kept", () => {
    expect(sanitizeConfig({ hostTag: "coolify-old.example" }).hostTag).toBe("coolify-old.example");
    for (const bad of ["a b", "$(id)", "", "x".repeat(65), 7]) expect(sanitizeConfig({ hostTag: bad }).hostTag).toBeUndefined();
  });

  test("snapshot hosts: only korektup's snapshots, per server, newest first", () => {
    const hosts = snapshotHosts([
      { hostname: "old", tags: ["coolify"], time: "2026-11-01T03:00:00Z" },
      { hostname: "old", tags: ["coolify"], time: "2026-11-20T03:00:00Z" },
      { hostname: "new", tags: ["coolify"], time: "2026-11-27T03:00:00Z" },
      { hostname: "laptop", tags: ["other"], time: "2026-11-28T03:00:00Z" },
      { hostname: "bad name", tags: ["coolify"] },
    ]);
    expect(hosts.map((h) => [h.name, h.count])).toEqual([["new", 1], ["old", 2]]);
    expect(hosts[1]!.lastTime).toBe(Date.parse("2026-11-20T03:00:00Z") / 1000);
  });

  test("uninstall removes only the Host storagebox block", () => {
    const cfg = "Host github.com\n    User git\n\nHost storagebox\n    HostName u1.your-storagebox.de\n    Port 23\n\nHost other\n    Port 2222\n";
    expect(withoutSshBlock(cfg)).toBe("Host github.com\n    User git\n\nHost other\n    Port 2222\n");
    expect(withoutSshBlock("Host storagebox\n    Port 23\n")).toBe("");
  });
});
