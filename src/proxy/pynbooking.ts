import "server-only";
import { createHash } from "node:crypto";
import { sql } from "@/lib/db";
import type { ApiKey } from "@/lib/keys";
import { logRequest } from "@/lib/log";
import { parseJson, upstreamPost, UpstreamAuthError, type Upstream } from "@/lib/upstream";
import { pynEnvelope } from "./auth";

/**
 * PYNBOOKING API, filtered by the key. Every call is a POST with a JSON body
 * answered in the `version: "v2"` envelope `{status, requestId, data, error}`.
 *
 *  - Rooms (`/api-client/room/list/`): the account's one list, kept to the
 *    rooms the key allows.
 *  - Reservations (`/api-client/reservation/find/`): PynBooking pages by an
 *    opaque CURSOR and offers no filter by room, so the middleware walks the
 *    account's pages and keeps the allowed rooms' bookings until it has `limit`
 *    of them. The cursor it hands back is ITS OWN (a row of `pyn_cursor`: the
 *    upstream cursor of the page it stopped in, and how many rows of that page
 *    it had already passed), so the next page resumes exactly where this one
 *    ended - never skipping the rest of a page the walk stopped half way
 *    through. Every booking handed out is remembered (`pyn_seen`).
 *  - A booking's folio (`listReservationItems`): only for a booking this key
 *    was handed.
 *  - Property details (`/be/hotel/info/`): only for the property of an allowed
 *    room.
 *  Any other endpoint answers `403 access_validation_error`, as PynBooking
 *  itself does for an endpoint a key was not given.
 */
const PAGE = 200;
const MAX_UPSTREAM_PAGES = 60;
const BUDGET_MS = 45_000;

type Raw = Record<string, any>;
const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));

class PynError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

export async function pynbookingProxy(req: Request, segments: string[], key: ApiKey, upstream: Upstream): Promise<Response> {
  const started = Date.now();
  const path = segments.join("/");
  const allowed = new Set(key.allowed);
  let calls = 0;
  let body: Raw = {};
  try {
    const text = await req.text();
    body = text ? ((parseJson(text) as Raw | null) ?? {}) : {};
  } catch {
    body = {};
  }
  const log = (status: number, extra: { rowsIn?: number | null; rowsOut?: number | null; error?: string } = {}) =>
    logRequest({
      keyId: key.id,
      method: "POST",
      path: `/pynbooking/${path}/ ${JSON.stringify(body).slice(0, 300)}`,
      status,
      ms: Date.now() - started,
      rowsIn: extra.rowsIn,
      rowsOut: extra.rowsOut,
      upstreamCalls: calls,
      error: extra.error,
    });
  const call = async (p: string, b: unknown): Promise<Raw> => {
    calls++;
    const res = await upstreamPost(upstream, p, b);
    const env = parseJson(res.text) as { status?: string; data?: Raw; error?: { code?: string; message?: string } } | null;
    if (res.status >= 400 || env?.status === "error" || !env) {
      throw new PynError(res.status >= 400 ? res.status : 502, str(env?.error?.code) || "upstream_error", str(env?.error?.message) || res.text.slice(0, 300));
    }
    return (env.data ?? {}) as Raw;
  };

  try {
    if (path === "api-client/room/list") {
      const data = await call("/api-client/room/list/", body);
      const items = Array.isArray(data.items) ? (data.items as Raw[]) : [];
      const kept = items.filter((r) => allowed.has(str(r.id)));
      await log(200, { rowsIn: items.length, rowsOut: kept.length });
      return pynEnvelope({ ...data, items: kept });
    }

    if (path === "api-client/reservation/find") {
      const out = await walkReservations(key.id, body, allowed, call, started);
      if (out.bookings.length) {
        const rows = out.bookings.map((b) => ({ key_id: key.id, reservation_id: str(b.id) })).filter((r) => r.reservation_id);
        if (rows.length) await sql()`insert into pyn_seen ${sql()(rows, "key_id", "reservation_id")} on conflict do nothing`.catch(() => undefined);
      }
      await log(200, { rowsIn: out.seen, rowsOut: out.bookings.length });
      return pynEnvelope({ bookings: out.bookings, cursor: out.cursor, has_more: out.hasMore });
    }

    if (path === "api-client/reservation/listReservationItems") {
      const id = str(body.id);
      const seen = id
        ? await sql()`select 1 from pyn_seen where key_id = ${key.id} and reservation_id = ${id}`
        : [];
      if (!seen.length) throw new PynError(404, "not_found", "Reservation not found.");
      const data = await call("/api-client/reservation/listReservationItems/", body);
      await log(200);
      return pynEnvelope(data);
    }

    if (path === "be/hotel/info") {
      const hotel = str(body.hotelId);
      const parents = await allowedProperties(upstream.id, allowed, call);
      if (!hotel || !parents.has(hotel)) throw new PynError(404, "not_found", "Property not found.");
      const data = await call("/be/hotel/info/", body);
      await log(200);
      return pynEnvelope(data);
    }

    await log(403, { error: "not exposed" });
    return pynEnvelope(null, 403, { code: "access_validation_error", message: `POST /${path}/ is not exposed by the middleware.` });
  } catch (e) {
    if (e instanceof PynError) {
      await log(e.status, { error: `${e.code} ${e.message}` });
      return pynEnvelope(null, e.status, { code: e.code, message: e.message });
    }
    const message = e instanceof Error ? e.message : String(e);
    await log(502, { error: message });
    return pynEnvelope(null, 502, { code: e instanceof UpstreamAuthError ? "upstream_auth_error" : "upstream_error", message });
  }
}

