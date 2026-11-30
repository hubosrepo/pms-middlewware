import { CopyText } from "./CopyText";

/** The new pair, shown once, with the URLs to configure it with. */
export function SecretOnce({ clientId, secret, apiBaseUrl, tokenUrl }: { clientId?: string; secret: string; apiBaseUrl: string; tokenUrl: string }) {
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
