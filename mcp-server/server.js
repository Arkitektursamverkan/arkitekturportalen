#!/usr/bin/env node
/**
 * Arkitekturportalens MCP-server – ger en AI-assistent portalens innehåll som
 * läsverktyg (verktyg.js).
 *
 * Två lägen:
 *
 *   node server.js            HTTP (Streamable HTTP) på MCP_HOST:MCP_PORT, väg /mcp.
 *                             Varje anrop måste bära Authorization: Bearer <token>;
 *                             samma rubrik skickas vidare till portalens API, som
 *                             kontrollerar den och avgör vad personen får se.
 *   node server.js --stdio    För en lokal assistent. Inloggningen tas ur miljön:
 *                             EA_TOKEN (en persons token) eller EA_API_KEY
 *                             (portalens nyckel – ser allt, som en administratör).
 *
 * Servern har ingen egen nyckel i HTTP-läget och sparar ingenting mellan anropen.
 */
import http from "node:http";
import { pathToFileURL } from "node:url";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { skapaApi, skapaServer, VERSION } from "./verktyg.js";

const MAX_KROPP = 1_000_000;
const METADATA = "/.well-known/oauth-protected-resource";

export function läsInställningar(miljö = process.env) {
  const publik = (miljö.MCP_PUBLIC_URL ?? "").replace(/\/+$/, "");
  return {
    apiBas: miljö.EA_API_URL || "http://localhost:8000/api/v1",
    värd: miljö.MCP_HOST || "127.0.0.1",
    port: Number(miljö.MCP_PORT || 8420),
    // Adressen servern nås på utifrån (utan /mcp) – behövs för att en klient ska hitta inloggningen.
    publik,
    hyresgäst: miljö.MCP_ENTRA_TENANT_ID || "",
    omfång: (miljö.MCP_SCOPE ?? "").split(/[\s,]+/).filter(Boolean),
    // En webbläsare skickar Origin; andra klienter gör det inte. Tomt = ingen webbsida får anropa.
    ursprung: (miljö.MCP_ALLOWED_ORIGINS ?? "").split(/[\s,]+/).filter(Boolean),
  };
}

const json = (res, status, data, rubriker = {}) => {
  const text = JSON.stringify(data);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(text), "cache-control": "no-store", ...rubriker });
  res.end(text);
};
const rpcFel = (res, status, meddelande, rubriker) => json(res, status, { jsonrpc: "2.0", error: { code: -32000, message: meddelande }, id: null }, rubriker);

async function läsKropp(req) {
  const bitar = [];
  let storlek = 0;
  for await (const bit of req) {
    storlek += bit.length;
    if (storlek > MAX_KROPP) throw Object.assign(new Error("för stor"), { status: 413 });
    bitar.push(bit);
  }
  try {
    return JSON.parse(Buffer.concat(bitar).toString("utf8"));
  } catch {
    throw Object.assign(new Error("ogiltig JSON"), { status: 400 });
  }
}

export function skapaHttpServer(inst, { hämta = fetch } = {}) {
  const metadataAdress = inst.publik ? inst.publik + METADATA : "";
  const utmaning = () => ({ "www-authenticate": metadataAdress ? `Bearer resource_metadata="${metadataAdress}"` : "Bearer" });

  return http.createServer(async (req, res) => {
    try {
      const väg = new URL(req.url ?? "/", "http://lokal").pathname;

      if (väg === "/health") return json(res, 200, { status: "ok", version: VERSION });

      // Var klienten loggar in (RFC 9728). Finns bara när adressen och Entra-hyresgästen är satta.
      if (väg === METADATA || väg === METADATA + "/mcp") {
        if (!inst.publik || !inst.hyresgäst) return json(res, 404, { detail: "Inte inställt" });
        return json(res, 200, {
          resource: inst.publik + "/mcp",
          authorization_servers: [`https://login.microsoftonline.com/${inst.hyresgäst}/v2.0`],
          bearer_methods_supported: ["header"],
          ...(inst.omfång.length ? { scopes_supported: inst.omfång } : {}),
        });
      }

      if (väg !== "/mcp") return json(res, 404, { detail: "Finns inte" });

      const ursprung = req.headers.origin;
      if (ursprung && !inst.ursprung.includes(ursprung)) return rpcFel(res, 403, "Ursprunget är inte tillåtet.");

      // Utan tillstånd mellan anropen finns ingen ström att öppna (GET) och ingen session att avsluta (DELETE).
      if (req.method !== "POST") return rpcFel(res, 405, "Bara POST.", { allow: "POST" });

      const inloggning = req.headers.authorization ?? "";
      if (!/^Bearer\s+\S+$/i.test(inloggning)) return rpcFel(res, 401, "Inloggning krävs.", utmaning());

      const kropp = await läsKropp(req);
      const server = skapaServer({ api: skapaApi({ bas: inst.apiBas, rubriker: { authorization: inloggning }, hämta }) });
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on("close", () => {
        transport.close().catch(() => {});
        server.close().catch(() => {});
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, kropp);
    } catch (fel) {
      if (!fel?.status) console.error("mcp.fel", fel);
      if (res.headersSent) return res.end();
      if (fel?.status === 413) {
        // Resten av kroppen läses inte: svara och stäng anslutningen.
        res.once("finish", () => req.destroy());
        return rpcFel(res, 413, "Anropet är för stort.", { connection: "close" });
      }
      rpcFel(res, fel?.status ?? 500, fel?.status === 400 ? "Ogiltig JSON." : "Internt fel.");
    }
  });
}

async function startaStdio(miljö = process.env) {
  const rubriker = miljö.EA_TOKEN ? { authorization: `Bearer ${miljö.EA_TOKEN}` } : miljö.EA_API_KEY ? { "x-api-key": miljö.EA_API_KEY } : null;
  if (!rubriker) {
    console.error("Sätt EA_TOKEN (en persons token) eller EA_API_KEY (portalens nyckel) för --stdio.");
    process.exit(1);
  }
  const server = skapaServer({ api: skapaApi({ bas: läsInställningar(miljö).apiBas, rubriker }) });
  await server.connect(new StdioServerTransport());
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.includes("--stdio")) {
    await startaStdio();
  } else {
    const inst = läsInställningar();
    skapaHttpServer(inst).listen(inst.port, inst.värd, () => {
      console.error(`Arkitekturportalens MCP-server ${VERSION} lyssnar på http://${inst.värd}:${inst.port}/mcp → ${inst.apiBas}`);
    });
  }
}
