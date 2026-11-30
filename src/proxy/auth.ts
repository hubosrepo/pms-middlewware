import "server-only";
import { authenticateClient, issueToken, keyForToken, touchKey, TOKEN_TTL_SEC, type ApiKey } from "@/lib/keys";
import type { Pms } from "@/lib/pms";
import { getUpstream, type Upstream } from "@/lib/upstream";

/**
 * The token endpoint each emulated PMS exposes: OAuth client_credentials, the
 * pair in the form body (or HTTP Basic), answered in the PMS's own shape.
 */
export async function tokenEndpoint(req: Request, pms: Pms): Promise<Response> {
  let clientId = "";
  let secret = "";
  const auth = req.headers.get("authorization") ?? "";
  if (/^basic /i.test(auth)) {
    const [a, b] = Buffer.from(auth.slice(6), "base64").toString("utf8").split(":");
    clientId = decodeURIComponent(a ?? "");
    secret = decodeURIComponent(b ?? "");
  }
  const type = req.headers.get("content-type") ?? "";
  try {
    if (type.includes("application/json")) {
      const j = (await req.json()) as Record<string, string>;
      clientId ||= j.client_id ?? j.clientId ?? "";
      secret ||= j.client_secret ?? j.clientSecret ?? "";
    } else {
      const f = new URLSearchParams(await req.text());
      clientId ||= f.get("client_id") ?? "";
      secret ||= f.get("client_secret") ?? "";
      const grant = f.get("grant_type");
      if (grant && grant !== "client_credentials") {
        return Response.json({ error: "unsupported_grant_type" }, { status: 400 });
      }
    }
  } catch {
    return Response.json({ error: "invalid_request" }, { status: 400 });
  }
  const key = await authenticateClient(clientId, secret, pms).catch(() => null);
  if (!key) {
    return Response.json(
      { error: "invalid_client", error_description: "Unknown client id or wrong secret (or a revoked key)." },
      { status: 401 },
    );
  }
  void touchKey(key.id);
  return Response.json(
    { token_type: "Bearer", access_token: issueToken(key), expires_in: TOKEN_TTL_SEC, scope: pms === "guesty" ? "open-api" : "general" },
    { headers: { "cache-control": "no-store" } },
  );
}

/** The key and account behind a request's bearer token, or a 401 response. */
export async function authorize(req: Request, pms: Pms): Promise<{ key: ApiKey; upstream: Upstream } | Response> {
  const m = /^bearer\s+(.+)$/i.exec(req.headers.get("authorization") ?? "");
  const key = m ? await keyForToken(m[1].trim(), pms).catch(() => null) : null;
  if (!key) {
    return pms === "guesty"
      ? Response.json({ error: { code: "UNAUTHORIZED", message: "Invalid or expired token." } }, { status: 401 })
      : Response.json({ status: "fail", result: "Invalid or expired token." }, { status: 401 });
  }
  const upstream = await getUpstream(key.upstreamId);
  if (!upstream) return Response.json({ error: "The key's PMS account no longer exists." }, { status: 401 });
  void touchKey(key.id);
  return { key, upstream };
}

/** Only reads go through. */
export function readOnly(pms: Pms): Response {
  return pms === "guesty"
    ? Response.json({ error: { code: "METHOD_NOT_ALLOWED", message: "The middleware is read-only." } }, { status: 405 })
    : Response.json({ status: "fail", result: "The middleware is read-only." }, { status: 405 });
}
