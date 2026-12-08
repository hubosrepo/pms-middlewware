/** The PMSs the middleware emulates, and their real endpoints. */
export type Pms = "guesty" | "hostaway" | "pynbooking" | "rentzz";
export const PMS_LIST: Pms[] = ["guesty", "hostaway", "pynbooking", "rentzz"];

export const PMS_DEFAULTS: Record<Pms, { label: string; apiBaseUrl: string; tokenUrl: string; scope: string; idLabel: string; secretLabel: string }> = {
  guesty: {
    label: "Guesty",
    apiBaseUrl: "https://open-api.guesty.com/v1",
    tokenUrl: "https://open-api.guesty.com/oauth2/token",
    scope: "open-api",
    idLabel: "Client ID",
    secretLabel: "Client secret",
  },
  hostaway: {
    label: "Hostaway",
    apiBaseUrl: "https://api.hostaway.com/v1",
    tokenUrl: "https://api.hostaway.com/v1/accessTokens",
    scope: "general",
    idLabel: "Account ID",
    secretLabel: "API key",
  },
  pynbooking: {
    label: "PynBooking",
    apiBaseUrl: "https://api.pynbooking.com",
    tokenUrl: "https://api-access-service.pynbooking.com/access-token/generate",
    scope: "",
    idLabel: "Client ID",
    secretLabel: "Client secret",
  },
  // Rentzz: ONE static key in the X-API-KEY header, no token. Its tenant (the
  // part of the key before "_<64 hex>") is kept as the account's id.
  rentzz: {
    label: "Rentzz",
    apiBaseUrl: "https://public-api.rentzz.app",
    tokenUrl: "",
    scope: "",
    idLabel: "Tenant",
    secretLabel: "API key",
  },
};

/** A PMS whose requests carry a static key (no token endpoint). */
export const usesStaticKey = (pms: Pms): boolean => pms === "rentzz";

/** The tenant part of a Rentzz key (`{tenant}_{64 hex}`), else a fixed label. */
export function rentzzTenantOf(apiKey: string): string {
  const m = /^(.+)_[0-9a-f]{64}$/i.exec(apiKey.trim());
  return m ? m[1] : "api-key";
}

/**
 * The single key a static-key PMS client sends (Rentzz's X-API-KEY): the
 * middleware key's client id and secret joined by ".", a character neither
 * contains (both are base64url).
 */
export const staticKeyOf = (clientId: string, secret: string): string => `${clientId}.${secret}`;
export function splitStaticKey(value: string): { clientId: string; secret: string } {
  const at = value.trim().indexOf(".");
  return at < 0 ? { clientId: "", secret: "" } : { clientId: value.trim().slice(0, at), secret: value.trim().slice(at + 1) };
}

export const isPms = (v: unknown): v is Pms => v === "guesty" || v === "hostaway" || v === "pynbooking" || v === "rentzz";

/** What HubOS (or any client) is given for a key: the base URL and the token URL. */
export function middlewareUrls(origin: string, pms: Pms): { apiBaseUrl: string; tokenUrl: string } {
  if (pms === "guesty") return { apiBaseUrl: `${origin}/guesty/v1`, tokenUrl: `${origin}/guesty/oauth2/token` };
  if (pms === "hostaway") return { apiBaseUrl: `${origin}/hostaway/v1`, tokenUrl: `${origin}/hostaway/v1/accessTokens` };
  if (pms === "rentzz") return { apiBaseUrl: `${origin}/rentzz`, tokenUrl: "" };
  return { apiBaseUrl: `${origin}/pynbooking`, tokenUrl: `${origin}/pynbooking/access-token/generate` };
}
