import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { hmac, safeEqual } from "./crypto";
import { requestOrigin } from "./origin";

/**
 * The admin signs in with ADMIN_USER / ADMIN_PASSWORD (Vercel environment
 * variables); the session is a signed cookie of 12 hours.
 */
const COOKIE = "mw_session";
const TTL_MS = 12 * 3600_000;

export function adminConfigured(): boolean {
  return !!process.env.ADMIN_USER && !!process.env.ADMIN_PASSWORD && (process.env.SESSION_SECRET ?? "").length >= 16;
}

export function checkCredentials(user: string, password: string): boolean {
  if (!adminConfigured()) return false;
  // Both compared, always, so the time says nothing about which one was wrong.
  const u = safeEqual(user, process.env.ADMIN_USER ?? "");
  const p = safeEqual(password, process.env.ADMIN_PASSWORD ?? "");
  return u && p;
}

export function startSession(user: string): void {
  const payload = Buffer.from(JSON.stringify({ u: user, e: Date.now() + TTL_MS })).toString("base64url");
  cookies().set(COOKIE, `${payload}.${hmac(payload)}`, {
    httpOnly: true,
    secure: requestOrigin().startsWith("https:"),
    sameSite: "lax",
    path: "/",
    maxAge: TTL_MS / 1000,
  });
}

export function endSession(): void {
  cookies().delete(COOKIE);
}

export function sessionUser(): string | null {
  const raw = cookies().get(COOKIE)?.value;
  if (!raw || !adminConfigured()) return null;
  const [payload, sig] = raw.split(".");
  if (!payload || !sig || !safeEqual(sig, hmac(payload))) return null;
  try {
    const { u, e } = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { u: string; e: number };
    if (typeof e !== "number" || e < Date.now() || u !== process.env.ADMIN_USER) return null;
    return u;
  } catch {
    return null;
  }
}

/** Every admin page and action starts here. */
export function requireAdmin(): string {
  const u = sessionUser();
  if (!u) redirect("/login");
  return u;
}
