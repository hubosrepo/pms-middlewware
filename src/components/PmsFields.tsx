"use client";

import { useState } from "react";
import type { Pms } from "@/lib/pms";

type Defaults = Record<Pms, { label: string; apiBaseUrl: string; tokenUrl: string; idLabel: string; secretLabel: string }>;

/** The PMS, its credential pair (named as that PMS names it), and optional URL overrides. */
export function PmsFields({ pmsList, defaults, fixed }: { pmsList: Pms[]; defaults: Defaults; fixed?: Pms }) {
  const [pms, setPms] = useState<Pms>(fixed ?? pmsList[0]);
  const d = defaults[pms];
  return (
    <>
      <div className="grid2">
        {fixed ? null : (
          <label className="f">
            PMS
            <select name="pms" value={pms} onChange={(e) => setPms(e.target.value as Pms)}>
              {pmsList.map((p) => (
                <option key={p} value={p}>
                  {defaults[p].label}
                </option>
              ))}
            </select>
          </label>
        )}
        {/* Rentzz has one credential, the key: its tenant is read from it. */}
        {pms === "rentzz" ? null : (
          <label className="f">
            {d.idLabel}
            <input name="clientId" placeholder={pms === "guesty" ? "ex. 0oa1b2c3d4…" : pms === "hostaway" ? "ex. 12345" : "ex. client_abc123"} required />
          </label>
        )}
        <label className="f">
          {d.secretLabel}
          <input name="secret" type="password" placeholder={pms === "rentzz" ? "tenant_…" : "••••••••"} required autoComplete="off" />
        </label>
      </div>
      <details>
        <summary className="faint" style={{ cursor: "pointer" }}>Adrese API (opțional - implicit cele ale {d.label})</summary>
        <div className="grid2 mt">
          <label className="f">
            Base URL
            <input name="apiBaseUrl" placeholder={d.apiBaseUrl} />
          </label>
          {d.tokenUrl ? (
            <label className="f">
              Token URL
              <input name="tokenUrl" placeholder={d.tokenUrl} />
            </label>
          ) : null}
        </div>
      </details>
    </>
  );
}
