import "server-only";
import { sql, ensureMigrated } from "./db";
import { decrypt, encrypt } from "./crypto";
import { PMS_DEFAULTS, type Pms } from "./pms";

/**
 * The property manager's REAL PMS account: its credentials (secret encrypted),
 * and the upstream token, minted once and kept (Guesty allows ~5 a day per
 * client id). A failed mint records a cooldown and is reported AFTER the
 * transaction commits, so the cooldown survives.
 */
export interface Upstream {
  id: string;
  name: string;
  pms: Pms;
  clientId: string;
  apiBaseUrl: string;
  tokenUrl: string;
  lastError: string;
  createdAt: string;
}

type Row = {
  id: string;
  name: string;
  pms: Pms;
  client_id: string;
  secret_enc: string;
  api_base_url: string;
  token_url: string;
  last_error: string;
  created_at: Date;
};

const toUpstream = (r: Row): Upstream => ({
  id: r.id,
  name: r.name,
  pms: r.pms,
  clientId: r.client_id,
  apiBaseUrl: r.api_base_url || PMS_DEFAULTS[r.pms].apiBaseUrl,
  tokenUrl: r.token_url || PMS_DEFAULTS[r.pms].tokenUrl,
  lastError: r.last_error,
  createdAt: new Date(r.created_at).toISOString(),
});

export async function listUpstreams(): Promise<Upstream[]> {
  await ensureMigrated();
  const rows = (await sql()`select * from upstream order by created_at`) as unknown as Row[];
  return rows.map(toUpstream);
}

export async function getUpstream(id: string): Promise<Upstream | null> {
  await ensureMigrated();
  const rows = (await sql()`select * from upstream where id = ${id}`) as unknown as Row[];
  return rows[0] ? toUpstream(rows[0]) : null;
}

export async function saveUpstream(input: {
  id: string;
  name: string;
  pms: Pms;
  clientId: string;
  secret?: string;
  apiBaseUrl: string;
  tokenUrl: string;
  isNew: boolean;
}): Promise<void> {
  await ensureMigrated();
  const db = sql();
  if (input.isNew) {
    if (!input.secret) throw new Error("The secret is required.");
    await db`insert into upstream (id, name, pms, client_id, secret_enc, api_base_url, token_url)
      values (${input.id}, ${input.name}, ${input.pms}, ${input.clientId}, ${encrypt(input.secret)},
              ${input.apiBaseUrl}, ${input.tokenUrl})`;
    return;
  }
  await db.begin(async (tx) => {
    const cur = (await tx`select client_id, token_url, pms from upstream where id = ${input.id} for update`) as unknown as Row[];
    if (!cur[0]) throw new Error("Unknown account.");
    // A change of what MINTS the token drops the cached one.
    const drop = cur[0].client_id !== input.clientId || cur[0].token_url !== input.tokenUrl || cur[0].pms !== input.pms || !!input.secret;
    await tx`update upstream set name = ${input.name}, pms = ${input.pms}, client_id = ${input.clientId},
      api_base_url = ${input.apiBaseUrl}, token_url = ${input.tokenUrl}
      where id = ${input.id}`;
    if (input.secret) await tx`update upstream set secret_enc = ${encrypt(input.secret)} where id = ${input.id}`;
    if (drop) await tx`update upstream set token_enc = '', token_expires_at = null, token_retry_after = null where id = ${input.id}`;
  });
}

export async function deleteUpstream(id: string): Promise<void> {
  await ensureMigrated();
  await sql().begin(async (tx) => {
    await tx`delete from upstream_property where upstream_id = ${id}`;
    await tx`update api_key set revoked_at = coalesce(revoked_at, now()) where upstream_id = ${id}`;
    await tx`delete from upstream where id = ${id}`;
  });
}

export class UpstreamAuthError extends Error {
  constructor(message: string, readonly status = 502) {
    super(message);
    this.name = "UpstreamAuthError";
  }
}

const MARGIN_MS = 5 * 60_000;
const COOLDOWN_MS = 30 * 60_000;

