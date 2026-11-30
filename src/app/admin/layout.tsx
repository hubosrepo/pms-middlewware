import Link from "next/link";
import { redirect } from "next/navigation";
import { endSession, requireAdmin } from "@/lib/session";
import { redisStorage } from "@/lib/redis";

export const dynamic = "force-dynamic";

async function logout() {
  "use server";
  endSession();
  redirect("/login");
}

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  const user = requireAdmin();
  return (
    <>
      <header className="top">
        <div className="in">
          <Link href="/admin" className="brand">PMS Middleware</Link>
          <span className="sp" />
          <span className="faint" title="Unde își păstrează middleware-ul datele">
            {redisStorage() ? "Upstash Redis" : "Postgres"}
          </span>
          <span className="faint">{user}</span>
          <form action={logout}>
            <button type="submit" className="link">Ieșire</button>
          </form>
        </div>
      </header>
      <main>{children}</main>
    </>
  );
}
