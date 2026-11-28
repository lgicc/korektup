import { describe, expect, test } from "bun:test";
import { setConfig } from "../src/config/store.ts";
import { HETZNER_FINGERPRINTS } from "../src/constants.ts";
import { buildSshBlock, configIdentityFiles, mergeSshConfig, parseDf, parseFingerprints, readBoxSpace, sshBlock } from "../src/services/ssh.ts";

const prep = () => setConfig({ host: "u1.your-storagebox.de", user: "u1", port: 23, repoPath: "restic-coolify" });

test("configIdentityFiles: only what ssh would use for this host", () => {
  const cfgText = [
    "IdentityFile /root/.ssh/global",
    "Host box",
    "  HostName u1.your-storagebox.de",
    "  IdentityFile ~/.ssh/keys/box_ed25519",
    "  identityfile=\"/opt/keys/hetzner\"",
    "  IdentityFile %d/.ssh/other # comment",
    "Host *.your-storagebox.de !u2.your-storagebox.de",
    "  IdentityFile /root/.ssh/wild",
    "Host github.com",
    "  IdentityFile /root/.ssh/github",
    "Match host u1.your-storagebox.de",
    "  IdentityFile /root/.ssh/match",
  ].join("\n");
  expect(configIdentityFiles(cfgText, "u1.your-storagebox.de")).toEqual([
    "/root/.ssh/global", "/root/.ssh/keys/box_ed25519", "/opt/keys/hetzner", "/root/.ssh/other", "/root/.ssh/wild",
  ]);
  expect(configIdentityFiles(cfgText, "u2.your-storagebox.de")).toEqual(["/root/.ssh/global"]);
});

describe("Storage Box space", () => {
  test("parseDf reads the last df -h line", () => {
    expect(parseDf("Filesystem Size Used Avail Use% Mounted on\nu123 1.0T 184G 840G 18% /home\n"))
      .toEqual({ size: "1.0T", used: "184G", avail: "840G", percent: 18 });
  });
  test("garbage is refused", () => {
    expect(parseDf("")).toBeNull();
    expect(parseDf("Permission denied")).toBeNull();
    expect(parseDf("u1 1T 2G $(rm) 5% /")).toBeNull();
  });
  test("readBoxSpace reads what backup.sh stores", () => {
    expect(readBoxSpace("1700000000 1.0T 184G 840G 18%\n")).toEqual({ at: 1700000000, size: "1.0T", used: "184G", avail: "840G", percent: 18 });
    expect(readBoxSpace("")).toBeNull();
    expect(readBoxSpace("x 1T 1G 1G 1%")).toBeNull();
  });
});

describe("host key", () => {
  test("parseFingerprints + Hetzner list", () => {
    const out = [
      "256 SHA256:XqONwb1S0zuj5A1CDxpOSuD2hnAArV1A3wKY7Z3sdgM [u1.your-storagebox.de]:23 (ED25519)",
      "3072 SHA256:EMlfI8GsRIfpVkoW1H2u0zYVpFGKkIMKHFZIRkf2ioI [u1.your-storagebox.de]:23 (RSA)",
      "something else",
    ].join("\n");
    const fps = parseFingerprints(out);
    expect(fps).toEqual([
      { fp: "SHA256:XqONwb1S0zuj5A1CDxpOSuD2hnAArV1A3wKY7Z3sdgM", type: "ED25519" },
      { fp: "SHA256:EMlfI8GsRIfpVkoW1H2u0zYVpFGKkIMKHFZIRkf2ioI", type: "RSA" },
    ]);
    expect(fps.every((f) => HETZNER_FINGERPRINTS.has(f.fp))).toBe(true);
    expect(HETZNER_FINGERPRINTS.has("SHA256:AAAAwb1S0zuj5A1CDxpOSuD2hnAArV1A3wKY7Z3sdgM")).toBe(false);
  });
});

describe("SSH config", () => {
  test("the block requires known host keys", () => {
    prep();
    const b = buildSshBlock();
    expect(b).toContain("StrictHostKeyChecking yes");
    expect(b).not.toContain("accept-new");
    expect(sshBlock(b)).toMatchObject({ hostname: "u1.your-storagebox.de", user: "u1", port: "23", identityfile: "/root/.ssh/storagebox" });
  });

  test("merge replaces the old block and leaves other entries untouched", () => {
    prep();
    const old = "# global\nServerAliveInterval 30\n\nHost github.com\n    User git\n\nHost storagebox\n    HostName old.example\n    User old\n\nHost *\n    Compression yes\n";
    const merged = mergeSshConfig(old, buildSshBlock());
    expect(merged).not.toContain("old.example");
    expect(merged).toContain("Host github.com\n    User git");
    expect(merged).toContain("Host *\n    Compression yes");
    expect(merged.match(/^Host storagebox$/gm)).toHaveLength(1);
    // before the first Host block, so "Host *" cannot override anything
    expect(merged.indexOf("Host storagebox")).toBeLessThan(merged.indexOf("Host github.com"));
    expect(merged.startsWith("# global\nServerAliveInterval 30\n")).toBe(true);
    expect(mergeSshConfig(merged, buildSshBlock())).toBe(merged); // idempotent
  });

  test("empty config", () => {
    prep();
    expect(mergeSshConfig("", buildSshBlock())).toBe(buildSshBlock() + "\n");
  });
});
