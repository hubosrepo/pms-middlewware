import "server-only";
import { sql, ensureMigrated } from "./db";
import { hmac, randomId, randomToken, safeEqual, sha256 } from "./crypto";
import type { Pms } from "./pms";
import { getJson, mgetJson, pipe, r as redis, setJson, redisStorage } from "./redis";

/**
 * The keys handed to HubOS: a client id + secret pair, each limited to the
 * properties ticked for it. The secret is shown ONCE and stored as a hash.
 * The access token a key gets is SIGNED (key id, its token version, expiry),
 * so it needs no table, and a revoked key - or a new secret, which bumps the
 * version - stops every token it issued at once.
 */
export interface ApiKey {
  id: string;
  upstreamId: string;
  label: string;
  clientId: string;
  allowed: string[];
  tokenVersion: number;
  revokedAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
}

type Row = {
  id: string;
  upstream_id: string;
  label: string;
  client_id: string;
  secret_hash: string;
  allowed: string[];
  token_version: number;
  revoked_at: Date | string | null;
  last_used_at: Date | string | null;
  created_at: Date | string;
};

/** Redis keys: a key's row, every key, an account's keys, the client-id index, last use. */
const RK = {
  key: (id: string) => `mw:key:${id}`,
  all: "mw:keys",
  ofUp: (upstreamId: string) => `mw:keys:up:${upstreamId}`,
  client: (clientId: string) => `mw:keyclient:${clientId}`,
  used: (id: string) => `mw:used:${id}`,
};

async function redisKeys(ids: string[]): Promise<Row[]> {
  if (!ids.length) return [];
  const [rows, used] = await Promise.all([mgetJson<Row>(ids.map(RK.key)), redis<Array<string | null>>("MGET", ...ids.map(RK.used))]);
  return rows.flatMap((row, i) => (row ? [{ ...row, last_used_at: used[i] ?? null }] : []));
}

const redisKey = async (id: string) => (await redisKeys([id]))[0] ?? null;

/** Write a key's row back (Redis), the last use kept apart so a request never overwrites an admin's change. */
async function putKey(row: Row): Promise<void> {
  const { last_used_at: _ignored, ...rest } = row;
  await setJson(RK.key(row.id), rest);
}

/** A key's account is live and of this PMS (Redis: the account row). */
async function upstreamIsPms(upstreamId: string, pms: Pms): Promise<boolean> {
  const u = await getJson<{ pms: Pms }>(`mw:up:${upstreamId}`);
  return u?.pms === pms;
}

const iso = (d: Date | string | null) => (d ? new Date(d).toISOString() : null);
const toKey = (r: Row): ApiKey => ({
  id: r.id,
  upstreamId: r.upstream_id,
  label: r.label,
  clientId: r.client_id,
  allowed: r.allowed ?? [],
  tokenVersion: r.token_version,
  revokedAt: iso(r.revoked_at),
  lastUsedAt: iso(r.last_used_at),
  createdAt: new Date(r.created_at).toISOString(),
});

export const TOKEN_TTL_SEC = 24 * 3600;

export async function listKeys(upstreamId?: string): Promise<ApiKey[]> {
  if (redisStorage()) {
    const ids = await redis<string[]>("ZRANGE", upstreamId ? RK.ofUp(upstreamId) : RK.all, 0, -1);
    return (await redisKeys(ids)).map(toKey);
  }
  await ensureMigrated();
  const rows = (upstreamId
    ? await sql()`select * from api_key where upstream_id = ${upstreamId} order by created_at`
    : await sql()`select * from api_key order by created_at`) as unknown as Row[];
  return rows.map(toKey);
}

export async function getKey(id: string): Promise<ApiKey | null> {
  if (redisStorage()) {
    const row = await redisKey(id);
    return row ? toKey(row) : null;
  }
  await ensureMigrated();
  const rows = (await sql()`select * from api_key where id = ${id}`) as unknown as Row[];
  return rows[0] ? toKey(rows[0]) : null;
}

const cleanIds = (ids: string[]) => Array.from(new Set(ids.map((s) => String(s).trim()).filter(Boolean)));

export async function createKey(upstreamId: string, label: string, allowed: string[]): Promise<{ key: ApiKey; secret: string }> {
  await ensureMigrated();
  const id = randomId("key");
  const clientId = `mw_${randomToken(12)}`;
  const secret = randomToken(32);
  if (redisStorage()) {
    const now = Date.now();
    const row: Row = {
      id,
      upstream_id: upstreamId,
      label,
      client_id: clientId,
      secret_hash: sha256(secret),
      allowed: cleanIds(allowed),
      token_version: 1,
      revoked_at: null,
      last_used_at: null,
      created_at: new Date(now).toISOString(),
    };
    await pipe([
      ["SET", RK.key(id), JSON.stringify(row)],
      ["SET", RK.client(clientId), id],
      ["ZADD", RK.all, now, id],
      ["ZADD", RK.ofUp(upstreamId), now, id],
    ]);
    return { key: toKey(row), secret };
  }
  await sql()`insert into api_key (id, upstream_id, label, client_id, secret_hash, allowed)
    values (${id}, ${upstreamId}, ${label}, ${clientId}, ${sha256(secret)}, ${cleanIds(allowed)})`;
  return { key: (await getKey(id))!, secret };
}