/** The properties (hotels) the allowed rooms belong to - from the kept list, else read now. */
async function allowedProperties(upstreamId: string, allowed: Set<string>, call: (p: string, b: unknown) => Promise<Raw>): Promise<Set<string>> {
  const ids = [...allowed];
  const out = new Set<string>();
  if (ids.length) {
    const rows = await sql()`
      select property_id, parent_id from upstream_property
      where upstream_id = ${upstreamId} and property_id in ${sql()(ids)}
    `;
    for (const r of rows) if (r.parent_id) out.add(String(r.parent_id));
    if (rows.length && rows.every((r) => r.parent_id)) return out;
  }
  const data = await call("/api-client/room/list/", {});
  for (const r of (Array.isArray(data.items) ? data.items : []) as Raw[]) {
    if (allowed.has(str(r.id)) && str(r.property?.id)) out.add(str(r.property.id));
  }
  return out;
}

const queryHash = (filters: Raw) =>
  createHash("sha256")
    .update(JSON.stringify(Object.keys(filters).sort().map((k) => [k, filters[k]])))
    .digest("hex")
    .slice(0, 32);

async function walkReservations(
  keyId: string,
  body: Raw,
  allowed: Set<string>,
  call: (p: string, b: unknown) => Promise<Raw>,
  started: number,
): Promise<{ bookings: Raw[]; cursor: number | null; hasMore: boolean; seen: number }> {
  const { cursor: asked, limit: rawLimit, ...filters } = body;
  const limit = Math.max(1, Math.min(500, Number(rawLimit) || 100));
  const hash = queryHash(filters);
  // Where the walk resumes: the upstream cursor of the page, and how far into it.
  let upstreamCursor: string | null = null;
  let skip = 0;
  if (asked !== undefined && asked !== null && asked !== "") {
    const rows = await sql()`
      select upstream_cursor, skip, query_hash from pyn_cursor where id = ${Number(asked) || 0} and key_id = ${keyId}
    `;
    const r = rows[0];
    if (!r) throw new PynError(400, "invalid_cursor", "Unknown or expired cursor.");
    if (r.query_hash !== hash) throw new PynError(400, "invalid_cursor", "The cursor belongs to another query.");
    upstreamCursor = r.upstream_cursor || null;
    skip = Number(r.skip) || 0;
  }
  if (!allowed.size) return { bookings: [], cursor: null, hasMore: false, seen: 0 };

  const out: Raw[] = [];
  let seen = 0;
  const save = async (c: string | null, s: number) => {
    const rows = await sql()`
      insert into pyn_cursor (key_id, query_hash, upstream_cursor, skip)
      values (${keyId}, ${hash}, ${c ?? ""}, ${s}) returning id
    `;
    return Number(rows[0].id);
  };
  for (let n = 0; ; n++) {
    const data = await call("/api-client/reservation/find/", {
      ...filters,
      ...(upstreamCursor !== null ? { cursor: Number(upstreamCursor) } : {}),
      limit: PAGE,
    });
    const page = Array.isArray(data.bookings) ? (data.bookings as Raw[]) : [];
    const more = data.has_more === true;
    const next = data.cursor === null || data.cursor === undefined ? null : str(data.cursor);
    seen += Math.max(0, page.length - skip);
    for (let i = skip; i < page.length; i++) {
      if (!allowed.has(str(page[i].room?.id))) continue;
      out.push(page[i]);
      if (out.length === limit) {
        // Stopped inside this page: resume at the next row of it.
        if (i + 1 < page.length) return { bookings: out, cursor: await save(upstreamCursor, i + 1), hasMore: true, seen };
        if (more && next !== null && next !== upstreamCursor) return { bookings: out, cursor: await save(next, 0), hasMore: true, seen };
        return { bookings: out, cursor: null, hasMore: false, seen };
      }
    }
    if (!more || next === null || next === upstreamCursor) return { bookings: out, cursor: null, hasMore: false, seen };
    upstreamCursor = next;
    skip = 0;
    if (n + 1 >= MAX_UPSTREAM_PAGES || Date.now() - started > BUDGET_MS) {
      // A short page with has_more is allowed by PynBooking's own contract:
      // the client asks again from the cursor.
      return { bookings: out, cursor: await save(upstreamCursor, 0), hasMore: true, seen };
    }
  }
}
