/**
 * Puts a restored image back into service through Coolify itself. Not a public API: written against
 * Coolify v4.7.9 (queue_application_deployment, GetRollbackImages, Service::parse, StartService,
 * StartDatabase, the table application_deployment_queues). When Coolify changes these, the calls
 * fail and reportFailure() tells the user how to do it by hand.
 */
import { rmSync, writeFileSync } from "node:fs";
import { DEV, P, REPO, VERSION } from "../constants.ts";
import { t } from "../i18n/index.ts";
import { sleep } from "../lib/format.ts";
import { clean } from "../lib/text.ts";
import { makeTmpDir } from "../system/fs.ts";
import { act, run } from "../system/process.ts";
import { isImageRef, pinRef, type ImageRecord } from "./images.ts";
import { resourceOf } from "./scan.ts";

const UUID = /^[A-Za-z0-9_-]{1,64}$/;
const COMMIT = /^[0-9a-f]{7,40}$/;

export interface AppTarget { uuid: string; commit: string; ref: string }
/** A registry image whose exact version Coolify can be pinned to; `part` is the compose service inside a Coolify service. */
export interface PinTarget { kind: "service" | "database" | "dockerimage"; uuid: string; part?: string; pin: string; ref: string }

/** A saved image of an app Coolify built from git, tagged "<repo>:<commit>" (production_image_name). */
export function appTarget(r: ImageRecord): AppTarget | null {
  const res = resourceOf(r.labels, r.container);
  if (!r.local || res?.kind !== "application" || res.pr || !UUID.test(res.uuid)) return null;
  const commit = r.ref.split("@")[0]!.split(":").pop() ?? "";
  return COMMIT.test(commit) && isImageRef(r.ref) ? { uuid: res.uuid, commit, ref: r.ref } : null;
}

export function pinTarget(r: ImageRecord): PinTarget | null {
  const res = resourceOf(r.labels, r.container);
  const pin = pinRef(r);
  if (!res || res.pr || !pin || !isImageRef(pin) || !UUID.test(res.uuid)) return null;
  if (res.kind === "service") {
    // the container is "<compose service>-<service uuid>"; the subName label is a slug of the display name
    const part = r.container.endsWith(`-${res.uuid}`) ? r.container.slice(0, -res.uuid.length - 1) : "";
    return UUID.test(part) ? { kind: "service", uuid: res.uuid, part, pin, ref: r.ref } : null;
  }
  return { kind: res.kind === "database" ? "database" : "dockerimage", uuid: res.uuid, pin, ref: r.ref };
}

const MARK = "KOREKTUP-RESULT\t";
/** Runs in the coolify container (WORKDIR /var/www/html), arguments come in as environment variables. */
const PHP_BOOT = [
  "<?php",
  "require 'vendor/autoload.php';",
  "$app = require 'bootstrap/app.php';",
  "$app->make(Illuminate\\Contracts\\Console\\Kernel::class)->bootstrap();",
  `$out = function (array $a) { echo '${MARK}' . json_encode($a) . "\\n"; };`,
  "$newId = fn () => function_exists('new_public_id') ? (string) new_public_id() : (string) new Visus\\Cuid2\\Cuid2();",
  // built like Coolify's own DeploymentSuccess notification: base_url() plus the route path
  "$link = function ($m, string $seg) { try { return rtrim(base_url(), '/') . '/project/' . $m->environment->project->uuid . '/environment/' . $m->environment->uuid . '/' . $seg . '/' . $m->uuid; } catch (Throwable $e) { return null; } };",
].join("\n");
const PHP_CATCH = "} catch (Throwable $e) { $out(['status' => 'error', 'message' => get_class($e) . ': ' . $e->getMessage()]); }\n";

export const PHP_ROLLBACK = `${PHP_BOOT}
try {
  $a = App\\Models\\Application::where('uuid', getenv('KT_UUID'))->first();
  if (!$a) { $out(['status' => 'missing']); exit(0); }
  $commit = getenv('KT_COMMIT');
  if (class_exists(App\\Actions\\Application\\GetRollbackImages::class) && !App\\Actions\\Application\\GetRollbackImages::allows($a, $commit)) { $out(['status' => 'refused']); exit(0); }
  $id = $newId();
  $r = queue_application_deployment(application: $a, deployment_uuid: $id, commit: $commit, rollback: true, force_rebuild: false);
  $out(['status' => $r['status'] ?? 'unknown', 'deployment' => $r['deployment_uuid'] ?? $id, 'message' => $r['message'] ?? '', 'url' => $link($a, 'application')]);
${PHP_CATCH}`;

