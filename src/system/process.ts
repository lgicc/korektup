/**
 * Running external programs. `run()` is for reading only; anything that changes the system goes
 * through `act()`, which only prints the command in DEV mode.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { DEV } from "../constants.ts";
import { sleep } from "../lib/format.ts";
import { shq } from "../lib/shell.ts";
import { lastLines } from "../lib/text.ts";
import { log, StepError } from "../ui/page.ts";
import { t } from "../i18n/index.ts";
import { onExit } from "../ui/screen.ts";

/** Running child processes – terminated when korektup exits or the user aborts with ctrl+c. */
const children = new Set<ChildProcess>();
onExit(() => { for (const ch of children) { try { ch.kill("SIGTERM"); } catch { /* already gone */ } } });

export interface Res { code: number; out: string; err: string }
export interface RunOpts {
  input?: string; timeout?: number; onLine?: (l: string) => void; env?: Record<string, string>; signal?: AbortSignal;
  /** Own session without a controlling terminal (setsid) – e.g. so ssh cannot prompt on /dev/tty. */
  detached?: boolean;
}

/** Runs a command without a shell. */
export function run(cmd: string, args: string[], o: RunOpts = {}): Promise<Res> {
  return new Promise((resolve) => {
    let so = "";
    let se = "";
    let settled = false;
    let child: ChildProcess;
    const finish = (r: Res) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      children.delete(child);
      resolve(r);
    };
    try {
      child = spawn(cmd, args, { env: { ...process.env, ...o.env }, stdio: ["pipe", "pipe", "pipe"], detached: o.detached });
    } catch (e) {
      return resolve({ code: 127, out: "", err: String((e as Error).message) });
    }
    children.add(child);
    o.signal?.addEventListener("abort", () => { try { child.kill("SIGKILL"); } catch { /* already gone */ } }, { once: true });
    const timer = o.timeout ? setTimeout(() => { se += `\n${t("system.timeout", { s: Math.round(o.timeout! / 1000) })}`; child.kill("SIGKILL"); }, o.timeout) : null;
    const feed = (b: Buffer, isOut: boolean) => {
      const s = b.toString();
      if (isOut) so += s; else se += s;
      if (o.onLine) for (const l of s.split(/\r?\n|\r/)) if (l.trim()) o.onLine(l);
    };
    child.stdout?.on("data", (b: Buffer) => feed(b, true));
    child.stderr?.on("data", (b: Buffer) => feed(b, false));
    child.on("error", (e) => finish({ code: 127, out: so, err: se + e.message }));
    child.on("close", (code, sig) => finish({ code: code ?? (sig ? 124 : 1), out: so, err: se }));
    child.stdin?.on("error", () => {});
    child.stdin?.end(o.input ?? "");
  });
}

/** A command that changes something – only shown in DEV mode. */
export async function act(cmd: string, args: string[], o: RunOpts = {}): Promise<Res> {
  if (DEV) {
    const envs = o.env ? Object.entries(o.env).map(([k, v]) => `${k}=${shq(v)} `).join("") : "";
    log.dev(`$ ${envs}${[cmd, ...args].map(shq).join(" ")}`);
    await sleep(220);
    return { code: 0, out: "", err: "" };
  }
  return run(cmd, args, o);
}

/** Throws a StepError if the command failed. */
export function must(r: Res, what: string): Res {
  if (r.code !== 0) {
    const detail = r.err.trim() ? ": " + lastLines(r.err, 3) : "";
    throw new StepError(t("system.commandFailed", { what, code: r.code }) + detail);
  }
  return r;
}
