#!/usr/bin/env bun
// Bumps, tags, pushes, waits for the Release workflow, then signs and publishes the draft.
//   bun run release <X.Y.Z | patch | minor | major> [key file]
// Runs with bun or node on any OS. Needs git and a logged-in gh.
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { createPrivateKey } from "node:crypto";
import { REPO, ROOT, defaultKeyPath, signRelease } from "./sign-release.mjs";
import { ding } from "./ding.mjs";

const die = (msg) => {
  console.error(`✘ ${msg}`);
  process.exit(1);
};
const step = (msg) => console.log(`\n── ${msg}`);
const run = (cmd, args) => execFileSync(cmd, args, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const ok = (cmd, args) => spawnSync(cmd, args, { cwd: ROOT, stdio: "ignore" }).status === 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const [arg, keyArg] = process.argv.slice(2);
if (!arg) die("usage: bun run release <X.Y.Z | patch | minor | major> [key file]");
const keyPath = keyArg || defaultKeyPath();

const PKG_FILE = join(ROOT, "package.json");
const SRC_FILE = join(ROOT, "src", "constants.ts");
const PKG_RE = /^(  "version": ")([^"]+)(")/m;
const SRC_RE = /^(export const VERSION = ")([^"]+)(";)/m;
const pkgText = readFileSync(PKG_FILE, "utf8");
const srcText = readFileSync(SRC_FILE, "utf8");
const cur = srcText.match(SRC_RE)?.[2];
const pkgVer = pkgText.match(PKG_RE)?.[2];
if (!cur) die("VERSION not found in src/constants.ts");
if (cur !== pkgVer) die(`versions disagree: package.json=${pkgVer}, src/constants.ts=${cur}. Fix that first`);

const [ma, mi, pa] = cur.split(".").map(Number);
const next = { patch: `${ma}.${mi}.${pa + 1}`, minor: `${ma}.${mi + 1}.0`, major: `${ma + 1}.0.0` }[arg] ?? arg.replace(/^v/, "");
if (!/^\d+\.\d+\.\d+$/.test(next)) die(`not a version: ${arg}`);
const [na, ni, np] = next.split(".").map(Number);
if ((na - ma || ni - mi || np - pa) < 0) die(`${next} is lower than the current ${cur}`);
const tag = `v${next}`;
// Same version = retry after a failed workflow: already bumped, so no new commit.
const bump = next !== cur;

// Check everything that could fail later before anything is pushed.
step("Checks");
if (!ok("gh", ["--version"])) die("gh not installed (https://cli.github.com)");
if (!ok("gh", ["auth", "status"])) die("gh not logged in, run: gh auth login");
try {
  createPrivateKey(readFileSync(keyPath));
} catch {
  die(`signing key not found: ${keyPath}\n  put it at release-signing.key in the repo folder (gitignored)`);
}
if (run("git", ["rev-parse", "--abbrev-ref", "HEAD"]) !== "main") die("not on main");
if (run("git", ["status", "--porcelain"])) die("working tree not clean, commit or stash first");
run("git", ["fetch", "--quiet", "--tags", "origin", "main"]);
if (run("git", ["rev-parse", "HEAD"]) !== run("git", ["rev-parse", "origin/main"])) die("main is not in sync with origin/main, pull/push first");
if (ok("git", ["rev-parse", "-q", "--verify", `refs/tags/${tag}`])) die(`tag ${tag} already exists`);
console.log(bump ? `✔ ${cur} → ${next}` : `✔ re-releasing ${next} (already bumped, no new commit)`);

const rl = createInterface({ input: process.stdin, output: process.stdout });
const answer = await rl.question(`Release ${tag}? [y/N] `);
rl.close();
if (!/^y(es)?$/i.test(answer.trim())) die("aborted");

if (bump) {
  step("Bumping version");
  writeFileSync(PKG_FILE, pkgText.replace(PKG_RE, `$1${next}$3`));
  writeFileSync(SRC_FILE, srcText.replace(SRC_RE, `$1${next}$3`));
  run("git", ["add", "package.json", "src/constants.ts"]);
  run("git", ["commit", "--quiet", "-m", `Release ${tag}`]);
}
run("git", ["tag", "-a", tag, "-m", tag]);
run("git", ["push", "--quiet", "--atomic", "origin", "main", tag]);
console.log(`✔ pushed main + ${tag}`);

step("Waiting for the Release workflow");
let runId = "";
for (let i = 0; i < 30 && !runId; i++) {
  const list = JSON.parse(run("gh", ["run", "list", "--repo", REPO, "--workflow", "release.yml", "--event", "push",
    "--limit", "20", "--json", "databaseId,headBranch"]));
  runId = String(list.find((r) => r.headBranch === tag)?.databaseId ?? "");
  if (!runId) await sleep(2000);
}
if (!runId) die(`no workflow run for ${tag} showed up. Check https://github.com/${REPO}/actions,\n  then run: bun scripts/sign-release.mjs ${tag}`);

const watch = spawnSync("gh", ["run", "watch", runId, "--repo", REPO, "--exit-status", "--interval", "10"], { cwd: ROOT, stdio: "inherit" });
if (watch.status !== 0) {
  die(`Release workflow failed, nothing was published.
  Logs:   gh run view ${runId} --repo ${REPO} --log-failed
  Retry after fixing (the version bump stays on main):
    gh release delete ${tag} --repo ${REPO} --yes
    git push origin :refs/tags/${tag}
    git tag -d ${tag}
    bun run release ${next}`);
}

step("Signing and publishing");
try {
  signRelease(tag, keyPath);
} catch (e) {
  die(`${e.message}\n  the draft is still there, retry with: bun scripts/sign-release.mjs ${tag}`);
}
ding();
