import { redirect } from "next/navigation";
import { adminConfigured, checkCredentials, sessionUser, startSession } from "@/lib/session";

export const dynamic = "force-dynamic";

async function login(formData: FormData) {
  "use server";
  const user = String(formData.get("user") ?? "");
  const password = String(formData.get("password") ?? "");
  if (!checkCredentials(user, password)) redirect("/login?error=1");
  startSession(user);
  redirect("/admin");
}

export default function LoginPage({ searchParams }: { searchParams: { error?: string } }) {
  if (sessionUser()) redirect("/admin");
  return (
    <main style={{ maxWidth: 380, paddingTop: 80 }}>
      <form action={login} className="card" style={{ display: "grid", gap: 12 }}>
        <h1>PMS Middleware</h1>
        <p className="muted" style={{ margin: 0 }}>Autentificare administrator</p>
        {!adminConfigured() ? (
          <div className="notice gold">
            Setați în Vercel variabilele <code>ADMIN_USER</code>, <code>ADMIN_PASSWORD</code> și <code>SESSION_SECRET</code> (minim 16
            caractere), apoi redeployați.
          </div>
        ) : null}
        {searchParams.error ? <div className="notice bad">Utilizator sau parolă greșită.</div> : null}
        <label className="f">
          Utilizator
          <input name="user" autoComplete="username" placeholder="ex. admin" required />
        </label>
        <label className="f">
          Parolă
          <input name="password" type="password" autoComplete="current-password" placeholder="••••••••" required />
        </label>
        <button type="submit" className="primary">Intră</button>
      </form>
    </main>
  );
}
