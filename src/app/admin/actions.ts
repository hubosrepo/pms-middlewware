"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/session";
import { randomId } from "@/lib/crypto";
import { isPms, rentzzTenantOf, usesStaticKey } from "@/lib/pms";
import { deleteUpstream, getUpstream, parseJson, saveUpstream, upstreamGet, upstreamPost, upstreamToken } from "@/lib/upstream";
import { refreshProperties } from "@/lib/properties";
import { createKey, deleteKey, getKey, renameKey, rotateSecret, setKeyAllowed, setRevoked } from "@/lib/keys";

const text = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const httpsOrBlank = (v: string) => {
  // https only - http just for a local test server.
  if (v && !/^(https:\/\/|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/)[^\s]*$/.test(v)) throw new Error("Adresele trebuie să înceapă cu https://");
  return v.replace(/\/+$/, "");
};

export async function addUpstreamAction(f: FormData) {
  requireAdmin();
  const pms = text(f, "pms");
  const id = randomId("acc");
  try {
    if (!isPms(pms)) throw new Error("Alegeți PMS-ul.");
    // Rentzz has one credential, the key: its tenant is the account's id.
    const clientId = usesStaticKey(pms) ? text(f, "clientId") || rentzzTenantOf(text(f, "secret")) : text(f, "clientId");
    if (!text(f, "name") || !clientId || !text(f, "secret")) throw new Error("Numele, ID-ul și secretul sunt obligatorii.");
    await saveUpstream({
      id,
      isNew: true,
      name: text(f, "name"),
      pms,
      clientId,
      secret: text(f, "secret"),
      apiBaseUrl: httpsOrBlank(text(f, "apiBaseUrl")),
      tokenUrl: httpsOrBlank(text(f, "tokenUrl")),
    });
  } catch (e) {
    redirect(`/admin?error=${encodeURIComponent(msg(e))}`);
  }
  redirect(`/admin/accounts/${id}?added=1`);
}

export async function updateUpstreamAction(f: FormData) {
  requireAdmin();
  const id = text(f, "id");
  const u = await getUpstream(id);
  if (!u) redirect("/admin");
  try {
    if (!text(f, "name") || !text(f, "clientId")) throw new Error("Numele și ID-ul sunt obligatorii.");
    await saveUpstream({
      id,
      isNew: false,
      name: text(f, "name"),
      pms: u.pms,
      clientId: text(f, "clientId"),
      secret: text(f, "secret") || undefined,
      apiBaseUrl: httpsOrBlank(text(f, "apiBaseUrl")),
      tokenUrl: httpsOrBlank(text(f, "tokenUrl")),
    });
  } catch (e) {
    redirect(`/admin/accounts/${id}?error=${encodeURIComponent(msg(e))}`);
  }
  redirect(`/admin/accounts/${id}?saved=1`);
}

export async function deleteUpstreamAction(f: FormData) {
  requireAdmin();
  await deleteUpstream(text(f, "id"));
  redirect("/admin");
}

export async function testUpstreamAction(f: FormData) {
  requireAdmin();
  const id = text(f, "id");
  const u = await getUpstream(id);
  if (!u) redirect("/admin");
  let back = "";
  try {
    // The cached token: Guesty allows ~5 new ones a day, a test must not spend one.
    if (!usesStaticKey(u.pms)) await upstreamToken(id);
    let count: number | null = null;
    if (u.pms === "rentzz") {
      const res = await upstreamGet(u, "properties", new URLSearchParams());
      if (res.status >= 400) throw new Error(`${res.status} ${res.text.slice(0, 200)}`);
      const j = parseJson(res.text) as unknown;
      count = Array.isArray(j) ? j.length : Array.isArray((j as { value?: unknown[] } | null)?.value) ? (j as { value: unknown[] }).value.length : null;
    } else if (u.pms === "pynbooking") {
      const res = await upstreamPost(u, "/api-client/room/list/", {});
      const env = parseJson(res.text) as { status?: string; data?: { items?: unknown[] } } | null;
      if (res.status >= 400 || env?.status === "error") throw new Error(`${res.status} ${res.text.slice(0, 200)}`);
      count = env?.data?.items?.length ?? 0;
    } else {
      const res = await upstreamGet(u, "listings", new URLSearchParams(u.pms === "guesty" ? { limit: "1", fields: "_id" } : { limit: "1" }));
      if (res.status >= 400) throw new Error(`${res.status} ${res.text.slice(0, 200)}`);
      const j = parseJson(res.text) as { count?: number } | null;
      count = typeof j?.count === "number" ? j.count : null;
    }
    back = `test=${encodeURIComponent(`Conectat. ${count !== null ? `Contul are ${count} proprietăți.` : ""}`)}`;
  } catch (e) {
    back = `error=${encodeURIComponent("Testul a eșuat: " + msg(e))}`;
  }
  redirect(`/admin/accounts/${id}?${back}`);
}

export async function refreshPropertiesAction(f: FormData) {
  requireAdmin();
  const id = text(f, "id");
  let back = "";
  try {
    const r = await refreshProperties(id);
    back = `loaded=${r.count}`;
  } catch (e) {
    back = `error=${encodeURIComponent("Proprietățile nu au putut fi citite: " + msg(e))}`;
  }
  redirect(`/admin/accounts/${id}?${back}#properties`);
}

export type SecretResult = { ok: true; keyId: string; clientId: string; secret: string } | { ok: false; error: string };

export async function createKeyAction(upstreamId: string, label: string, allowed: string[]): Promise<SecretResult> {
  requireAdmin();
  if (!label.trim()) return { ok: false, error: "Dați un nume cheii (ex. HubOS - Hub Alpha)." };
  if (!(await getUpstream(upstreamId))) return { ok: false, error: "Contul nu mai există." };
  const { key, secret } = await createKey(upstreamId, label.trim().slice(0, 120), allowed);
  revalidatePath(`/admin/accounts/${upstreamId}`);
  return { ok: true, keyId: key.id, clientId: key.clientId, secret };
}

export async function rotateSecretAction(keyId: string): Promise<SecretResult> {
  requireAdmin();
  const secret = await rotateSecret(keyId);
  revalidatePath(`/admin/keys/${keyId}`);
  // A static-key PMS (Rentzz) is configured with ONE value, client id + secret,
  // so the new secret is shown with its client id.
  return { ok: true, keyId, clientId: (await getKey(keyId))?.clientId ?? "", secret };
}

export async function saveAllowedAction(keyId: string, allowed: string[]): Promise<{ ok: true; count: number } | { ok: false; error: string }> {
  requireAdmin();
  try {
    await setKeyAllowed(keyId, allowed);
    revalidatePath(`/admin/keys/${keyId}`);
    return { ok: true, count: new Set(allowed).size };
  } catch (e) {
    return { ok: false, error: msg(e) };
  }
}

export async function renameKeyAction(f: FormData) {
  requireAdmin();
  const id = text(f, "id");
  if (text(f, "label")) await renameKey(id, text(f, "label").slice(0, 120));
  redirect(`/admin/keys/${id}?saved=1`);
}

export async function revokeKeyAction(f: FormData) {
  requireAdmin();
  const id = text(f, "id");
  await setRevoked(id, text(f, "revoke") === "1");
  redirect(`/admin/keys/${id}`);
}

export async function deleteKeyAction(f: FormData) {
  requireAdmin();
  await deleteKey(text(f, "id"));
  redirect(`/admin/accounts/${text(f, "upstreamId")}#keys`);
}
