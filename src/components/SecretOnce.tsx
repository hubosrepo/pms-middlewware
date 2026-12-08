import { CopyText } from "./CopyText";
import { staticKeyOf } from "@/lib/pms";

/** The new pair, shown once, with the URLs to configure it with. */
export function SecretOnce({ clientId, secret, apiBaseUrl, tokenUrl }: { clientId?: string; secret: string; apiBaseUrl: string; tokenUrl: string }) {
  // A PMS with no token endpoint (Rentzz) takes ONE key: client id + secret.
  if (!tokenUrl) {
    return (
      <div className="notice ok" style={{ display: "grid", gap: 6 }}>
        <strong>Copiați acum cheia - nu va mai fi afișată.</strong>
        <div>
          API key (X-API-KEY): <CopyText value={staticKeyOf(clientId ?? "", secret)} />
        </div>
        <div>
          Base URL: <CopyText value={apiBaseUrl} />
        </div>
      </div>
    );
  }
  return (
    <div className="notice ok" style={{ display: "grid", gap: 6 }}>
      <strong>Copiați acum secretul - nu va mai fi afișat.</strong>
      {clientId ? (
        <div>
          Client ID: <CopyText value={clientId} />
        </div>
      ) : null}
      <div>
        Client secret: <CopyText value={secret} />
      </div>
      <div>
        Base URL: <CopyText value={apiBaseUrl} />
      </div>
      <div>
        Token URL: <CopyText value={tokenUrl} />
      </div>
    </div>
  );
}
