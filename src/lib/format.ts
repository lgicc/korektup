/** Formatting of sizes, durations, times and dates. */
import { t } from "../i18n/index.ts";

export const pad2 = (n: number) => String(n).padStart(2, "0");
export const octal = (m: number) => m.toString(8).padStart(4, "0");
export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** File-name safe timestamp, e.g. 2026-11-27T03-00-00. */
export const stamp = () => new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
/** Local time for logs: 2026-11-27 03:00:00. */
export const nowStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
};

export function fmtBytes(n: number): string {
  const u = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n >= 10 || i === 0 ? n.toFixed(0) : n.toFixed(1)} ${u[i]}`;
}

export function fmtDuration(sec: number): string {
  if (sec < 60) return `${sec} s`;
  if (sec < 3600) return `${Math.floor(sec / 60)} min ${pad2(sec % 60)} s`;
  return `${Math.floor(sec / 3600)} h ${pad2(Math.floor((sec % 3600) / 60))} min`;
}

/** "03:00" → "03:00" (en) / "03:00 Uhr" (de). */
export const clock = (time: string) => t("format.clock", { time });

/** Shifts an HH:MM time by delta minutes (wraps around midnight). */
export function shiftTime(time: string, delta: number): string {
  const [h, m] = time.split(":").map(Number) as [number, number];
  const x = (((h * 60 + m + delta) % 1440) + 1440) % 1440;
  return `${pad2(Math.floor(x / 60))}:${pad2(x % 60)}`;
}

/** Human-friendly relative time for an epoch (seconds): "just now", "today 03:00", … */
export function relTime(epoch: number, now = new Date()): string {
  const d = new Date(epoch * 1000);
  const diff = (now.getTime() - d.getTime()) / 1000;
  const time = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  if (diff >= 0 && diff < 90) return t("format.justNow");
  if (diff >= 0 && diff < 3600) return t("format.minutesAgo", { n: Math.round(diff / 60) });
  const day = (x: Date) => Math.floor((x.getTime() - x.getTimezoneOffset() * 60000) / 86400000);
  const dd = day(now) - day(d);
  if (dd === 0) return t("format.today", { time });
  if (dd === 1) return t("format.yesterday", { time });
  return t("format.date", { day: pad2(d.getDate()), month: pad2(d.getMonth() + 1), time });
}

/** When an HH:MM daily job runs next: "today 18:30" / "tomorrow 03:00". */
export function nextRun(time: string, now = new Date()): string {
  const [h, m] = time.split(":").map(Number) as [number, number];
  const at = new Date(now);
  at.setHours(h, m, 0, 0);
  return t(at > now ? "format.today" : "format.tomorrow", { time });
}

export const timeZone = () => {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || t("format.serverTime"); } catch { return t("format.serverTime"); }
};
