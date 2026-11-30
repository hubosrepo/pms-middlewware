/** The PMSs the middleware emulates, and their real endpoints. */
export type Pms = "guesty" | "hostaway";
export const PMS_LIST: Pms[] = ["guesty", "hostaway"];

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
};

export const isPms = (v: unknown): v is Pms => v === "guesty" || v === "hostaway";

/** What HubOS (or any client) is given for a key: the base URL and the token URL. */
export function middlewareUrls(origin: string, pms: Pms): { apiBaseUrl: string; tokenUrl: string } {
  return pms === "guesty"
    ? { apiBaseUrl: `${origin}/guesty/v1`, tokenUrl: `${origin}/guesty/oauth2/token` }
    : { apiBaseUrl: `${origin}/hostaway/v1`, tokenUrl: `${origin}/hostaway/v1/accessTokens` };
}