/** Like saving the compose in Coolify's UI (StackForm::submit), with only the `image:` lines of the given parts swapped. */
export const PHP_PIN_SERVICE = `${PHP_BOOT}
try {
  $s = App\\Models\\Service::where('uuid', getenv('KT_UUID'))->first();
  if (!$s) { $out(['status' => 'missing']); exit(0); }
  $raw = (string) $s->docker_compose_raw;
  $y = Symfony\\Component\\Yaml\\Yaml::parse($raw);
  $old = [];
  foreach (json_decode(getenv('KT_PINS'), true) as $part => $pin) {
    $cur = $y['services'][$part]['image'] ?? null;
    if (!is_string($cur) || $cur === '') { $out(['status' => 'nopart', 'message' => (string) $part]); exit(0); }
    $re = '/^(\\s*image:\\s*)([\\'"]?)' . preg_quote($cur, '/') . '\\2([ \\t]*(?:#[^\\r\\n]*)?\\r?)$/m';
    $n = preg_match_all($re, $raw);
    if ($n !== 1) { $out(['status' => 'ambiguous', 'message' => "$part: $n"]); exit(0); }
    $raw = preg_replace_callback($re, fn ($m) => $m[1] . $m[2] . $pin . $m[2] . $m[3], $raw, 1);
    $old[$part] = $cur;
  }
  if (function_exists('validateDockerComposeForInjection')) validateDockerComposeForInjection($raw);
  Illuminate\\Support\\Facades\\DB::transaction(function () use ($s, $raw) {
    $s->docker_compose_raw = $raw;
    $s->save();
    $s->parse();
    if (method_exists($s, 'ensureDockerComposeAccepted')) $s->ensureDockerComposeAccepted();
  });
  $s->refresh();
  $s->saveComposeConfigs();
  App\\Actions\\Service\\StartService::run($s);
  $out(['status' => 'queued', 'old' => $old, 'url' => $link($s, 'service')]);
${PHP_CATCH}`;

/** The Image field of a standalone database goes into its compose as is, and every start pulls it. */
export const PHP_PIN_DATABASE = `${PHP_BOOT}
try {
  $d = null;
  foreach (['StandalonePostgresql', 'StandaloneMysql', 'StandaloneMariadb', 'StandaloneMongodb', 'StandaloneRedis', 'StandaloneKeydb', 'StandaloneDragonfly', 'StandaloneClickhouse'] as $c) {
    $c = 'App\\\\Models\\\\' . $c;
    if (class_exists($c) && ($d = $c::where('uuid', getenv('KT_UUID'))->first())) break;
  }
  if (!$d) { $out(['status' => 'missing']); exit(0); }
  $old = (string) $d->image;
  $d->image = getenv('KT_PIN');
  $d->save();
  $r = App\\Actions\\Database\\StartDatabase::run($d);
  if (is_string($r)) { $out(['status' => 'error', 'message' => $r, 'old' => ['' => $old], 'url' => $link($d, 'database')]); exit(0); }
  $out(['status' => 'queued', 'old' => ['' => $old], 'url' => $link($d, 'database')]);
${PHP_CATCH}`;

/** Coolify's own digest form for "Docker Image" apps: tag "sha256-<hex>" deploys "<name>@sha256:<hex>". */
export const PHP_PIN_DOCKERIMAGE = `${PHP_BOOT}
try {
  $a = App\\Models\\Application::where('uuid', getenv('KT_UUID'))->first();
  if (!$a) { $out(['status' => 'missing']); exit(0); }
  if ($a->build_pack !== 'dockerimage') { $out(['status' => 'notdockerimage', 'message' => (string) $a->build_pack]); exit(0); }
  $old = (string) ($a->docker_registry_image_tag ?: 'latest');
  $a->docker_registry_image_tag = getenv('KT_TAG');
  $a->save();
  $id = $newId();
  $r = queue_application_deployment(application: $a, deployment_uuid: $id, force_rebuild: false);
  $out(['status' => $r['status'] ?? 'unknown', 'deployment' => $r['deployment_uuid'] ?? $id, 'message' => $r['message'] ?? '', 'old' => ['' => $old], 'url' => $link($a, 'application')]);
${PHP_CATCH}`;

/** `url`: the resource's page in Coolify. */
export interface PhpResult { status: string; deployment?: string; message?: string; old?: Record<string, string>; url?: string }

const URL_RE = /^https?:\/\/[A-Za-z0-9.\-[\]:]+(\/[A-Za-z0-9_\-/]*)?$/;

