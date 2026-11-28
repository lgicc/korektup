/** Release signatures, restic's GPG check, the restore parsers and new config values. */
import { describe, expect, test } from "bun:test";
import { createPublicKey, generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { foreignActivity, GUARD_WINDOW } from "../src/commands/guard.ts";
import { sanitizeConfig } from "../src/config/schema.ts";
import { RELEASE_PUBKEY, RESTIC_GPG_FPR } from "../src/keys.ts";
import { parseLs, parseSnapshots } from "../src/screens/restore.ts";
import { gpgValid, snapshotHosts } from "../src/services/restic.ts";
import { withoutSshBlock } from "../src/services/ssh.ts";
import { currentKeyId } from "../src/steps/password.ts";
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
    expect(createPublicKey(RELEASE_PUBKEY).asymmetricKeyType).toBe("ed25519");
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

describe("restic key rotation", () => {
  test("currentKeyId finds the key in use", () => {
    const json = JSON.stringify([{ current: false, id: "aaaa1111" }, { current: true, id: "bbbb2222cccc" }]);
    expect(currentKeyId(json)).toBe("bbbb2222cccc");
  });
  test("odd or missing ids are refused", () => {
    expect(currentKeyId(JSON.stringify([{ current: true, id: "--all" }]))).toBeNull();
    expect(currentKeyId("not json")).toBeNull();
    expect(currentKeyId("[]")).toBeNull();
  });
});

describe("retention guard", () => {
  const now = 1_800_000_000;
  const iso = (s: number) => new Date(s * 1000).toISOString();
  const snaps = (...xs: [string[], number][]) => JSON.stringify(xs.map(([tags, time]) => ({ tags, time: iso(time) })));
  test("another machine backing up under the same name right now blocks retention", () => {
    const hit = foreignActivity(snaps([["coolify", "m-aaaaaaaaaaaa"], now - 3600], [["coolify", "m-bbbbbbbbbbbb"], now - 7200]), "m-aaaaaaaaaaaa", now - 86400, now);
    expect(hit?.tag).toBe("m-bbbbbbbbbbbb");
  });
  test("snapshots of the old server from before the takeover do not count", () => {
    expect(foreignActivity(snaps([["coolify", "m-bbbbbbbbbbbb"], now - 90000]), "m-aaaaaaaaaaaa", now - 86400, now)).toBeNull();
  });
  test("activity older than the window, without a machine tag or of other snapshot kinds does not count", () => {
    expect(foreignActivity(snaps([["coolify", "m-bbbbbbbbbbbb"], now - GUARD_WINDOW - 10]), "m-aaaaaaaaaaaa", 0, now)).toBeNull();
    expect(foreignActivity(snaps([["coolify"], now - 60]), "m-aaaaaaaaaaaa", 0, now)).toBeNull();
    expect(foreignActivity(snaps([["korektup-image", "m-bbbbbbbbbbbb"], now - 60]), "m-aaaaaaaaaaaa", 0, now)).toBeNull();
    expect(foreignActivity("oops", "m-a", 0, now)).toBeNull();
  });
});

test("install.sh verifies with the same release key as the binary", () => {
  const sh = readFileSync(new URL("../install.sh", import.meta.url), "utf8");
  const m = /RELEASE_PUBKEY='([^']*)'/.exec(sh);
  expect(m?.[1]?.trim()).toBe(RELEASE_PUBKEY.trim());
  expect(sh).toContain("openssl pkeyutl -verify -pubin");
});
