import "server-only";
import { createHash } from "node:crypto";
import { sql } from "@/lib/db";
import type { ApiKey } from "@/lib/keys";
import { logRequest } from "@/lib/log";
import { parseJson, upstreamGet, UpstreamAuthError, type Upstream } from "@/lib/upstream";

/**
 * HOSTAWAY API, filtered by the key. Hostaway's lists take ONE `listingId` at
 * most, so the restriction cannot go into the query for several properties:
 * the middleware WALKS the account's pages and keeps the allowed rows until it
 * has `limit` of them, so a page is still `limit` rows long (a client stops on
 * a short page). Three ways to page, all kept exact:
 *  - `afterId` (positional - the rows after that row, in Hostaway's own order):
 *    the walk continues from the client's cursor, which is the last row it got;
 *  - `offset`: the offset is in ALLOWED rows; where each page ended upstream is
 *    remembered (`walk_cursor`), so page N does not re-walk pages 0..N-1;
 *  - one allowed property, or a `listingId` asked for: passed straight through.
 * Listings are walked whole (an account has hundreds, not tens of thousands)
 * and served from the allowed list.
 */
const PAGE = 100;
const MAX_UPSTREAM_PAGES = 60;
const BUDGET_MS = 45_000;

const fail = (status: number, message: string, headers?: HeadersInit) =>
  Response.json({ status: "fail", result: message }, { status, headers });

class WalkError extends Error {
  constructor(readonly status: number, message: string, readonly retryAfter?: string | null) {
    super(message);
  }
}

type Row = Record<string, unknown>;

export async function hostawayProxy(req: Request, segments: string[], key: ApiKey, upstream: Upstream): Promise<Response> {
  const started = Date.now();
  const url = new URL(req.url);
  const path = segments.join("/");
  const allowed = new Set(key.allowed);
  let calls = 0;
  const get = async (p: string, params: URLSearchParams) => {
    calls++;
    const res = await upstreamGet(upstream, p, params);
    if (res.status === 429) throw new WalkError(429, "Hostaway rate limit.", res.headers.get("x-ratelimit-retry-after") ?? res.headers.get("retry-after"));
    return res;
  };
  const log = (status: number, extra: { rowsIn?: number | null; rowsOut?: number | null; error?: string } = {}) =>
    logRequest({
      keyId: key.id,
      method: "GET",
      path: `/hostaway/v1/${path}${url.search}`,
      status,
      ms: Date.now() - started,
      rowsIn: extra.rowsIn,
      rowsOut: extra.rowsOut,
      upstreamCalls: calls,
      error: extra.error,
    });
  const ok = (result: unknown[], meta: Record<string, unknown>) =>
    Response.json({ status: "success", result, ...meta }, { headers: { "cache-control": "no-store" } });

  try {
    if (path === "listings") {
      const limit = Math.max(1, Math.min(500, Number(url.searchParams.get("limit")) || 100));
      const offset = Math.max(0, Number(url.searchParams.get("offset")) || 0);
      const all: Row[] = [];
      let seen = 0;
      if (allowed.size) {
        for (let o = 0, n = 0; n < MAX_UPSTREAM_PAGES; o += PAGE, n++) {
          const p = new URLSearchParams(url.searchParams);
          p.delete("afterId");
          p.set("limit", String(PAGE));
          p.set("offset", String(o));
          const res = await get("listings", p);
          if (res.status >= 400) throw new WalkError(res.status, res.text.slice(0, 300));
          const rows = ((parseJson(res.text) as { result?: Row[] } | null)?.result ?? []) as Row[];
          seen += rows.length;
          for (const r of rows) if (allowed.has(String(r.id ?? ""))) all.push(r);
          if (rows.length < PAGE || all.length >= allowed.size) break;
        }
      }
      const result = all.slice(offset, offset + limit);
      await log(200, { rowsIn: seen, rowsOut: result.length });
      return ok(result, { count: all.length, limit, offset, page: Math.floor(offset / limit) + 1, totalPages: Math.max(1, Math.ceil(all.length / limit)) });
    }

    const one = /^(listings|reservations)\/([^/]+)(\/.*)?$/.exec(path);
    if (one) {
      const [, kind, id] = one;
      if (kind === "listings" && !allowed.has(decodeURIComponent(id))) {
        await log(404);
        return fail(404, "Listing not found.");
      }
      const res = await get(path, url.searchParams);
      if (res.status < 400 && kind === "reservations") {
        const r = (parseJson(res.text) as { result?: Row } | null)?.result;
        if (!r || !allowed.has(String(r.listingMapId ?? ""))) {
          await log(404);
          return fail(404, "Reservation not found.");
        }
      }
      await log(res.status, { error: res.status >= 400 ? res.text.slice(0, 300) : "" });
      return new Response(res.text, { status: res.status, headers: { "content-type": "application/json" } });
    }

    if (path === "reservations") {
      const limit = Math.max(1, Math.min(500, Number(url.searchParams.get("limit")) || 100));
      const asked = url.searchParams.get("listingId");
      if (asked && !allowed.has(asked)) {
        await log(200, { rowsOut: 0 });
        return ok([], { count: 0, limit, offset: 0 });
      }
      // One property: Hostaway filters it itself, exactly.
      const single = asked ?? (allowed.size === 1 ? [...allowed][0] : null);
      if (single) {
        const p = new URLSearchParams(url.searchParams);
        p.set("listingId", single);
        const res = await get("reservations", p);
        if (res.status >= 400) {
          await log(res.status, { error: res.text.slice(0, 300) });
          return new Response(res.text, { status: res.status, headers: { "content-type": "application/json" } });
        }
        const body = parseJson(res.text) as { result?: Row[] } | null;
        const rows = (body?.result ?? []).filter((r) => String(r.listingMapId ?? "") === single);
        await log(200, { rowsIn: body?.result?.length ?? 0, rowsOut: rows.length });
        return ok(rows, { count: rows.length, limit, offset: Number(url.searchParams.get("offset")) || 0 });
      }
      if (!allowed.size) {
        await log(200, { rowsOut: 0 });
        return ok([], { count: 0, limit, offset: 0 });
      }
      const result = url.searchParams.has("afterId")
        ? await walkAfterId(url.searchParams, limit, allowed, get, started)
        : await walkOffset(key.id, url.searchParams, limit, allowed, get, started);
      await log(200, { rowsIn: result.seen, rowsOut: result.rows.length });
      return ok(result.rows, { count: result.rows.length, limit, offset: Number(url.searchParams.get("offset")) || 0 });
    }

    await log(403, { error: "not exposed" });
    return fail(403, `GET /${path} is not exposed by the middleware.`);
  } catch (e) {
    if (e instanceof WalkError) {
      await log(e.status, { error: e.message });
      return fail(e.status, e.message, e.retryAfter ? { "x-ratelimit-retry-after": e.retryAfter } : undefined);
    }
    const message = e instanceof Error ? e.message : String(e);
    await log(e instanceof UpstreamAuthError ? 502 : 500, { error: message });
    return fail(502, message);
  }
}

