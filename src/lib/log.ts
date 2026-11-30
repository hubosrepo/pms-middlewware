import "server-only";
import { sql, ensureMigrated } from "./db";

export interface LogEntry {
  keyId: string;
  method: string;
  path: string;
  status: number;
  ms: number;
  rowsIn?: number | null;
  rowsOut?: number | null;
  upstreamCalls?: number;
  error?: string;
}

/** Best-effort: a failed log write never fails the request. */
export async function logRequest(e: LogEntry): Promise<void> {
  try {
    await ensureMigrated();
    await sql()`insert into request_log (key_id, method, path, status, ms, rows_in, rows_out, upstream_calls, error)
      values (${e.keyId}, ${e.method}, ${e.path.slice(0, 500)}, ${e.status}, ${e.ms}, ${e.rowsIn ?? null}, ${e.rowsOut ?? null},
              ${e.upstreamCalls ?? 0}, ${(e.error ?? "").slice(0, 500)})`;
    if (Math.random() < 0.02) {
      await sql()`delete from request_log where at < now() - interval '30 days'`;
      await sql()`delete from walk_cursor where created_at < now() - interval '1 hour'`;
    }
  } catch {
    /* ignore */
  }
}

export interface LogRow {
  id: string;
  at: string;
  method: string;
  path: string;
  status: number;
  ms: number;
  rowsIn: number | null;
  rowsOut: number | null;
  upstreamCalls: number;
  error: string;
}

export async function listLog(keyId: string, limit = 50): Promise<LogRow[]> {
  await ensureMigrated();
  const rows = await sql()`select * from request_log where key_id = ${keyId} order by at desc limit ${limit}`;
  return rows.map((r) => ({
    id: String(r.id),
    at: new Date(r.at).toISOString(),
    method: r.method,
    path: r.path,
    status: r.status,
    ms: r.ms,
    rowsIn: r.rows_in,
    rowsOut: r.rows_out,
    upstreamCalls: r.upstream_calls,
    error: r.error,
  }));
}
