import "server-only";

/**
 * Upstash Redis over its REST API (plain fetch, no client library): the
 * storage used when the Upstash variables are set instead of DATABASE_URL.
 * Vercel's Marketplace integration sets KV_REST_API_URL / KV_REST_API_TOKEN;
 * a database made on upstash.com gives UPSTASH_REDIS_REST_URL / _TOKEN. Either
 * pair works.
 */
type Cmd = Array<string | number>;

function config(): { url: string; token: string } | null {
  const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || "";
  const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || "";
  return url && token ? { url: url.replace(/\/+$/, ""), token } : null;
}

/** True when this deployment keeps its data in Redis rather than Postgres. */
export function redisStorage(): boolean {
  return !process.env.DATABASE_URL && !!config();
}

async function post(path: string, body: unknown): Promise<unknown> {
  const c = config();
  if (!c) throw new Error("Neither DATABASE_URL nor the Upstash Redis variables are set.");
  const res = await fetch(c.url + path, {
    method: "POST",
    headers: { authorization: `Bearer ${c.token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
    cache: "no-store",
  });
  const json = (await res.json().catch(() => null)) as unknown;
  if (!res.ok && !Array.isArray(json)) {
    const err = (json as { error?: string } | null)?.error;
    throw new Error(`Redis ${res.status}: ${err ?? "no answer"}`);
  }
  return json;
}

/** One command; its result. */
export async function r<T = unknown>(...cmd: Cmd): Promise<T> {
  const json = (await post("", cmd.map(String))) as { result?: T; error?: string };
  if (json?.error) throw new Error(`Redis: ${json.error}`);
  return json.result as T;
}

/** Several commands in one round trip; their results in order. */
export async function pipe(cmds: Cmd[]): Promise<unknown[]> {
  if (!cmds.length) return [];
  const json = (await post("/pipeline", cmds.map((c) => c.map(String)))) as Array<{ result?: unknown; error?: string }>;
  return json.map((x) => {
    if (x?.error) throw new Error(`Redis: ${x.error}`);
    return x?.result;
  });
}

export async function getJson<T>(key: string): Promise<T | null> {
  const v = await r<string | null>("GET", key);
  return v ? (JSON.parse(v) as T) : null;
}

export async function mgetJson<T>(keys: string[]): Promise<Array<T | null>> {
  if (!keys.length) return [];
  const vs = await r<Array<string | null>>("MGET", ...keys);
  return vs.map((v) => (v ? (JSON.parse(v) as T) : null));
}

export async function setJson(key: string, value: unknown, ttlSec?: number): Promise<void> {
  if (ttlSec) await r("SET", key, JSON.stringify(value), "EX", ttlSec);
  else await r("SET", key, JSON.stringify(value));
}