/** Change a stored key (Redis): read, change, write back. */
async function editKey(id: string, change: (row: Row) => Row): Promise<void> {
  const row = await redisKey(id);
  if (row) await putKey(change(row));
}

export async function setKeyAllowed(id: string, allowed: string[]): Promise<void> {
  if (redisStorage()) return editKey(id, (k) => ({ ...k, allowed: cleanIds(allowed) }));
  await ensureMigrated();
  await sql()`update api_key set allowed = ${cleanIds(allowed)} where id = ${id}`;
}

export async function renameKey(id: string, label: string): Promise<void> {
  if (redisStorage()) return editKey(id, (k) => ({ ...k, label }));
  await ensureMigrated();
  await sql()`update api_key set label = ${label} where id = ${id}`;
}

export async function rotateSecret(id: string): Promise<string> {
  await ensureMigrated();
  const secret = randomToken(32);
  if (redisStorage()) {
    await editKey(id, (k) => ({ ...k, secret_hash: sha256(secret), token_version: k.token_version + 1 }));
    return secret;
  }
  await sql()`update api_key set secret_hash = ${sha256(secret)}, token_version = token_version + 1 where id = ${id}`;
  return secret;
}

export async function setRevoked(id: string, revoked: boolean): Promise<void> {
  if (redisStorage()) {
    return editKey(id, (k) =>
      revoked
        ? { ...k, revoked_at: k.revoked_at ?? new Date().toISOString(), token_version: k.token_version + 1 }
        : { ...k, revoked_at: null },
    );
  }
  await ensureMigrated();
  if (revoked) await sql()`update api_key set revoked_at = now(), token_version = token_version + 1 where id = ${id}`;
  else await sql()`update api_key set revoked_at = null where id = ${id}`;
}

/** Every key of an account revoked (Redis) - when the account is removed. */
export async function revokeKeysOf(upstreamId: string): Promise<void> {
  const ids = await redis<string[]>("ZRANGE", RK.ofUp(upstreamId), 0, -1);
  for (const id of ids) await setRevoked(id, true);
}

export async function deleteKey(id: string): Promise<void> {
  if (redisStorage()) {
    const row = await redisKey(id);
    if (!row) return;
    await pipe([
      ["DEL", RK.key(id), RK.used(id), RK.client(row.client_id), `mw:log:${id}`, `mw:pynseen:${id}`],
      ["ZREM", RK.all, id],
      ["ZREM", RK.ofUp(row.upstream_id), id],
    ]);
    return;
  }
  await ensureMigrated();
  await sql()`delete from api_key where id = ${id}`;
  await sql()`delete from walk_cursor where key_id = ${id}`;
}

/** The key a client id + secret pair names, if live and for this PMS. */
export async function authenticateClient(clientId: string, secret: string, pms: Pms): Promise<ApiKey | null> {
  if (!clientId || !secret) return null;
  if (redisStorage()) {
    const id = await redis<string | null>("GET", RK.client(clientId));
    const row = id ? await redisKey(id) : null;
    if (!row || row.revoked_at || !(await upstreamIsPms(row.upstream_id, pms))) return null;
    return safeEqual(sha256(secret), row.secret_hash) ? toKey(row) : null;
  }
  await ensureMigrated();
  const rows = (await sql()`
    select k.* from api_key k join upstream u on u.id = k.upstream_id
    where k.client_id = ${clientId} and k.revoked_at is null and u.pms = ${pms}
  `) as unknown as Row[];
  const r = rows[0];
  if (!r || !safeEqual(sha256(secret), r.secret_hash)) return null;
  return toKey(r);
}

export function issueToken(key: ApiKey): string {
  const payload = Buffer.from(JSON.stringify({ k: key.id, v: key.tokenVersion, e: Math.floor(Date.now() / 1000) + TOKEN_TTL_SEC })).toString("base64url");
  return `mwt.${payload}.${hmac("tok." + payload)}`;
}

/** The live key behind a bearer token, or null. */
export async function keyForToken(token: string, pms: Pms): Promise<ApiKey | null> {
  const [pre, payload, sig] = token.split(".");
  if (pre !== "mwt" || !payload || !sig || !safeEqual(sig, hmac("tok." + payload))) return null;
  let p: { k: string; v: number; e: number };
  try {
    p = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!p || typeof p.e !== "number" || p.e * 1000 < Date.now()) return null;
  if (redisStorage()) {
    const row = await redisKey(String(p.k));
    if (!row || row.revoked_at || row.token_version !== p.v || !(await upstreamIsPms(row.upstream_id, pms))) return null;
    return toKey(row);
  }
  await ensureMigrated();
  const rows = (await sql()`
    select k.* from api_key k join upstream u on u.id = k.upstream_id
    where k.id = ${p.k} and k.revoked_at is null and u.pms = ${pms}
  `) as unknown as Row[];
  const r = rows[0];
  if (!r || r.token_version !== p.v) return null;
  return toKey(r);
}

export async function touchKey(id: string): Promise<void> {
  if (redisStorage()) {
    await redis("SET", RK.used(id), new Date().toISOString()).catch(() => undefined);
    return;
  }
  await sql()`update api_key set last_used_at = now() where id = ${id} and (last_used_at is null or last_used_at < now() - interval '1 minute')`.catch(() => undefined);
}
