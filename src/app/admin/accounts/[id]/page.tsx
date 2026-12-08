import Link from "next/link";
import { notFound } from "next/navigation";
import { getUpstream } from "@/lib/upstream";
import { listProperties } from "@/lib/properties";
import { listKeys } from "@/lib/keys";
import { PMS_DEFAULTS, middlewareUrls } from "@/lib/pms";
import { requestOrigin } from "@/lib/origin";
import { KeyCreator } from "@/components/KeyCreator";
import { CopyText } from "@/components/CopyText";
import { when } from "@/lib/when";
import { createKeyAction, deleteUpstreamAction, refreshPropertiesAction, testUpstreamAction, updateUpstreamAction } from "../../actions";

export const dynamic = "force-dynamic";
export const maxDuration = 60;


export default async function AccountPage({
  params,
  searchParams,
}: {
  params: { id: string };
  searchParams: { error?: string; saved?: string; test?: string; loaded?: string; added?: string };
}) {
  const u = await getUpstream(params.id);
  if (!u) notFound();
  const [properties, keys] = await Promise.all([listProperties(u.id), listKeys(u.id)]);
  const d = PMS_DEFAULTS[u.pms];
  const urls = middlewareUrls(requestOrigin(), u.pms);
  const lastRead = properties.reduce((m, p) => (p.fetchedAt > m ? p.fetchedAt : m), "");
  return (
    <>
      <div>
        <Link href="/admin" className="faint">← Conturi</Link>
        <h1>{u.name}</h1>
        <p className="muted" style={{ margin: 0 }}>
          {d.label} · {d.idLabel} <span className="mono">{u.clientId}</span>
        </p>
      </div>
      {searchParams.error ? <div className="notice bad">{searchParams.error}</div> : null}
      {searchParams.test ? <div className="notice ok">✓ {searchParams.test}</div> : null}
      {searchParams.saved ? <div className="notice ok">✓ Salvat.</div> : null}
      {searchParams.loaded ? <div className="notice ok">✓ Citite {searchParams.loaded} proprietăți din {d.label}.</div> : null}
      {searchParams.added ? <div className="notice ok">✓ Contul a fost adăugat. Citiți proprietățile, apoi generați o cheie.</div> : null}
      {u.lastError ? <div className="notice gold">Ultima eroare a contului: {u.lastError}</div> : null}

      <section className="card">
        <h2>Ce se pune în HubOS</h2>
        <p className="faint">
          {urls.tokenUrl
            ? `În HubOS, pe pagina integrării ${d.label}, cardul Conexiune: alegeți „Prin middleware” și lipiți aceste adrese, apoi Client ID-ul și secretul unei chei de mai jos.`
            : `În HubOS, pe pagina integrării ${d.label}, cardul Conexiune: alegeți „Prin middleware” și lipiți această adresă, apoi cheia API (X-API-KEY) a unei chei de mai jos.`}
        </p>
        <div style={{ display: "grid", gap: 6 }}>
          <div>
            Base URL: <CopyText value={urls.apiBaseUrl} />
          </div>
          {urls.tokenUrl ? (
            <div>
              Token URL: <CopyText value={urls.tokenUrl} />
            </div>
          ) : null}
        </div>
      </section>

      <section className="card" id="properties">
        <div className="row" style={{ justifyContent: "space-between", alignItems: "baseline" }}>
          <div>
            <h2>Proprietățile contului</h2>
            <p className="faint" style={{ margin: 0 }}>
              {properties.filter((p) => p.active).length} în PMS{lastRead ? ` · citite ${when(lastRead)}` : " · încă necitite"}
            </p>
          </div>
          <div className="row">
            <form action={testUpstreamAction}>
              <input type="hidden" name="id" value={u.id} />
              <button type="submit" className="secondary">Testează conexiunea</button>
            </form>
            <form action={refreshPropertiesAction}>
              <input type="hidden" name="id" value={u.id} />
              <button type="submit" className="primary">Citește proprietățile din PMS</button>
            </form>
          </div>
        </div>
      </section>

      <section className="card" id="keys">
        <h2>Chei API</h2>
        <p className="faint">Fiecare cheie vede doar proprietățile bifate pentru ea: unitățile, rezervările, proprietarii și blocările lor.</p>
        {keys.length ? (
          <table className="mt">
            <thead>
              <tr>
                <th>Cheie</th>
                <th>Client ID</th>
                <th>Proprietăți</th>
                <th>Folosită</th>
                <th>Stare</th>
              </tr>
            </thead>
            <tbody>
              {keys.map((k) => (
                <tr key={k.id}>
                  <td>
                    <Link href={`/admin/keys/${k.id}`}>{k.label}</Link>
                  </td>
                  <td className="mono">{k.clientId}</td>
                  <td>{k.allowed.length}</td>
                  <td>{when(k.lastUsedAt)}</td>
                  <td>{k.revokedAt ? <span className="badge bad">Revocată</span> : <span className="badge ok">Activă</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
        <div className="mt">
          <KeyCreator upstreamId={u.id} properties={properties} urls={urls} create={createKeyAction} initialOpen={!keys.length} />
        </div>
      </section>

      <section className="card">
        <details>
          <summary style={{ cursor: "pointer", fontWeight: 600 }}>Setările contului</summary>
          <form action={updateUpstreamAction} className="mt" style={{ display: "grid", gap: 12 }}>
            <input type="hidden" name="id" value={u.id} />
            <div className="grid2">
              <label className="f">
                Nume
                <input name="name" defaultValue={u.name} placeholder="ex. Contul Guesty al managerului X" required />
              </label>
              <label className="f">
                {d.idLabel}
                <input name="clientId" defaultValue={u.clientId} placeholder="ex. 0oa1b2c3d4…" required />
              </label>
              <label className="f">
                {d.secretLabel}
                <input name="secret" type="password" placeholder="Gol = neschimbat" autoComplete="off" />
              </label>
              <label className="f">
                Base URL
                <input name="apiBaseUrl" defaultValue={u.apiBaseUrl === d.apiBaseUrl ? "" : u.apiBaseUrl} placeholder={d.apiBaseUrl} />
              </label>
              <label className="f">
                Token URL
                <input name="tokenUrl" defaultValue={u.tokenUrl === d.tokenUrl ? "" : u.tokenUrl} placeholder={d.tokenUrl} />
              </label>
            </div>
            <div className="row" style={{ justifyContent: "space-between" }}>
              <button type="submit" className="primary">Salvează</button>
            </div>
          </form>
          <form action={deleteUpstreamAction} className="mt">
            <input type="hidden" name="id" value={u.id} />
            <button type="submit" className="danger">Șterge contul (cheile lui sunt revocate)</button>
          </form>
        </details>
      </section>
    </>
  );
}
