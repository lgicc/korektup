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

const children = new Set<ChildProcess>();
onExit(() => { for (const ch of children) { try { ch.kill("SIGTERM"); } catch { /* already gone */ } } });

export interface Res { code: number; out: string; err: string }
export interface RunOpts {
  input?: string; timeout?: number; onLine?: (l: string) => void; env?: Record<string, string>; signal?: AbortSignal;
  detached?: boolean;
  /** false: stdout only goes to onLine, so a huge output is not held in memory. */
  keepOut?: boolean;
}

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
    const rest = { out: "", err: "" };
    const lines = (text: string) => { if (o.onLine) for (const l of text.split(/\r?\n|\r/)) if (l.trim()) o.onLine(l); };
    const feed = (b: Buffer, key: "out" | "err") => {
      const s = b.toString();
      if (key === "err") se += s;
      else if (o.keepOut !== false) so += s;
      // a chunk can end in the middle of a line: that part waits for the next chunk
      const text = rest[key] + s;
      const cut = Math.max(text.lastIndexOf("\n"), text.lastIndexOf("\r"));
      rest[key] = text.slice(cut + 1);
      lines(text.slice(0, cut + 1));
    };
    const flush = () => { lines(rest.out); lines(rest.err); rest.out = rest.err = ""; };
    child.stdout?.on("data", (b: Buffer) => feed(b, "out"));
    child.stderr?.on("data", (b: Buffer) => feed(b, "err"));
    child.on("error", (e) => { flush(); finish({ code: 127, out: so, err: se + e.message }); });
    child.on("close", (code, sig) => { flush(); finish({ code: code ?? (sig ? 124 : 1), out: so, err: se }); });
    child.stdin?.on("error", () => {});
    child.stdin?.end(o.input ?? "");
  });
}

export async function act(cmd: string, args: string[], o: RunOpts = {}): Promise<Res> {
  if (DEV) {
    const envs = o.env ? Object.entries(o.env).map(([k, v]) => `${k}=${shq(v)} `).join("") : "";
    log.dev(`$ ${envs}${[cmd, ...args].map(shq).join(" ")}`);
    await sleep(220);
    return { code: 0, out: "", err: "" };
  }
  return run(cmd, args, o);
}

export function must(r: Res, what: string): Res {
  if (r.code !== 0) {
    const detail = r.err.trim() ? ": " + lastLines(r.err, 3) : "";
    throw new StepError(t("system.commandFailed", { what, code: r.code }) + detail);
  }
  return r;
}
