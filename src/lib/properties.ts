import "server-only";
import { sql, ensureMigrated } from "./db";
import { getUpstream, parseJson, upstreamGet, upstreamPost } from "./upstream";
import { getJson, setJson, redisStorage } from "./redis";

/** Redis: an account's whole property list is one value. */
const propsKey = (upstreamId: string) => `mw:props:${upstreamId}`;
const sortProps = (ps: Property[]) =>
  ps.sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name));

/**
 * The account's properties as last read from the PMS, so the admin can tick
 * them without a PMS call on every page. A property gone from the PMS is kept,
 * marked inactive (a key may still name it).
 */
export interface Property {
  id: string;
  /** The property (hotel) a PynBooking room belongs to; '' for the others. */
  parentId: string;
  name: string;
  address: string;
  active: boolean;
  fetchedAt: string;
}

export async function listProperties(upstreamId: string): Promise<Property[]> {
  if (redisStorage()) return sortProps((await getJson<Property[]>(propsKey(upstreamId))) ?? []);
  await ensureMigrated();
  const rows = await sql()`select * from upstream_property where upstream_id = ${upstreamId} order by active desc, name`;
  return rows.map((r) => ({
    id: r.property_id,
    parentId: r.parent_id ?? "",
    name: r.name,
    address: r.address,
    active: r.active,
    fetchedAt: new Date(r.fetched_at).toISOString(),
  }));
}

const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));

/** Read every property of the account from the PMS and keep the list. */
export async function refreshProperties(upstreamId: string): Promise<{ count: number }> {
  const u = await getUpstream(upstreamId);
  if (!u) throw new Error("Unknown account.");
  const found: Array<{ id: string; name: string; address: string; parent?: string }> = [];
  if (u.pms === "pynbooking") {
    // One call lists every room; a room's property is its "parent".
    const res = await upstreamPost(u, "/api-client/room/list/", {});
    const env = parseJson(res.text) as { status?: string; data?: { items?: unknown[] } } | null;
    if (res.status >= 400 || env?.status === "error") throw new Error(`PynBooking ${res.status}: ${res.text.slice(0, 300)}`);
    for (const r of (env?.data?.items ?? []) as Array<Record<string, any>>)
      found.push({
        id: str(r.id),
        name: str(r.name) || str(r.id),
        address: [str(r.property?.name), str(r.room_type?.name)].filter(Boolean).join(" · "),
        parent: str(r.property?.id),
      });
  } else if (u.pms === "rentzz") {
    for (let skip = 0; skip < 20_000; skip += 200) {
      const p = new URLSearchParams({ $orderby: "propertyId", $top: "200", $skip: String(skip) });
      const res = await upstreamGet(u, "properties", p);
      if (res.status >= 400) throw new Error(`Rentzz ${res.status}: ${res.text.slice(0, 300)}`);
      const j = parseJson(res.text) as unknown;
      const rows = (Array.isArray(j) ? j : ((j as { value?: unknown[] } | null)?.value ?? [])) as Array<Record<string, any>>;
      for (const p of rows)
        found.push({
          id: str(p.propertyId ?? p.id),
          name: str(p.name) || str(p.propertyId),
          address: [str(p.street), str(p.streetNumber)].filter(Boolean).join(" ") + (p.isArchived ? " · arhivată" : ""),
        });
      if (rows.length < 200) break;
    }
  } else if (u.pms === "guesty") {
    let after = "";
    for (let page = 0; page < 200; page++) {
      const p = new URLSearchParams({ limit: "100", sort: "_id", fields: "_id nickname title address.full" });
      p.set("filters", after ? JSON.stringify([{ operator: "$gt", field: "_id", value: after }]) : "[]");
      const res = await upstreamGet(u, "listings", p);
      if (res.status >= 400) throw new Error(`Guesty ${res.status}: ${res.text.slice(0, 300)}`);
      const rows = ((parseJson(res.text) as { results?: unknown[] } | null)?.results ?? []) as Array<Record<string, any>>;
      for (const l of rows) found.push({ id: str(l._id), name: str(l.nickname || l.title), address: str(l.address?.full) });
      if (rows.length < 100) break;
      after = str(rows[rows.length - 1]._id);
    }
  } else {
    for (let offset = 0; offset < 100_000; offset += 100) {
      const p = new URLSearchParams({ limit: "100", offset: String(offset) });
      const res = await upstreamGet(u, "listings", p);
      if (res.status >= 400) throw new Error(`Hostaway ${res.status}: ${res.text.slice(0, 300)}`);
      const rows = ((parseJson(res.text) as { result?: unknown[] } | null)?.result ?? []) as Array<Record<string, any>>;
      for (const l of rows)
        found.push({
          id: str(l.id),
          name: str(l.internalListingName || l.name),
          address: str(l.address || [l.street, l.city].filter(Boolean).join(", ")),
        });
      if (rows.length < 100) break;
    }
  }
  if (redisStorage()) {
    const now = new Date().toISOString();
    const byId = new Map(((await getJson<Property[]>(propsKey(upstreamId))) ?? []).map((p) => [p.id, { ...p, active: false }]));
    for (const f of found) {
      if (!f.id) continue;
      byId.set(f.id, { id: f.id, parentId: f.parent ?? "", name: f.name, address: f.address, active: true, fetchedAt: now });
    }
    await setJson(propsKey(upstreamId), sortProps(Array.from(byId.values())));
    return { count: found.length };
  }
  await ensureMigrated();
  await sql().begin(async (tx) => {
    await tx`update upstream_property set active = false where upstream_id = ${upstreamId}`;
    for (const f of found) {
      if (!f.id) continue;
      await tx`insert into upstream_property (upstream_id, property_id, name, address, parent_id, active, fetched_at)
        values (${upstreamId}, ${f.id}, ${f.name}, ${f.address}, ${f.parent ?? ""}, true, now())
        on conflict (upstream_id, property_id) do update set name = excluded.name, address = excluded.address,
          parent_id = excluded.parent_id, active = true, fetched_at = now()`;
    }
  });
  return { count: found.length };
}
