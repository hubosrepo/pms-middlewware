import { authorizeStaticKey, readOnly } from "@/proxy/auth";
import { rentzzProxy } from "@/proxy/rentzz";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Rentzz reads by GET, the key in X-API-KEY (no token endpoint).
export async function GET(req: Request, { params }: { params: { path: string[] } }) {
  const a = await authorizeStaticKey(req, "rentzz");
  if (a instanceof Response) return a;
  return rentzzProxy(req, params.path.filter(Boolean), a.key, a.upstream);
}

export const POST = () => readOnly("rentzz");
export const PUT = POST;
export const PATCH = POST;
export const DELETE = POST;
