import { authorize, readOnly } from "@/proxy/auth";
import { guestyProxy } from "@/proxy/guesty";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: Request, { params }: { params: { path: string[] } }) {
  const a = await authorize(req, "guesty");
  if (a instanceof Response) return a;
  return guestyProxy(req, params.path, a.key, a.upstream);
}

export const POST = () => readOnly("guesty");
export const PUT = POST;
export const PATCH = POST;
export const DELETE = POST;
