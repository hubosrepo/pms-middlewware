import { tokenEndpoint } from "@/proxy/auth";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export function POST(req: Request) {
  return tokenEndpoint(req, "pynbooking");
}
