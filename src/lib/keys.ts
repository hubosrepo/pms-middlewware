import "server-only";
import { sql, ensureMigrated } from "./db";
import { hmac, randomId, randomToken, safeEqual, sha256 } from "./crypto";
import type { Pms } from "./pms";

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
  revoked_at: Date | null;
  last_used_at: Date | null;
  created_at: Date;
};

const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);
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
  await ensureMigrated();
  const rows = (upstreamId
    ? await sql()`select * from api_key where upstream_id = ${upstreamId} order by created_at`
    : await sql()`select * from api_key order by created_at`) as unknown as Row[];
  return rows.map(toKey);
}

export async function getKey(id: string): Promise<ApiKey | null> {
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
  await sql()`insert into api_key (id, upstream_id, label, client_id, secret_hash, allowed)
    values (${id}, ${upstreamId}, ${label}, ${clientId}, ${sha256(secret)}, ${cleanIds(allowed)})`;
  return { key: (await getKey(id))!, secret };
}

export async function setKeyAllowed(id: string, allowed: string[]): Promise<void> {
  await ensureMigrated();
  await sql()`update api_key set allowed = ${cleanIds(allowed)} where id = ${id}`;
}

export async function renameKey(id: string, label: string): Promise<void> {
  await ensureMigrated();
  await sql()`update api_key set label = ${label} where id = ${id}`;
}

export async function rotateSecret(id: string): Promise<string> {
  await ensureMigrated();
  const secret = randomToken(32);
  await sql()`update api_key set secret_hash = ${sha256(secret)}, token_version = token_version + 1 where id = ${id}`;
  return secret;
}

export async function setRevoked(id: string, revoked: boolean): Promise<void> {
  await ensureMigrated();
  if (revoked) await sql()`update api_key set revoked_at = now(), token_version = token_version + 1 where id = ${id}`;
  else await sql()`update api_key set revoked_at = null where id = ${id}`;
}

export async function deleteKey(id: string): Promise<void> {
  await ensureMigrated();
  await sql()`delete from api_key where id = ${id}`;
  await sql()`delete from walk_cursor where key_id = ${id}`;
}

/** The key a client id + secret pair names, if live and for this PMS. */
export async function authenticateClient(clientId: string, secret: string, pms: Pms): Promise<ApiKey | null> {
  if (!clientId || !secret) return null;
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
  await sql()`update api_key set last_used_at = now() where id = ${id} and (last_used_at is null or last_used_at < now() - interval '1 minute')`.catch(() => undefined);
}
