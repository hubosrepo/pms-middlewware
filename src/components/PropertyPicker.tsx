"use client";

import { useMemo, useState } from "react";

export interface PickerProperty {
  id: string;
  name: string;
  address: string;
  active: boolean;
}

const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** The account's properties to tick, with a search and "tick what is shown". */
export function PropertyPicker({
  properties,
  value,
  onChange,
}: {
  properties: PickerProperty[];
  value: Set<string>;
  onChange: (next: Set<string>) => void;
}) {
  const [q, setQ] = useState("");
  const [onlyTicked, setOnlyTicked] = useState(false);
  // A key may name an id no longer listed (removed from the PMS): still shown, so it can be unticked.
  const all = useMemo(() => {
    const known = new Set(properties.map((p) => p.id));
    return [...properties, ...[...value].filter((id) => !known.has(id)).map((id) => ({ id, name: "(nu mai e în listă)", address: "", active: false }))];
  }, [properties, value]);
  const shown = all.filter((p) => {
    if (onlyTicked && !value.has(p.id)) return false;
    const words = fold(q).split(/\s+/).filter(Boolean);
    const hay = fold(`${p.name} ${p.address} ${p.id}`);
    return words.every((w) => hay.includes(w));
  });
  const set = (ids: string[], on: boolean) => {
    const next = new Set(value);
    for (const id of ids) on ? next.add(id) : next.delete(id);
    onChange(next);
  };
  return (
    <div style={{ display: "grid", gap: 8 }}>
      <div className="row" style={{ alignItems: "center" }}>
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Caută după nume, adresă sau ID" style={{ maxWidth: 320 }} />
        <button type="button" className="link" onClick={() => set(shown.map((p) => p.id), true)}>
          Bifează ce se vede ({shown.length})
        </button>
        <button type="button" className="link" onClick={() => set(shown.map((p) => p.id), false)}>
          Debifează ce se vede
        </button>
        <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13 }}>
          <input type="checkbox" checked={onlyTicked} onChange={(e) => setOnlyTicked(e.target.checked)} /> Doar cele bifate
        </label>
        <span className="faint">
          {value.size} bifate din {properties.length}
        </span>
      </div>
      <div className="list">
        {shown.length ? (
          shown.map((p) => (
            <label key={p.id}>
              <input type="checkbox" checked={value.has(p.id)} onChange={(e) => set([p.id], e.target.checked)} />
              <span>
                <strong>{p.name || p.id}</strong> {!p.active ? <span className="badge gold">nu mai e în PMS</span> : null}
                <br />
                <span className="faint">
                  {p.address ? `${p.address} · ` : ""}
                  <span className="mono">{p.id}</span>
                </span>
              </span>
            </label>
          ))
        ) : (
          <p className="faint" style={{ padding: 10, margin: 0 }}>
            {properties.length ? "Nicio proprietate nu se potrivește." : "Încă nu au fost citite proprietățile contului - apăsați „Citește proprietățile din PMS”."}
          </p>
        )}
      </div>
    </div>
  );
}
