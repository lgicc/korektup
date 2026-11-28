import { describe, expect, test } from "bun:test";
import { appTarget, composeOverride, issueUrl, parseDeployment, parsePhpResult, PHP_PIN_DATABASE, PHP_PIN_SERVICE, PHP_ROLLBACK, pinTarget } from "../src/services/coolify-dropin.ts";
import type { ImageRecord } from "../src/services/images.ts";

const rec = (o: Partial<ImageRecord>): ImageRecord => ({
  container: "c", ref: "x:latest", id: "sha256:" + "a".repeat(64), running: true, project: "p", env: "e", resource: "r",
  labels: {}, volumes: [], binds: [], sources: [], digests: [], local: true, ...o,
});
const appLabels = (extra: Record<string, string> = {}) => ({ "coolify.type": "application", "coolify.applicationUuid": "k8s3j2wq", "coolify.projectName": "shop", ...extra });
const svcLabels = { "coolify.type": "service", "coolify.serviceUuid": "zz9q1w2e", "coolify.projectName": "analytics", "coolify.service.subName": "postgresql" };
const PIN = `postgres@sha256:${"c".repeat(64)}`;

describe("drop-in targets", () => {
  test("a saved app image tagged with its commit can be rolled back", () => {
    expect(appTarget(rec({ ref: "k8s3j2wq:4f2a9c1e", labels: appLabels() }))).toEqual({ uuid: "k8s3j2wq", commit: "4f2a9c1e", ref: "k8s3j2wq:4f2a9c1e" });
    expect(appTarget(rec({ ref: "k8s3j2wq:latest", labels: appLabels() }))).toBeNull();
    expect(appTarget(rec({ ref: "k8s3j2wq:4f2a9c1e", labels: appLabels({ "coolify.pullRequestId": "3" }) }))).toBeNull();
    expect(appTarget(rec({ ref: "k8s3j2wq:4f2a9c1e", labels: appLabels(), local: false }))).toBeNull();
    expect(appTarget(rec({ ref: "k8s3j2wq:4f2a9c1e", labels: svcLabels }))).toBeNull();
  });

  test("registry images: pinned per service part, standalone database or Docker Image app", () => {
    const reg = { digests: [PIN], local: false };
    // the compose key comes from the container name, not from the slugified subName label
    expect(pinTarget(rec({ container: "my_db-zz9q1w2e", ref: "postgres:16", labels: svcLabels, ...reg }))).toEqual({ kind: "service", uuid: "zz9q1w2e", part: "my_db", pin: PIN, ref: "postgres:16" });
    expect(pinTarget(rec({ container: "postgresql-other", ref: "postgres:16", labels: svcLabels, ...reg }))).toBeNull();
    const db = { "coolify.type": "database", "coolify.databaseUuid": "a1b2c3d4", "coolify.projectName": "shop" };
    expect(pinTarget(rec({ ref: "postgres:16", labels: db, ...reg }))).toEqual({ kind: "database", uuid: "a1b2c3d4", pin: PIN, ref: "postgres:16" });
    expect(pinTarget(rec({ ref: "postgres:16", labels: appLabels(), ...reg }))?.kind).toBe("dockerimage");
    expect(pinTarget(rec({ ref: "postgres:16", labels: svcLabels }))).toBeNull();
    expect(pinTarget(rec({ ref: "postgres:16", labels: appLabels({ "coolify.pullRequestId": "2" }), ...reg }))).toBeNull();
    expect(pinTarget(rec({ container: "a b-zz9q1w2e", ref: "postgres:16", labels: svcLabels, ...reg }))).toBeNull();
  });

  test("Coolify page links must be plain http(s) URLs", () => {
    const url = "https://coolify.example.com/project/p1/environment/e1/service/zz9q1w2e";
    expect(parsePhpResult(`KOREKTUP-RESULT\t{"status":"queued","url":"${url}"}`)?.url).toBe(url);
    expect(parsePhpResult(`KOREKTUP-RESULT\t{"status":"queued","url":"javascript:alert(1)"}`)?.url).toBeUndefined();
    expect(parsePhpResult(`KOREKTUP-RESULT\t{"status":"queued","url":"https://x.com/a?b=<c>"}`)?.url).toBeUndefined();
  });
});

describe("talking to Coolify", () => {
  test("only the marked result line counts, other output is ignored", () => {
    expect(parsePhpResult(`noise\nKOREKTUP-RESULT\t{"status":"queued","deployment":"abc123"}\n`)).toEqual({ status: "queued", deployment: "abc123", message: undefined });
    expect(parsePhpResult(`KOREKTUP-RESULT\t{"status":"queued","deployment":"a b; rm"}`)?.deployment).toBeUndefined();
    expect(parsePhpResult("PHP Fatal error: x")).toBeNull();
    expect(parsePhpResult("KOREKTUP-RESULT\tnot json")).toBeNull();
  });

  test("arguments reach PHP only as environment variables", () => {
    expect(PHP_ROLLBACK).toContain("getenv('KT_UUID')");
    expect(PHP_ROLLBACK).toContain("rollback: true");
    expect(PHP_ROLLBACK).not.toContain("$argv");
    expect(PHP_PIN_SERVICE).toContain("getenv('KT_PINS')");
  });

  test("PHP source keeps its backslashes (namespaces, regex)", () => {
    expect(PHP_ROLLBACK).toContain(String.raw`App\Models\Application::where`);
    expect(PHP_PIN_SERVICE).toContain(String.raw`'/^(\s*image:\s*)([\'"]?)'`);
    expect(PHP_PIN_SERVICE).toContain(String.raw`'\2([ \t]*(?:#[^\r\n]*)?\r?)$/m'`);
    expect(PHP_PIN_DATABASE).toContain(String.raw`$c = 'App\\Models\\' . $c;`);
  });

  test("result carries the previous image values", () => {
    expect(parsePhpResult(`KOREKTUP-RESULT\t{"status":"queued","old":{"postgresql":"postgres:16","x":3}}`)?.old).toEqual({ postgresql: "postgres:16" });
  });

  test("deployment row: status and whether Coolify built", () => {
    expect(parseDeployment("finished\tf\n")).toEqual({ status: "finished", built: false });
    expect(parseDeployment("finished\tt")).toEqual({ status: "finished", built: true });
    expect(parseDeployment("")).toBeNull();
  });

  test("compose override only swaps the image", () => {
    expect(composeOverride("k8s3j2wq", "k8s3j2wq:4f2a9c1e")).toBe('services:\n  k8s3j2wq:\n    image: "k8s3j2wq:4f2a9c1e"\n');
  });

  test("issue link carries versions and the error, nothing else", () => {
    const url = issueUrl({ step: "StartService", message: "boom", coolify: "4.7.9", what: "service" });
    expect(url.startsWith("https://github.com/lgicc/korektup/issues/new?title=")).toBe(true);
    const body = decodeURIComponent(url.split("&body=")[1]!);
    expect(body).toContain("Coolify: 4.7.9");
    expect(body).toContain("boom");
  });
});
