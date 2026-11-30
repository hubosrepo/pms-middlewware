import Link from "next/link";
import { listUpstreams } from "@/lib/upstream";
import { listKeys } from "@/lib/keys";
import { PMS_DEFAULTS, PMS_LIST } from "@/lib/pms";
import { addUpstreamAction } from "./actions";
import { PmsFields } from "@/components/PmsFields";

export const dynamic = "force-dynamic";

export default async function AdminHome({ searchParams }: { searchParams: { error?: string } }) {
  const [accounts, keys] = await Promise.all([listUpstreams(), listKeys()]);
  return (
    <>
      <div>
        <h1>Conturi PMS</h1>
        <p className="muted" style={{ margin: 0 }}>
          Contul real al managerului (cheia API originală), și cheile filtrate pe proprietăți date mai departe către HubOS.
        </p>
      </div>
      {searchParams.error ? <div className="notice bad">{searchParams.error}</div> : null}
      <section className="card">
        {accounts.length ? (
          <table>
            <thead>
              <tr>
                <th>Cont</th>
                <th>PMS</th>
                <th>ID client</th>
                <th>Chei</th>
                <th>Stare</th>
              </tr>
            </thead>
            <tbody>
              {accounts.map((a) => {
                const ks = keys.filter((k) => k.upstreamId === a.id);
                return (
                  <tr key={a.id}>
                    <td>
                      <Link href={`/admin/accounts/${a.id}`}>{a.name}</Link>
                    </td>
                    <td>{PMS_DEFAULTS[a.pms].label}</td>
                    <td className="mono">{a.clientId}</td>
                    <td>{ks.filter((k) => !k.revokedAt).length} active</td>
                    <td>{a.lastError ? <span className="badge bad">Eroare</span> : <span className="badge ok">OK</span>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : (
          <p className="muted" style={{ margin: 0 }}>Niciun cont încă. Adăugați primul mai jos.</p>
        )}
      </section>
      <section className="card">
        <h2>+ Adaugă un cont PMS</h2>
        <p className="faint">Cheia originală primită de la PMS. Secretul se păstrează criptat și nu mai este afișat.</p>
        <form action={addUpstreamAction} className="mt" style={{ display: "grid", gap: 12 }}>
          <div className="grid2">
            <label className="f">
              Nume
              <input name="name" placeholder="ex. Contul Guesty al managerului X" required />
            </label>
          </div>
          <PmsFields pmsList={PMS_LIST} defaults={PMS_DEFAULTS} />
          <div>
            <button type="submit" className="primary">Adaugă contul</button>
          </div>
        </form>
      </section>
    </>
  );
}