type Getter = (p: string, params: URLSearchParams) => Promise<{ status: number; text: string }>;

function pageRows(status: number, text: string): Row[] {
  if (status >= 400) throw new WalkError(status, text.slice(0, 300));
  return ((parseJson(text) as { result?: Row[] } | null)?.result ?? []) as Row[];
}

function checkBudget(started: number, pages: number) {
  // A short page would read as "the end" to the client and could make it treat
  // the rest as deleted - so a walk that runs out of time FAILS, never truncates.
  if (pages >= MAX_UPSTREAM_PAGES || Date.now() - started > BUDGET_MS) {
    throw new WalkError(504, "The allowed rows are too sparse in this account to fill a page in time; try a smaller limit.");
  }
}

async function walkAfterId(q: URLSearchParams, limit: number, allowed: Set<string>, get: Getter, started: number) {
  const rows: Row[] = [];
  let cursor = q.get("afterId") ?? "";
  let seen = 0;
  for (let n = 0; ; n++) {
    checkBudget(started, n);
    const p = new URLSearchParams(q);
    p.set("limit", String(PAGE));
    p.delete("offset");
    if (cursor) p.set("afterId", cursor);
    else p.delete("afterId");
    const res = await get("reservations", p);
    const page = pageRows(res.status, res.text);
    seen += page.length;
    for (const r of page) {
      if (allowed.has(String(r.listingMapId ?? ""))) rows.push(r);
      if (rows.length === limit) return { rows, seen };
    }
    if (page.length < PAGE) return { rows, seen };
    cursor = String(page[page.length - 1].id ?? "");
    if (!cursor) return { rows, seen };
  }
}

async function walkOffset(keyId: string, q: URLSearchParams, limit: number, allowed: Set<string>, get: Getter, started: number) {
  const target = Math.max(0, Number(q.get("offset")) || 0);
  const base = new URLSearchParams(q);
  base.delete("offset");
  base.delete("limit");
  base.sort();
  const hash = createHash("sha256").update(base.toString()).digest("hex").slice(0, 32);
  // Resume from the nearest remembered position at or before the target.
  const known = (await sql()`
    select allowed_offset, upstream_offset from walk_cursor
    where key_id = ${keyId} and query_hash = ${hash} and allowed_offset <= ${target}
      and created_at > now() - interval '1 hour'
    order by allowed_offset desc limit 1
  `.catch(() => [])) as unknown as Array<{ allowed_offset: number; upstream_offset: number }>;
  let allowedPos = known[0]?.allowed_offset ?? 0;
  let upstreamPos = known[0]?.upstream_offset ?? 0;
  const rows: Row[] = [];
  let seen = 0;
  for (let n = 0; ; n++) {
    checkBudget(started, n);
    const p = new URLSearchParams(base);
    p.set("limit", String(PAGE));
    p.set("offset", String(upstreamPos));
    const res = await get("reservations", p);
    const page = pageRows(res.status, res.text);
    seen += page.length;
    for (let i = 0; i < page.length; i++) {
      const r = page[i];
      if (!allowed.has(String(r.listingMapId ?? ""))) continue;
      if (allowedPos >= target) rows.push(r);
      allowedPos++;
      if (rows.length === limit) {
        const next = upstreamPos + i + 1;
        await sql()`
          insert into walk_cursor (key_id, query_hash, allowed_offset, upstream_offset)
          values (${keyId}, ${hash}, ${target + limit}, ${next})
          on conflict (key_id, query_hash, allowed_offset) do update set upstream_offset = excluded.upstream_offset, created_at = now()
        `.catch(() => undefined);
        return { rows, seen };
      }
    }
    if (page.length < PAGE) return { rows, seen };
    upstreamPos += page.length;
  }
}