export function parsePhpResult(out: string): PhpResult | null {
  const line = out.split("\n").reverse().find((l) => l.startsWith(MARK));
  if (!line) return null;
  try {
    const o = JSON.parse(line.slice(MARK.length)) as Record<string, unknown>;
    if (typeof o.status !== "string") return null;
    const old = o.old && typeof o.old === "object" && !Array.isArray(o.old)
      ? Object.fromEntries(Object.entries(o.old as Record<string, unknown>).flatMap(([k, v]) => (typeof v === "string" ? [[clean(k), clean(v).slice(0, 200)]] : [])))
      : undefined;
    return {
      status: o.status,
      deployment: typeof o.deployment === "string" && UUID.test(o.deployment) ? o.deployment : undefined,
      message: typeof o.message === "string" ? clean(o.message).slice(0, 500) : undefined,
      old,
      url: typeof o.url === "string" && o.url.length < 400 && URL_RE.test(o.url) ? o.url : undefined,
    };
  } catch { return null; }
}

/** Thrown with what went wrong; `step` names the Coolify call for the error report. */
export class DropInError extends Error {
  constructor(readonly step: string, message: string) { super(message); }
}

async function php(script: string, env: Record<string, string>): Promise<PhpResult> {
  const args = ["exec", "-i", "-w", "/var/www/html", ...Object.entries(env).flatMap(([k, v]) => ["-e", `${k}=${v}`]), "coolify", "php"];
  const r = await act("docker", args, { input: script, timeout: 120000 });
  if (DEV) return { status: "queued", deployment: "dev", old: { "": "<old>" }, url: "https://coolify.example.com/project/p/environment/e/application/dev" };
  const res = parsePhpResult(r.out);
  if (!res) throw new DropInError("php", (r.err.trim() || r.out.trim() || t("common.exitCode", { code: r.code })).slice(-500));
  return res;
}

export async function coolifyVersion(): Promise<string> {
  const r = await run("docker", ["inspect", "--format", "{{.Config.Image}}", "coolify"], { timeout: 15000 });
  const tag = r.code === 0 ? r.out.trim().split(":").pop() ?? "" : "";
  return /^[0-9A-Za-z._-]{1,40}$/.test(tag) ? tag : "?";
}

export async function queueRollback(x: AppTarget): Promise<{ deployment: string; url?: string }> {
  const r = await php(PHP_ROLLBACK, { KT_UUID: x.uuid, KT_COMMIT: x.commit });
  if (r.status === "queued" && r.deployment) return { deployment: r.deployment, url: r.url && `${r.url}/deployment/${r.deployment}` };
  throw new DropInError("queue_application_deployment", r.message || r.status);
}

export interface Deployment { status: "finished" | "failed" | "cancelled" | "timeout"; built: boolean }

export function parseDeployment(out: string): { status: string; built: boolean } | null {
  const [status, built] = out.trim().split("\t");
  return status ? { status, built: built === "t" } : null;
}

/** Waits for Coolify's deployment job; `built` = Coolify did not find the image and built it anyway. */
export async function waitDeployment(id: string, timeoutMs = 30 * 60000): Promise<Deployment> {
  if (DEV) { await sleep(600); return { status: "finished", built: false }; }
  if (!UUID.test(id)) throw new DropInError("deployment", id);
  const sql = "SELECT status, (logs NOT LIKE '%Build step skipped%' AND (logs LIKE '%Building new image%' OR logs LIKE '%Rebuilding image%'))"
    + ` FROM application_deployment_queues WHERE deployment_uuid = '${id}'`;
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const r = await run("docker", ["exec", "coolify-db", "psql", "-U", "coolify", "-d", "coolify", "-AtXq", "-F", "\t", "-c", sql], { timeout: 20000 });
    const d = r.code === 0 ? parseDeployment(r.out) : null;
    if (d?.status === "finished") return { status: "finished", built: d.built };
    if (d?.status === "failed" || d?.status === "skipped") return { status: "failed", built: d.built };
    if (d?.status.startsWith("cancelled")) return { status: "cancelled", built: d.built };
    await sleep(5000);
  }
  return { status: "timeout", built: false };
}

/** What Coolify had before (per compose part, "" for a single image), to tell the user how to undo it. */
export interface Pinned { old: Record<string, string>; deployment?: string; url?: string }

export const PIN_STEP = { service: "Service::parse/StartService", database: "StartDatabase", dockerimage: "queue_application_deployment" } as const;

