import "server-only";
import { sql, ensureMigrated } from "./db";
import { getUpstream, parseJson, upstreamGet } from "./upstream";

/**
 * The account's properties as last read from the PMS, so the admin can tick
 * them without a PMS call on every page. A property gone from the PMS is kept,
 * marked inactive (a key may still name it).
 */
export interface Property {
  id: string;
  name: string;
  address: string;
  active: boolean;
  fetchedAt: string;
}

export async function listProperties(upstreamId: string): Promise<Property[]> {
  await ensureMigrated();
  const rows = await sql()`select * from upstream_property where upstream_id = ${upstreamId} order by active desc, name`;
  return rows.map((r) => ({
    id: r.property_id,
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
  const found: Array<{ id: string; name: string; address: string }> = [];
  if (u.pms === "guesty") {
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
  await ensureMigrated();
  await sql().begin(async (tx) => {
    await tx`update upstream_property set active = false where upstream_id = ${upstreamId}`;
    for (const f of found) {
      if (!f.id) continue;
      await tx`insert into upstream_property (upstream_id, property_id, name, address, active, fetched_at)
        values (${upstreamId}, ${f.id}, ${f.name}, ${f.address}, true, now())
        on conflict (upstream_id, property_id) do update set name = excluded.name, address = excluded.address,
          active = true, fetched_at = now()`;
    }
  });
  return { count: found.length };
}