async function mint(pms: Pms, tokenUrl: string, clientId: string, secret: string) {
  const res =
    pms === "pynbooking"
      ? // PynBooking: a JSON POST, answered `{status, data: {accessToken, expiresAt}}`.
        await fetch(tokenUrl, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({ clientId, clientSecret: secret }),
          cache: "no-store",
        })
      : await fetch(tokenUrl, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
          body: new URLSearchParams({
            grant_type: "client_credentials",
            scope: PMS_DEFAULTS[pms].scope,
            client_id: clientId,
            client_secret: secret,
          }),
          cache: "no-store",
        });
  const text = await res.text();
  const json = (parseJson(text) ?? {}) as {
    access_token?: string;
    expires_in?: number;
    status?: string;
    data?: { accessToken?: string; expiresAt?: string };
  };
  if (!res.ok || json.status === "error") return { ok: false as const, error: `${res.status} ${text.slice(0, 300)}`, retryAfter: retryAfterMs(res) };
  if (pms === "pynbooking") {
    const token = json.data?.accessToken;
    if (!token) return { ok: false as const, error: `no accessToken in ${text.slice(0, 200)}`, retryAfter: null };
    const exp = Date.parse(String(json.data?.expiresAt ?? ""));
    const life = Number.isFinite(exp) ? Math.round((exp - Date.now()) / 1000) : NaN;
    return { ok: true as const, token, expiresIn: life >= 300 && life <= 86_400 ? life : 3600 };
  }
  if (!json.access_token) return { ok: false as const, error: `no access_token in ${text.slice(0, 200)}`, retryAfter: null };
  return { ok: true as const, token: json.access_token, expiresIn: json.expires_in ?? 3600 };
}

function retryAfterMs(res: Response): number | null {
  const ra = Number(res.headers.get("retry-after") ?? res.headers.get("ratelimit-reset") ?? "");
  return Number.isFinite(ra) && ra > 0 ? ra * 1000 : null;
}

/** The upstream bearer token, from the cache or freshly minted. */
export async function upstreamToken(id: string, force = false): Promise<string> {
  await ensureMigrated();
  const outcome = await sql().begin(async (tx) => {
    const rows = (await tx`select * from upstream where id = ${id} for update`) as unknown as Array<
      Row & { token_enc: string; token_expires_at: Date | null; token_retry_after: Date | null }
    >;
    const r = rows[0];
    if (!r) return { error: "Unknown PMS account." };
    if (!force && r.token_enc && r.token_expires_at && new Date(r.token_expires_at).getTime() - MARGIN_MS > Date.now()) {
      return { token: decrypt(r.token_enc) };
    }
    if (r.token_retry_after && new Date(r.token_retry_after).getTime() > Date.now()) {
      return { error: `The PMS refused the credentials; not asking again before ${new Date(r.token_retry_after).toISOString()}. ${r.last_error}` };
    }
    const u = toUpstream(r);
    const m = await mint(u.pms, u.tokenUrl, u.clientId, decrypt(r.secret_enc));
    if (!m.ok) {
      const until = new Date(Date.now() + (m.retryAfter ?? COOLDOWN_MS));
      await tx`update upstream set token_enc = '', token_expires_at = null, token_retry_after = ${until},
        last_error = ${"Token: " + m.error} where id = ${id}`;
      return { error: `The PMS refused the token request: ${m.error}` };
    }
    const exp = new Date(Date.now() + m.expiresIn * 1000);
    await tx`update upstream set token_enc = ${encrypt(m.token)}, token_expires_at = ${exp}, token_retry_after = null,
      last_error = '' where id = ${id}`;
    return { token: m.token };
  });
  if ("error" in outcome && outcome.error) throw new UpstreamAuthError(outcome.error);
  return (outcome as { token: string }).token;
}

export interface UpstreamResponse {
  status: number;
  headers: Headers;
  text: string;
}

/** A GET on the real PMS, with one fresh-token retry on a 401. */
export async function upstreamGet(u: Upstream, path: string, params: URLSearchParams): Promise<UpstreamResponse> {
  const url = new URL(u.apiBaseUrl.replace(/\/+$/, "") + "/" + path.replace(/^\/+/, ""));
  params.forEach((v, k) => url.searchParams.append(k, v));
  for (let attempt = 0; ; attempt++) {
    const token = await upstreamToken(u.id, attempt > 0);
    const res = await fetch(url, {
      headers: { authorization: `Bearer ${token}`, accept: "application/json" },
      cache: "no-store",
    });
    const text = await res.text();
    if (res.status === 401 && attempt === 0) continue;
    return { status: res.status, headers: res.headers, text };
  }
}

/** A JSON POST on the real PMS (PynBooking reads by POST), with one fresh-token retry on a 401. */
export async function upstreamPost(u: Upstream, path: string, body: unknown): Promise<UpstreamResponse> {
  const url = u.apiBaseUrl.replace(/\/+$/, "") + "/" + path.replace(/^\/+/, "");
  for (let attempt = 0; ; attempt++) {
    const token = await upstreamToken(u.id, attempt > 0);
    const res = await fetch(url, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(body ?? {}),
      cache: "no-store",
    });
    const text = await res.text();
    if (res.status === 401 && attempt === 0) continue;
    return { status: res.status, headers: res.headers, text };
  }
}

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
