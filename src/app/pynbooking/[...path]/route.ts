import { authorize, readOnly } from "@/proxy/auth";
import { pynbookingProxy } from "@/proxy/pynbooking";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// PynBooking reads by POST: every endpoint the sync calls is a read.
export async function POST(req: Request, { params }: { params: { path: string[] } }) {
  const a = await authorize(req, "pynbooking");
  if (a instanceof Response) return a;
  return pynbookingProxy(req, params.path.filter(Boolean), a.key, a.upstream);
}

export const GET = () => readOnly("pynbooking");
export const PUT = GET;
export const PATCH = GET;
export const DELETE = GET;
