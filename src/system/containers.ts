/**
 * Stopping and starting containers around a restore (backup.sh does the same around a backup).
 *
 * Every container korektup stops is written to /opt/korektup/stopped first and removed from it
 * once it runs again. If korektup is interrupted in between (crash, kill, reboot), the list
 * survives: the menu offers to start them, and the next backup.sh run starts them on its own.
 */
import { existsSync, writeFileSync } from "node:fs";
import { DEV, P } from "../constants.ts";
import { RE_CONTAINER } from "../config/schema.ts";
import { readSafe, which } from "../lib/fsutil.ts";
import { lastLines } from "../lib/text.ts";
import { act } from "./process.ts";

export const stoppedContainers = (): string[] =>
  [...new Set(readSafe(P.stopped).split("\n").map((l) => l.trim()).filter((l) => RE_CONTAINER.test(l)))];

function writeStopped(names: string[]) {
  if (DEV) return;
  try {
    if (names.length) writeFileSync(P.stopped, names.join("\n") + "\n", { mode: 0o600 });
    else if (existsSync(P.stopped)) writeFileSync(P.stopped, "", { mode: 0o600 });
  } catch { /* the list is a safety net, not required */ }
}

export async function stopContainers(names: string[]): Promise<string[]> {
  if (!names.length) return [];
  if (!which("docker") && !DEV) throw new Error("docker not found");
  writeStopped([...stoppedContainers(), ...names]);
  const r = await act("docker", ["stop", "-t", "120", ...names], { timeout: 600000 });
  if (r.code !== 0) throw new Error(lastLines(r.err, 2) || `docker stop: exit code ${r.code}`);
  return names;
}

export async function startContainers(names: string[]): Promise<string[]> {
  const failed: string[] = [];
  for (const n of names) {
    const r = await act("docker", ["start", n], { timeout: 120000 });
    if (r.code !== 0 && !/no such container/i.test(r.err)) failed.push(n);
  }
  const done = new Set(names.filter((n) => !failed.includes(n)));
  writeStopped(stoppedContainers().filter((n) => !done.has(n)));
  return failed;
}
