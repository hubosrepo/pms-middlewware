"use client";

import { useState, useTransition } from "react";
import { PropertyPicker, type PickerProperty } from "./PropertyPicker";

export function AllowedEditor({
  keyId,
  properties,
  initial,
  save,
}: {
  keyId: string;
  properties: PickerProperty[];
  initial: string[];
  save: (keyId: string, allowed: string[]) => Promise<{ ok: true; count: number } | { ok: false; error: string }>;
}) {
  const [allowed, setAllowed] = useState(new Set(initial));
  const [busy, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const dirty = allowed.size !== initial.length || initial.some((id) => !allowed.has(id));
  return (
    <div style={{ display: "grid", gap: 12 }}>
      <PropertyPicker properties={properties} value={allowed} onChange={(n) => (setAllowed(n), setMsg(null))} />
      <div className="row" style={{ alignItems: "center" }}>
        <button
          type="button"
          className="primary"
          disabled={busy || !dirty}
          onClick={() =>
            start(async () => {
              const r = await save(keyId, [...allowed]);
              setMsg(r.ok ? { ok: true, text: `Salvat - cheia vede ${r.count} proprietăți.` } : { ok: false, text: r.error });
            })
          }
        >
          {busy ? "Se salvează…" : "Salvează proprietățile"}
        </button>
        {msg ? <span style={{ color: msg.ok ? "var(--ok)" : "var(--danger)" }}>{msg.ok ? "✓ " : ""}{msg.text}</span> : dirty ? <span className="faint">Modificări nesalvate</span> : null}
      </div>
    </div>
  );
}
