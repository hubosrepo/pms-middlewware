"use client";

import { useState, useTransition } from "react";
import { SecretOnce } from "./SecretOnce";
import type { SecretResult } from "@/app/admin/actions";

export function RotateSecret({ keyId, urls, rotate }: { keyId: string; urls: { apiBaseUrl: string; tokenUrl: string }; rotate: (id: string) => Promise<SecretResult> }) {
  const [busy, start] = useTransition();
  const [secret, setSecret] = useState("");
  return (
    <div style={{ display: "grid", gap: 8 }}>
      {secret ? <SecretOnce secret={secret} {...urls} /> : null}
      <div>
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={() => {
            if (!window.confirm("Generați un secret nou? Cel vechi și token-urile emise cu el nu mai funcționează.")) return;
            start(async () => {
              const r = await rotate(keyId);
              if (r.ok) setSecret(r.secret);
            });
          }}
        >
          {busy ? "Se generează…" : "Generează un secret nou"}
        </button>
      </div>
    </div>
  );
}
