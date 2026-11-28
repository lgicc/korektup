import { describe, expect, test } from "bun:test";
import { setConfig } from "../src/config/store.ts";
import { HETZNER_FINGERPRINTS } from "../src/constants.ts";
import { buildSshBlock, configIdentityFiles, mergeSshConfig, parseFingerprints, sshBlock } from "../src/services/ssh.ts";

const prep = () => setConfig({ host: "u1.your-storagebox.de", user: "u1", port: 23, repoPath: "restic-coolify" });

test("configIdentityFiles", () => {
  const cfgText = [
    "Host box",
    "  IdentityFile ~/.ssh/keys/box_ed25519",
    "  identityfile=\"/opt/keys/hetzner\"",
    "  IdentityFile %d/.ssh/other # comment",
    "  User u1",
  ].join("\n");
  expect(configIdentityFiles(cfgText)).toEqual(["/root/.ssh/keys/box_ed25519", "/opt/keys/hetzner", "/root/.ssh/other"]);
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
