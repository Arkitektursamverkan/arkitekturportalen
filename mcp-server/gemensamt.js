/**
 * Det verktygen delar: klienten mot portalens API, svarens form och
 * felhanteringen.
 */
export class ApiFel extends Error {
  constructor(status, meddelande) {
    super(meddelande);
    this.status = status;
  }
}

/** En läsande klient mot portalens API. `rubriker` bär inloggningen (Authorization eller X-Api-Key). */
export function skapaApi({ bas, rubriker, hämta = fetch, tidsgränsMs = 20_000 }) {
  const rot = bas.replace(/\/+$/, "");
  return async function get(väg, frågor = {}) {
    const url = new URL(rot + väg);
    for (const [k, v] of Object.entries(frågor)) if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
    let svar;
    try {
      svar = await hämta(url, { method: "GET", headers: { accept: "application/json", ...rubriker }, signal: AbortSignal.timeout(tidsgränsMs) });
    } catch (fel) {
      throw new ApiFel(0, `Portalen svarar inte (${fel?.name === "TimeoutError" ? "tidsgränsen gick ut" : "anslutningen misslyckades"}).`);
    }
    if (svar.status === 401) throw new ApiFel(401, "Portalen godkände inte inloggningen. Logga in på nytt.");
    if (svar.status === 403) throw new ApiFel(403, "Du har inte behörighet att se det här i portalen.");
    if (svar.status === 404) throw new ApiFel(404, "Finns inte, eller så får du inte se det.");
    if (!svar.ok) throw new ApiFel(svar.status, `Portalen svarade med fel ${svar.status}.`);
    return svar.json();
  };
}

export const kort = (text, max = 300) => {
  const t = (text ?? "").trim();
  return t.length > max ? t.slice(0, max - 1).trimEnd() + "…" : t;
};

export const svar = (data) => ({ content: [{ type: "text", text: JSON.stringify(data, null, 2) }] });
export const felsvar = (fel) => ({ isError: true, content: [{ type: "text", text: fel instanceof ApiFel ? fel.message : "Verktyget misslyckades." }] });
export const skyddad = (fn) => async (args) => {
  try {
    return svar(await fn(args ?? {}));
  } catch (fel) {
    if (!(fel instanceof ApiFel)) console.error("mcp.verktyg_fel", fel);
    return felsvar(fel);
  }
};

export const LÄSER = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
