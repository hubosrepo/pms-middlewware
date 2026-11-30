import "server-only";
import { sql } from "./db";
import { pipe, r as redis, redisStorage } from "./redis";

/**
 * The paging memory the proxies keep, in Postgres or in Redis:
 *  - Hostaway's offset walk: how far into the account's pages an allowed offset
 *    is (an hour);
 *  - PynBooking's own cursors (the upstream cursor + rows already passed), and
 *    the bookings handed to each key (their folio may be asked for).
 */
const WALK_TTL = 3600;
const PYN_CURSOR_TTL = 7 * 86_400;
const PYN_SEEN_TTL = 180 * 86_400;

const walkKey = (keyId: string, hash: string) => `mw:walk:${keyId}:${hash}`;

/** The remembered position nearest at or before `target`, else the start. */
export async function walkFrom(keyId: string, hash: string, target: number): Promise<{ allowed: number; upstream: number }> {
  try {
    if (redisStorage()) {
      const flat = await redis<string[]>("HGETALL", walkKey(keyId, hash));
      let best = { allowed: 0, upstream: 0 };
      for (let i = 0; i + 1 < flat.length; i += 2) {
        const a = Number(flat[i]);
        if (a <= target && a >= best.allowed) best = { allowed: a, upstream: Number(flat[i + 1]) };
      }
      return best;
    }
    const known = (await sql()`
      select allowed_offset, upstream_offset from walk_cursor
      where key_id = ${keyId} and query_hash = ${hash} and allowed_offset <= ${target}
        and created_at > now() - interval '1 hour'
      order by allowed_offset desc limit 1
    `) as unknown as Array<{ allowed_offset: number; upstream_offset: number }>;
    return { allowed: known[0]?.allowed_offset ?? 0, upstream: known[0]?.upstream_offset ?? 0 };
  } catch {
    return { allowed: 0, upstream: 0 };
  }
}

export async function rememberWalk(keyId: string, hash: string, allowed: number, upstream: number): Promise<void> {
  try {
    if (redisStorage()) {
      await pipe([
        ["HSET", walkKey(keyId, hash), allowed, upstream],
        ["EXPIRE", walkKey(keyId, hash), WALK_TTL],
      ]);
      return;
    }
    await sql()`
      insert into walk_cursor (key_id, query_hash, allowed_offset, upstream_offset)
      values (${keyId}, ${hash}, ${allowed}, ${upstream})
      on conflict (key_id, query_hash, allowed_offset) do update set upstream_offset = excluded.upstream_offset, created_at = now()
    `;
  } catch {
    /* paging memory is an optimisation */
  }
}

export type PynCursor = { upstreamCursor: string; skip: number; hash: string };

export async function savePynCursor(keyId: string, c: PynCursor): Promise<number> {
  if (redisStorage()) {
    const id = await redis<number>("INCR", "mw:pyncur:seq");
    await redis("SET", `mw:pyncur:${id}`, JSON.stringify({ keyId, ...c }), "EX", PYN_CURSOR_TTL);
    return Number(id);
  }
  const rows = await sql()`
    insert into pyn_cursor (key_id, query_hash, upstream_cursor, skip)
    values (${keyId}, ${c.hash}, ${c.upstreamCursor}, ${c.skip}) returning id
  `;
  return Number(rows[0].id);
}

export async function readPynCursor(keyId: string, id: number): Promise<PynCursor | null> {
  if (redisStorage()) {
    const v = await redis<string | null>("GET", `mw:pyncur:${id}`);
    const c = v ? (JSON.parse(v) as PynCursor & { keyId: string }) : null;
    return c && c.keyId === keyId ? { upstreamCursor: c.upstreamCursor, skip: c.skip, hash: c.hash } : null;
  }
  const rows = await sql()`select upstream_cursor, skip, query_hash from pyn_cursor where id = ${id} and key_id = ${keyId}`;
  const r = rows[0];
  return r ? { upstreamCursor: String(r.upstream_cursor ?? ""), skip: Number(r.skip) || 0, hash: String(r.query_hash) } : null;
}

export async function markPynSeen(keyId: string, reservationIds: string[]): Promise<void> {
  const ids = reservationIds.filter(Boolean);
  if (!ids.length) return;
  try {
    if (redisStorage()) {
      await pipe([["SADD", `mw:pynseen:${keyId}`, ...ids], ["EXPIRE", `mw:pynseen:${keyId}`, PYN_SEEN_TTL]]);
      return;
    }
    const rows = ids.map((reservation_id) => ({ key_id: keyId, reservation_id }));
    await sql()`insert into pyn_seen ${sql()(rows, "key_id", "reservation_id")} on conflict do nothing`;
  } catch {
    /* ignore */
  }
}

export async function wasPynSeen(keyId: string, reservationId: string): Promise<boolean> {
  if (redisStorage()) return Number(await redis("SISMEMBER", `mw:pynseen:${keyId}`, reservationId)) === 1;
  const rows = await sql()`select 1 from pyn_seen where key_id = ${keyId} and reservation_id = ${reservationId}`;
  return rows.length > 0;
}
