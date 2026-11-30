"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { PropertyPicker, type PickerProperty } from "./PropertyPicker";
import { SecretOnce } from "./SecretOnce";
import type { SecretResult } from "@/app/admin/actions";

export function KeyCreator({
  upstreamId,
  properties,
  urls,
  create,
  initialOpen,
}: {
  initialOpen: boolean;
  upstreamId: string;
  properties: PickerProperty[];
  urls: { apiBaseUrl: string; tokenUrl: string };
  create: (upstreamId: string, label: string, allowed: string[]) => Promise<SecretResult>;
}) {
  const router = useRouter();
  const [label, setLabel] = useState("");
  const [allowed, setAllowed] = useState<Set<string>>(new Set());
  const [busy, start] = useTransition();
  const [result, setResult] = useState<SecretResult | null>(null);
  const [open, setOpen] = useState(initialOpen);
  const secretBox = result?.ok ? <SecretOnce clientId={result.clientId} secret={result.secret} {...urls} /> : null;
  if (!open)
    return (
      <div style={{ display: "grid", gap: 12 }}>
        {secretBox}
        <div>
          <button type="button" className="link" style={{ fontWeight: 600 }} onClick={() => (setOpen(true), setResult(null))}>
            + Generează o cheie nouă
          </button>
        </div>
      </div>
    );
  return (
    <div style={{ display: "grid", gap: 12 }}>
      {secretBox}
      {result && !result.ok ? <div className="notice bad">{result.error}</div> : null}
      <label className="f" style={{ maxWidth: 360 }}>
        Numele cheii
        <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="ex. HubOS - Hub Alpha" />
      </label>
      <PropertyPicker properties={properties} value={allowed} onChange={setAllowed} />
      <div className="row" style={{ alignItems: "center" }}>
        <button
          type="button"
          className="primary"
          disabled={busy}
          onClick={() =>
            start(async () => {
              const r = await create(upstreamId, label, [...allowed]);
              setResult(r);
              if (r.ok) {
                setLabel("");
                setAllowed(new Set());
                setOpen(false);
                router.refresh();
              }
            })
          }
        >
          {busy ? "Se generează…" : `Generează cheia (${allowed.size} proprietăți)`}
        </button>
        {!allowed.size ? <span className="faint">O cheie fără proprietăți bifate nu vede nimic.</span> : null}
      </div>
    </div>
  );
}
