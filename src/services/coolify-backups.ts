/**
 * Coolify's scheduled database backups, read from its own database (container coolify-db). Not a
 * public API: the query must match what backup.sh's newest_dump() reads (generators/backup-script.ts).
 */
import path from "node:path";
import { DEV, P } from "../constants.ts";
import { isSafePath } from "../config/schema.ts";
import { readSafe } from "../lib/fsutil.ts";
import { clean } from "../lib/text.ts";
import { run } from "../system/process.ts";

export interface DbBackup {
  enabled: boolean;
  /** Cron expression or one of Coolify's words (hourly, daily, …). */
  frequency: string;
  /** "Postgresql", "Mysql", … from the model class; "" if unknown. */
  type: string;
  /** Folder of the dumps, from the newest execution that has a file. */
  folder?: string;
  last?: { status: "success" | "failed" | "running"; time: number };
}

const query = (time: string) => [
  "SELECT b.enabled, b.frequency, b.database_type, COALESCE(e.status, ''),",
  `COALESCE(EXTRACT(EPOCH FROM ${time})::bigint, 0),`,
  "COALESCE((SELECT f.filename FROM scheduled_database_backup_executions f WHERE f.scheduled_database_backup_id = b.id AND f.filename IS NOT NULL ORDER BY f.created_at DESC LIMIT 1), '')",
  "FROM scheduled_database_backups b",
  "LEFT JOIN LATERAL (SELECT * FROM scheduled_database_backup_executions x WHERE x.scheduled_database_backup_id = b.id ORDER BY x.created_at DESC LIMIT 1) e ON true",
  "ORDER BY b.id",
].join(" ");

export function parseBackups(out: string): DbBackup[] {
  const list: DbBackup[] = [];
  for (const line of out.split("\n")) {
    const [enabled, frequency, type, status, time, file] = line.split("\t");
    if (enabled === undefined || frequency === undefined) continue;
    const b: DbBackup = {
      enabled: enabled === "t",
      frequency: clean(frequency).slice(0, 60),
      type: clean((type ?? "").split("\\").pop() ?? "").replace(/^Standalone/, "").replace(/^ServiceDatabase$/, "Service").slice(0, 30),
    };
    const dir = file ? path.posix.dirname(file) : "";
    if (isSafePath(dir) && dir.startsWith(P.dumpsDir + "/")) b.folder = dir;
    const t = Number(time);
    if ((status === "success" || status === "failed" || status === "running") && Number.isFinite(t) && t > 0) b.last = { status, time: t };
    list.push(b);
  }
  return list;
}

function mock(): DbBackup[] {
  const now = Math.floor(Date.now() / 1000);
  return [
    { enabled: true, frequency: "hourly", type: "Postgresql", folder: `${P.dumpsDir}/databases/my-team-0/shop-db-a1b2c3d4`, last: { status: "success", time: now - 1200 } },
    { enabled: true, frequency: "0 3 * * *", type: "Service", folder: `${P.dumpsDir}/databases/my-team-0/plausible-postgresql-zz9q1w2e`, last: { status: "failed", time: now - 50000 } },
    { enabled: false, frequency: "daily", type: "Postgresql", folder: `${P.dumpsDir}/coolify/coolify-db-203-0-113-10` },
  ];
}

/** null: Coolify's database could not be read. */
export async function readCoolifyBackups(): Promise<DbBackup[] | null> {
  if (DEV) return mock();
  for (const time of ["COALESCE(e.finished_at, e.updated_at)", "e.updated_at"]) {
    const r = await run("docker", ["exec", "coolify-db", "psql", "-U", "coolify", "-d", "coolify", "-AtXq", "-F", "\t", "-c", query(time)], { timeout: 20000 });
    if (r.code === 0) return parseBackups(r.out);
  }
  return null;
}

/** Finish time of the newest dump that is in a snapshot (written by backup.sh). */
export const dumpsSeen = () => Number(readSafe(P.dumpsSeen).trim()) || 0;
