import "server-only";
import { authenticateClient, issueToken, keyForToken, touchKey, TOKEN_TTL_SEC, type ApiKey } from "@/lib/keys";
import { splitStaticKey, type Pms } from "@/lib/pms";
import { getUpstream, type Upstream } from "@/lib/upstream";
import { randomToken } from "@/lib/crypto";

/** PynBooking's `version: "v2"` envelope. */
export function pynEnvelope(data: unknown, status = 200, error?: { code: string; message: string }): Response {
  return Response.json(
    error
      ? { status: "error", requestId: randomToken(9), data: null, error }
      : { status: "success", requestId: randomToken(9), data },
    { status, headers: { "cache-control": "no-store" } },
  );
}

/** An error in the emulated PMS's own shape. */
export function pmsError(pms: Pms, status: number, message: string, code = "error"): Response {
  if (pms === "guesty") return Response.json({ error: { code: String(status), message } }, { status });
  if (pms === "hostaway") return Response.json({ status: "fail", result: message }, { status });
  // Rentzz answers ASP.NET's ProblemDetails.
  if (pms === "rentzz") return Response.json({ title: message, status }, { status, headers: { "content-type": "application/problem+json" } });
  return pynEnvelope(null, status, { code, message });
}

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
    return pms === "pynbooking"
      ? pynEnvelope(null, 400, { code: "invalid_request", message: "The body could not be read." })
      : Response.json({ error: "invalid_request" }, { status: 400 });
  }
  const key = await authenticateClient(clientId, secret, pms).catch(() => null);
  if (!key) {
    return pms === "pynbooking"
      ? pynEnvelope(null, 401, { code: "client_not_found", message: "could not find the api client" })
      : Response.json(
          { error: "invalid_client", error_description: "Unknown client id or wrong secret (or a revoked key)." },
          { status: 401 },
        );
  }
  void touchKey(key.id);
  if (pms === "pynbooking") {
    return pynEnvelope({ accessToken: issueToken(key), expiresAt: new Date(Date.now() + TOKEN_TTL_SEC * 1000).toISOString() });
  }
  return Response.json(
    { token_type: "Bearer", access_token: issueToken(key), expires_in: TOKEN_TTL_SEC, scope: pms === "guesty" ? "open-api" : "general" },
    { headers: { "cache-control": "no-store" } },
  );
}

/** The key and account behind a request's bearer token, or a 401 response. */
export async function authorize(req: Request, pms: Pms): Promise<{ key: ApiKey; upstream: Upstream } | Response> {
  const m = /^bearer\s+(.+)$/i.exec(req.headers.get("authorization") ?? "");
  const key = m ? await keyForToken(m[1].trim(), pms).catch(() => null) : null;
  if (!key) return pmsError(pms, 401, "Invalid or expired token.", "access_token_invalid");
  const upstream = await getUpstream(key.upstreamId);
  if (!upstream) return Response.json({ error: "The key's PMS account no longer exists." }, { status: 401 });
  void touchKey(key.id);
  return { key, upstream };
}

/**
 * The key and account behind a STATIC key (Rentzz's X-API-KEY: the middleware
 * key's client id and secret joined by "."), or a 401 in Rentzz's shape.
 */
export async function authorizeStaticKey(req: Request, pms: Pms): Promise<{ key: ApiKey; upstream: Upstream } | Response> {
  const { clientId, secret } = splitStaticKey(req.headers.get("x-api-key") ?? "");
  const key = await authenticateClient(clientId, secret, pms).catch(() => null);
  if (!key) return pmsError(pms, 401, "Unauthorized - invalid or missing API key");
  const upstream = await getUpstream(key.upstreamId);
  if (!upstream) return pmsError(pms, 401, "The key's PMS account no longer exists.");
  void touchKey(key.id);
  return { key, upstream };
}

/** Only reads go through. */
export function readOnly(pms: Pms): Response {
  return pmsError(pms, 405, "The middleware is read-only.", "method_not_allowed");
}