export async function pinInCoolify(kind: PinTarget["kind"], uuid: string, pins: { part?: string; pin: string }[]): Promise<Pinned> {
  let r: PhpResult;
  if (kind === "service") {
    r = await php(PHP_PIN_SERVICE, { KT_UUID: uuid, KT_PINS: JSON.stringify(Object.fromEntries(pins.map((p) => [p.part, p.pin]))) });
  } else if (kind === "database") {
    r = await php(PHP_PIN_DATABASE, { KT_UUID: uuid, KT_PIN: pins[0]!.pin });
  } else {
    const hex = /@sha256:([0-9a-f]{64})$/.exec(pins[0]!.pin)?.[1];
    if (!hex) throw new DropInError(PIN_STEP[kind], pins[0]!.pin);
    r = await php(PHP_PIN_DOCKERIMAGE, { KT_UUID: uuid, KT_TAG: `sha256-${hex}` });
  }
  if (r.status !== "queued") throw new DropInError(PIN_STEP[kind], r.message ? `${r.status}: ${r.message}` : r.status);
  if (kind === "dockerimage" && !r.deployment) throw new DropInError(PIN_STEP[kind], "no deployment id");
  return { old: r.old ?? {}, deployment: r.deployment, url: r.url };
}

/** Coolify starts in a background job: done when a container of the resource runs each pinned image. */
export async function waitPinned(kind: PinTarget["kind"], uuid: string, pins: string[], timeoutMs = 10 * 60000): Promise<boolean> {
  if (DEV) { await sleep(600); return true; }
  const label = kind === "service" ? "coolify.serviceUuid" : kind === "database" ? "coolify.databaseUuid" : "coolify.applicationUuid";
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const r = await run("docker", ["ps", "--filter", `label=${label}=${uuid}`, "--format", "{{.ID}}"], { timeout: 15000 });
    const cs = r.out.split(/\s+/).filter((x) => /^[0-9a-f]+$/.test(x));
    if (cs.length) {
      const i = await run("docker", ["inspect", "--format", "{{.Config.Image}}", ...cs], { timeout: 15000 });
      // by digest: Coolify may write the repo differently (nginx vs docker.io/library/nginx)
      const running = new Set(i.out.split(/\s+/).map((x) => x.split("@")[1]).filter(Boolean));
      if (pins.every((p) => running.has(p.split("@")[1]!))) return true;
    }
    await sleep(5000);
  }
  return false;
}

export const composeOverride = (service: string, ref: string) => `services:\n  ${service}:\n    image: "${ref}"\n`;

/**
 * Emergency way past Coolify: Coolify's own compose file for the app (current env and labels), with
 * only the image swapped. Coolify does not know; its next deploy replaces it.
 */
export async function localDropIn(x: AppTarget): Promise<void> {
  const dir = `${P.coolify}/applications/${x.uuid}`;
  const base = ["compose", "--project-name", x.uuid, "--project-directory", dir, "-f", `${dir}/docker-compose.yaml`];
  const svc = await run("docker", [...base, "config", "--services"], { timeout: 30000 });
  const names = svc.out.split("\n").map((s) => s.trim()).filter(Boolean);
  if (!DEV && (svc.code !== 0 || names.length !== 1 || !UUID.test(names[0]!))) {
    throw new DropInError("docker compose config", svc.err.trim().slice(-300) || t("restore.dropin.localServices", { n: names.length }));
  }
  const tmp = await makeTmpDir();
  const override = `${tmp}/override.yaml`;
  try {
    if (!DEV) writeFileSync(override, composeOverride(names[0]!, x.ref), { mode: 0o600, flag: "wx" });
    const up = await act("docker", [...base, "-f", override, "up", "-d", "--no-build", "--pull", "never", "--remove-orphans"], { timeout: 600000 });
    if (up.code !== 0) throw new DropInError("docker compose up", up.err.trim().slice(-500));
  } finally {
    if (!DEV) rmSync(tmp, { recursive: true, force: true });
  }
}

/** No paths, hostnames or secrets: only versions, the failed step and Coolify's message. */
export function issueUrl(o: { step: string; message: string; coolify: string; what: string }): string {
  const title = `Drop-in restore failed: ${o.step} (Coolify ${o.coolify})`;
  const body = [
    `korektup: ${VERSION}`, `Coolify: ${o.coolify}`, `Step: ${o.step}`, `Kind: ${o.what}`, "", "Error:", "```", o.message.slice(0, 1500), "```", "",
  ].join("\n");
  return `https://github.com/${REPO}/issues/new?title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`;
}

/** The prefilled issue link; it is shown and goes into the restore report mail. */
export async function reportFailure(e: unknown, what: string): Promise<string> {
  const step = e instanceof DropInError ? e.step : "korektup";
  const message = clean(e instanceof Error ? e.message : String(e));
  return issueUrl({ step, message, coolify: await coolifyVersion().catch(() => "?"), what });
}
