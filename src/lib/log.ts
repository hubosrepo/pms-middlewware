import "server-only";
import { sql, ensureMigrated } from "./db";
import { pipe, r as redis, redisStorage } from "./redis";

/** Redis: a key's latest requests, newest first, kept to LOG_KEEP and 30 days. */
const LOG_KEEP = 500;
const logKey = (keyId: string) => `mw:log:${keyId}`;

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
    if (redisStorage()) {
      const row = {
        id: `${Date.now()}${Math.floor(Math.random() * 1000)}`,
        at: new Date().toISOString(),
        method: e.method,
        path: e.path.slice(0, 500),
        status: e.status,
        ms: e.ms,
        rowsIn: e.rowsIn ?? null,
        rowsOut: e.rowsOut ?? null,
        upstreamCalls: e.upstreamCalls ?? 0,
        error: (e.error ?? "").slice(0, 500),
      };
      await pipe([
        ["LPUSH", logKey(e.keyId), JSON.stringify(row)],
        ["LTRIM", logKey(e.keyId), 0, LOG_KEEP - 1],
        ["EXPIRE", logKey(e.keyId), 30 * 86_400],
      ]);
      return;
    }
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
  if (redisStorage()) {
    const rows = await redis<string[]>("LRANGE", logKey(keyId), 0, limit - 1);
    return rows.map((x) => JSON.parse(x) as LogRow);
  }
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
