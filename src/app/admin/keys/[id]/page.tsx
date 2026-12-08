import Link from "next/link";
import { notFound } from "next/navigation";
import { getKey } from "@/lib/keys";
import { getUpstream } from "@/lib/upstream";
import { listProperties } from "@/lib/properties";
import { listLog } from "@/lib/log";
import { PMS_DEFAULTS, middlewareUrls } from "@/lib/pms";
import { requestOrigin } from "@/lib/origin";
import { CopyText } from "@/components/CopyText";
import { when } from "@/lib/when";
import { AllowedEditor } from "@/components/AllowedEditor";
import { RotateSecret } from "@/components/RotateSecret";
import { deleteKeyAction, renameKeyAction, revokeKeyAction, rotateSecretAction, saveAllowedAction } from "../../actions";

export const dynamic = "force-dynamic";


export default async function KeyPage({ params, searchParams }: { params: { id: string }; searchParams: { saved?: string } }) {
  const key = await getKey(params.id);
  if (!key) notFound();
  const u = await getUpstream(key.upstreamId);
  const [properties, log] = await Promise.all([u ? listProperties(u.id) : [], listLog(key.id)]);
  const urls = u ? middlewareUrls(requestOrigin(), u.pms) : { apiBaseUrl: "", tokenUrl: "" };
  return (
    <>
      <div>
        {u ? <Link href={`/admin/accounts/${u.id}#keys`} className="faint">← {u.name}</Link> : null}
        <h1>
          {key.label} {key.revokedAt ? <span className="badge bad">Revocată</span> : <span className="badge ok">Activă</span>}
        </h1>
        <p className="muted" style={{ margin: 0 }}>
          {u ? PMS_DEFAULTS[u.pms].label : "Cont șters"} · creată {when(key.createdAt)} · folosită ultima dată {when(key.lastUsedAt)}
        </p>
      </div>
      {searchParams.saved ? <div className="notice ok">✓ Salvat.</div> : null}

      <section className="card">
        <h2>Datele de conectare</h2>
        <div style={{ display: "grid", gap: 6 }} className="mt">
          <div>
            Client ID: <CopyText value={key.clientId} />
          </div>
          <div>
            Base URL: <CopyText value={urls.apiBaseUrl} />
          </div>
          {urls.tokenUrl ? (
            <div>
              Token URL: <CopyText value={urls.tokenUrl} />
            </div>
          ) : (
            <div className="faint">
              Cheia API (X-API-KEY) este Client ID-ul, un punct și secretul: <span className="mono">{key.clientId}.…</span>
            </div>
          )}
          <div className="faint">Secretul a fost afișat o singură dată, la generare. Dacă s-a pierdut, generați unul nou.</div>
        </div>
        <div className="mt">
          <RotateSecret keyId={key.id} urls={urls} rotate={rotateSecretAction} />
        </div>
      </section>

      <section className="card">
        <h2>Proprietățile pe care le vede cheia</h2>
        <p className="faint">O schimbare se aplică de la următoarea cerere a clientului.</p>
        <AllowedEditor keyId={key.id} properties={properties} initial={key.allowed} save={saveAllowedAction} />
      </section>

      <section className="card">
        <h2>Ultimele cereri</h2>
        {log.length ? (
          <table className="mt">
            <thead>
              <tr>
                <th>Când</th>
                <th>Cerere</th>
                <th>Răspuns</th>
                <th>Rânduri (PMS → cheie)</th>
                <th>Apeluri PMS</th>
                <th>ms</th>
              </tr>
            </thead>
            <tbody>
              {log.map((l) => (
                <tr key={l.id}>
                  <td style={{ whiteSpace: "nowrap" }}>{when(l.at)}</td>
                  <td className="mono" style={{ wordBreak: "break-all" }}>
                    {l.path}
                    {l.error ? <div style={{ color: "var(--danger)" }}>{l.error}</div> : null}
                  </td>
                  <td>
                    <span className={`badge ${l.status < 400 ? "ok" : "bad"}`}>{l.status}</span>
                  </td>
                  <td>{l.rowsIn ?? "-"} → {l.rowsOut ?? "-"}</td>
                  <td>{l.upstreamCalls}</td>
                  <td>{l.ms}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="faint">Nicio cerere încă.</p>
        )}
      </section>

      <section className="card">
        <details>
          <summary style={{ cursor: "pointer", fontWeight: 600 }}>Setările cheii</summary>
          <form action={renameKeyAction} className="row mt">
            <input type="hidden" name="id" value={key.id} />
            <label className="f" style={{ width: 320 }}>
              Numele cheii
              <input name="label" defaultValue={key.label} placeholder="ex. HubOS - Hub Alpha" />
            </label>
            <button type="submit" className="primary" style={{ marginTop: 22 }}>Salvează</button>
          </form>
          <div className="row mt">
            <form action={revokeKeyAction}>
              <input type="hidden" name="id" value={key.id} />
              <input type="hidden" name="revoke" value={key.revokedAt ? "0" : "1"} />
              <button type="submit" className={key.revokedAt ? "secondary" : "danger"}>
                {key.revokedAt ? "Reactivează cheia" : "Revocă cheia (oprește imediat accesul)"}
              </button>
            </form>
            <form action={deleteKeyAction}>
              <input type="hidden" name="id" value={key.id} />
              <input type="hidden" name="upstreamId" value={key.upstreamId} />
              <button type="submit" className="danger">Șterge cheia</button>
            </form>
          </div>
        </details>
      </section>
    </>
  );
}
