import { authorize, readOnly } from "@/proxy/auth";
import { hostawayProxy } from "@/proxy/hostaway";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: Request, { params }: { params: { path: string[] } }) {
  const a = await authorize(req, "hostaway");
  if (a instanceof Response) return a;
  return hostawayProxy(req, params.path, a.key, a.upstream);
}

export const POST = () => readOnly("hostaway");
export const PUT = POST;
export const PATCH = POST;
export const DELETE = POST;
