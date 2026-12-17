import "server-only";
import type { ApiKey } from "@/lib/keys";
import { logRequest } from "@/lib/log";
import { parseJson, upstreamGet, UpstreamAuthError, type Upstream } from "@/lib/upstream";
import { pmsError } from "./auth";

/**
 * RENTZZ Public API, filtered by the key. Every call is a GET with OData query
 * options (`$filter`, `$top`, `$skip`, `$orderby`, `$count`) and the key in
 * `X-API-KEY`; the answer is a list (a bare array, or OData's `value` / an
 * `items` envelope).
 *
 *  - Properties (`/properties`): the account's whole list is read, kept to the
 *    properties the key allows, ordered by id, and the client's `$skip` /
 *    `$top` applied to what is left - so paging works on the allowed list.
 *  - One property (`/properties/{id}`): only an allowed one.
 *  - Short-term bookings (`/short-term/tenants`): the account's bookings are
 *    read by position (no `$filter` - an unknown field answers 500), the
 *    allowed properties' kept, and the client's `$skip` / `$top` applied.
 *  Any other endpoint answers 403.
 */

type Raw = Record<string, any>;
const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));

/** The booking's property field. */
const BOOKING_PROPERTY = "propertyId";
const PAGE = 200;
const MAX_PAGES = 100;

class RentzzError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/** A list answer's rows and how to put a kept subset back in the same envelope. */
function listOf(data: unknown): { rows: Raw[]; wrap: (rows: Raw[]) => unknown } {
  if (Array.isArray(data)) return { rows: data as Raw[], wrap: (rows) => rows };
  const d = (data ?? {}) as Raw;
  for (const k of ["value", "items", "data"]) {
    if (Array.isArray(d[k])) return { rows: d[k] as Raw[], wrap: (rows) => ({ ...d, [k]: rows }) };
  }
  return { rows: [], wrap: () => data };
}

/** The property a booking belongs to, wherever the record states it. */
const bookingProperty = (b: Raw): string => str(b?.[BOOKING_PROPERTY] ?? b?.property?.propertyId ?? b?.property?.id);

export async function rentzzProxy(req: Request, segments: string[], key: ApiKey, upstream: Upstream): Promise<Response> {
  const started = Date.now();
  const path = segments.join("/");
  const query = new URL(req.url).searchParams;
  const allowed = new Set(key.allowed);
  let calls = 0;
  const log = (status: number, extra: { rowsIn?: number | null; rowsOut?: number | null; error?: string } = {}) =>
    logRequest({
      keyId: key.id,
      method: "GET",
      path: `/rentzz/${path}?${query.toString()}`.slice(0, 400),
      status,
      ms: Date.now() - started,
      rowsIn: extra.rowsIn,
      rowsOut: extra.rowsOut,
      upstreamCalls: calls,
      error: extra.error,
    });
  const call = async (p: string, params: URLSearchParams): Promise<unknown> => {
    calls++;
    const res = await upstreamGet(upstream, p, params);
    if (res.status >= 400) throw new RentzzError(res.status, res.text.slice(0, 300) || `Rentzz ${res.status}`);
    const json = parseJson(res.text);
    if (json === null && res.text.trim()) throw new RentzzError(502, "Rentzz answered with something that is not JSON.");
    return json;
  };

  try {
    if (path === "properties") {
      const all: Raw[] = [];
      for (let page = 0; page < MAX_PAGES; page++) {
        const p = new URLSearchParams({ $orderby: "propertyId", $top: String(PAGE), $skip: String(page * PAGE) });
        const { rows } = listOf(await call("/properties", p));
        all.push(...rows);
        if (rows.length < PAGE) break;
      }
      const kept = all
        .filter((r) => allowed.has(str(r.propertyId ?? r.id)))
        .sort((a, b) => Number(a.propertyId ?? a.id) - Number(b.propertyId ?? b.id));
      const skip = Math.max(0, Number(query.get("$skip")) || 0);
      const top = Number(query.get("$top"));
      const out = kept.slice(skip, Number.isFinite(top) && top > 0 ? skip + top : undefined);
      await log(200, { rowsIn: all.length, rowsOut: out.length });
      return Response.json(out, { headers: { "cache-control": "no-store" } });
    }

    const one = /^properties\/([^/]+)$/.exec(path);
    if (one) {
      if (!allowed.has(one[1])) throw new RentzzError(404, "Property not found.");
      const data = await call(`/properties/${encodeURIComponent(one[1])}`, new URLSearchParams());
      await log(200);
      return Response.json(data, { headers: { "cache-control": "no-store" } });
    }

    if (path === "short-term/tenants") {
      if (!allowed.size) {
        await log(200, { rowsIn: 0, rowsOut: 0 });
        return Response.json([], { headers: { "cache-control": "no-store" } });
      }
      // No `$filter` is added (or passed on): the booking DTO is not in
      // Rentzz's swagger and a query naming a field it lacks answers 500. So
      // the account's bookings are read by position, the allowed ones kept, and
      // the client's `$skip` / `$top` applied to what is left.
      const all: Raw[] = [];
      for (let page = 0; page < MAX_PAGES; page++) {
        const p = new URLSearchParams({ $top: String(PAGE), $skip: String(page * PAGE) });
        const { rows } = listOf(await call("/short-term/tenants", p));
        all.push(...rows);
        if (rows.length < PAGE) break;
      }
      const kept = all.filter((b) => allowed.has(bookingProperty(b)));
      const skip = Math.max(0, Number(query.get("$skip")) || 0);
      const top = Number(query.get("$top"));
      const out = kept.slice(skip, Number.isFinite(top) && top > 0 ? skip + top : undefined);
      await log(200, { rowsIn: all.length, rowsOut: out.length });
      return Response.json(out, { headers: { "cache-control": "no-store" } });
    }

    await log(403, { error: "not exposed" });
    return pmsError("rentzz", 403, `GET /${path} is not exposed by the middleware.`);
  } catch (e) {
    if (e instanceof RentzzError) {
      await log(e.status, { error: e.message });
      return pmsError("rentzz", e.status, e.message);
    }
    const message = e instanceof Error ? e.message : String(e);
    await log(502, { error: message });
    return pmsError("rentzz", 502, e instanceof UpstreamAuthError ? `Rentzz account: ${message}` : message);
  }
}
