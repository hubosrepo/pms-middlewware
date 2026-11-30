import "server-only";
import type { ApiKey } from "@/lib/keys";
import { logRequest } from "@/lib/log";
import { parseJson, upstreamGet, UpstreamAuthError, type Upstream } from "@/lib/upstream";

/**
 * GUESTY OPEN API, filtered by the key. Lists keep their PAGINATION EXACT by
 * putting the restriction into Guesty's own query (`filters` with `$in`), so a
 * page of `limit` rows is still a page of `limit` rows - a client that stops on
 * a short page (HubOS does) never stops early. The rows are checked again
 * afterwards, as a safety net. `/owners` is one unpaginated array and is
 * filtered in memory. Anything else is refused.
 */
type Filter = { field: string; operator: string; value: unknown };

const err = (status: number, message: string) => Response.json({ error: { code: String(status), message } }, { status });

function withFilter(params: URLSearchParams, f: Filter): URLSearchParams {
  const p = new URLSearchParams(params);
  let list: Filter[] = [];
  const raw = p.get("filters");
  if (raw) {
    const parsed = parseJson(raw);
    if (Array.isArray(parsed)) list = parsed as Filter[];
  }
  list.push(f);
  p.set("filters", JSON.stringify(list));
  return p;
}

/** Make sure a projection carries the field the safety net reads. */
function withField(params: URLSearchParams, field: string): URLSearchParams {
  const f = params.get("fields");
  if (!f) return params;
  const parts = f.split(/\s+/).filter(Boolean);
  if (parts.includes(field)) return params;
  const p = new URLSearchParams(params);
  p.set("fields", [...parts, field].join(" "));
  return p;
}

function pass(text: string, status: number, headers: Headers): Response {
  const h = new Headers({ "content-type": "application/json" });
  for (const k of ["retry-after", "ratelimit-remaining", "ratelimit-reset", "ratelimit-limit"]) {
    const v = headers.get(k);
    if (v) h.set(k, v);
  }
  return new Response(text, { status, headers: h });
}

export async function guestyProxy(req: Request, segments: string[], key: ApiKey, upstream: Upstream): Promise<Response> {
  const started = Date.now();
  const url = new URL(req.url);
  const path = segments.join("/");
  const allowed = new Set(key.allowed);
  const log = (status: number, extra: { rowsIn?: number | null; rowsOut?: number | null; calls?: number; error?: string } = {}) =>
    logRequest({
      keyId: key.id,
      method: "GET",
      path: `/guesty/v1/${path}${url.search}`,
      status,
      ms: Date.now() - started,
      rowsIn: extra.rowsIn,
      rowsOut: extra.rowsOut,
      upstreamCalls: extra.calls ?? 1,
      error: extra.error,
    });

  try {
    // Lists.
    if (path === "listings" || path === "reservations") {
      const field = path === "listings" ? "_id" : "listingId";
      if (!allowed.size) {
        await log(200, { rowsIn: 0, rowsOut: 0, calls: 0 });
        return Response.json({ results: [], count: 0, limit: Number(url.searchParams.get("limit") ?? 25), skip: Number(url.searchParams.get("skip") ?? 0) });
      }
      const params = withField(withFilter(url.searchParams, { field, operator: "$in", value: [...allowed] }), field);
      const res = await upstreamGet(upstream, path, params);
      if (res.status >= 400) {
        await log(res.status, { error: res.text.slice(0, 300) });
        return pass(res.text, res.status, res.headers);
      }
      const body = parseJson(res.text) as { results?: Array<Record<string, unknown>> } | null;
      if (!body || !Array.isArray(body.results)) {
        await log(502, { error: "unexpected shape" });
        return err(502, "Unexpected answer from Guesty.");
      }
      const before = body.results.length;
      body.results = body.results.filter((r) => allowed.has(String(r[field] ?? "")));
      await log(200, { rowsIn: before, rowsOut: body.results.length, error: before !== body.results.length ? "safety net dropped rows" : "" });
      return pass(JSON.stringify(body), 200, res.headers);
    }

    // One listing (and anything under it, e.g. its calendar).
    const one = /^(listings|reservations)\/([^/]+)(\/.*)?$/.exec(path);
    if (one) {
      const [, kind, id] = one;
      if (kind === "listings" && !allowed.has(decodeURIComponent(id))) {
        await log(404, { calls: 0 });
        return err(404, "Listing not found.");
      }
      const params = kind === "reservations" ? withField(url.searchParams, "listingId") : url.searchParams;
      const res = await upstreamGet(upstream, path, params);
      if (res.status >= 400) {
        await log(res.status, { error: res.text.slice(0, 300) });
        return pass(res.text, res.status, res.headers);
      }
      if (kind === "reservations") {
        const r = parseJson(res.text) as Record<string, unknown> | null;
        if (!r || !allowed.has(String(r.listingId ?? ""))) {
          await log(404);
          return err(404, "Reservation not found.");
        }
      }
      await log(200, { rowsIn: 1, rowsOut: 1 });
      return pass(res.text, 200, res.headers);
    }

    // Owners: one array, filtered by the listings they own.
    if (path === "owners") {
      const res = await upstreamGet(upstream, path, url.searchParams);
      if (res.status >= 400) {
        await log(res.status, { error: res.text.slice(0, 300) });
        return pass(res.text, res.status, res.headers);
      }
      const body = parseJson(res.text);
      const list = (Array.isArray(body) ? body : ((body as { results?: unknown[] } | null)?.results ?? [])) as Array<Record<string, unknown>>;
      const kept = list
        .map((o) => {
          const ls = Array.isArray(o.listings) ? (o.listings as unknown[]).map((x) => (typeof x === "object" && x ? String((x as { _id?: unknown })._id ?? "") : String(x))) : [];
          const mine = ls.filter((l) => allowed.has(l));
          return mine.length ? { ...o, listings: (o.listings as unknown[]).filter((_, i) => allowed.has(ls[i])) } : null;
        })
        .filter(Boolean);
      await log(200, { rowsIn: list.length, rowsOut: kept.length });
      return pass(JSON.stringify(Array.isArray(body) ? kept : { ...(body as object), results: kept, count: kept.length }), 200, res.headers);
    }

    // Calendar block logs, one listing at a time.
    if (path === "api/block-logs") {
      const listingId = url.searchParams.get("listingId") ?? "";
      if (!listingId || !allowed.has(listingId)) {
        await log(404, { calls: 0 });
        return err(404, "Listing not found.");
      }
      const res = await upstreamGet(upstream, path, url.searchParams);
      await log(res.status, { error: res.status >= 400 ? res.text.slice(0, 300) : "" });
      return pass(res.text, res.status, res.headers);
    }

    await log(403, { calls: 0, error: "not exposed" });
    return err(403, `GET /${path} is not exposed by the middleware.`);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    await log(e instanceof UpstreamAuthError ? 502 : 500, { error: message });
    return err(502, message);
  }
}
