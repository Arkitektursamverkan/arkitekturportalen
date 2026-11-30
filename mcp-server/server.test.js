import assert from "node:assert/strict";
import http from "node:http";
import { after, before, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { läsInställningar, skapaHttpServer } from "./server.js";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const HEMLIG = "33333333-3333-4333-8333-333333333333";
const nod = (id, type, name, extra = {}) => ({
  id, type, name, description: null, external_source: "NONE", external_id: null, archived: false,
  attributes: {}, last_synced_at: null, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-02T00:00:00Z", ...extra,
});
const NODER = {
  [A]: nod(A, "Application", "Ekonomi", { description: "x".repeat(400), attributes: { systemägare: "Anna", status: "I drift", x_avtal: "2027", tom: "", parent_id: null } }),
  [B]: nod(B, "Server", "SRV-01"),
};

// En låtsasportal: svarar bara den som bär rätt token, och minns vad den fick.
const anrop = [];
let portal, mcp, bas;

before(async () => {
  portal = http.createServer((req, res) => {
    const url = new URL(req.url, "http://portal");
    anrop.push({ metod: req.method, väg: url.pathname + url.search, inloggning: req.headers.authorization ?? null, nyckel: req.headers["x-api-key"] ?? null });
    const skicka = (status, data) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(data)); };
    if (url.pathname === "/api/v1/org-settings/public")
      return skicka(200, { org_name: "Provbolaget", modules: ["governance"], domain_lists: { disabled: ["Server"], custom: [{ key: "avtal", name: "Avtal", active: true }], extra_fields: { nodes: { Application: [{ key: "x_avtal", label: "Avtal till", type: "text", options: [] }] }, edges: { RUNS_ON: [{ key: "x_not", label: "Not", type: "text", options: [] }] } }, field_labels: { nodes: { Application: { systemägare: "Avtalsägare" } } } } });
    if (req.headers.authorization !== "Bearer bra") return skicka(401, { detail: "nej" });
    const p = url.pathname.replace("/api/v1", "");
    if (p === "/import/csv/columns") return skicka(200, { applications: { node_type: "Application", columns: [{ name: "name", attribute: null, header: "name" }, { name: "application_owner", attribute: "systemägare", header: "Avtalsägare" }, { name: "lifecycle_stage", attribute: "status", header: "lifecycle_stage" }, { name: "okänd", attribute: "okänt_fält", header: "okänd" }] } });
    if (p === "/search") return skicka(200, Object.values(NODER));
    if (p === "/nodes") return skicka(200, Object.values(NODER).filter((n) => n.type === url.searchParams.get("node_type")));
    if (p === "/glossary") return skicka(200, [{ id: "1", term: "Applikation", definition: "Programvara." }, { id: "2", term: "Process", definition: "Aktiviteter." }]);
    if (p === "/edges") {
      if (url.searchParams.get("source_id") === A) return skicka(200, [
        { id: "e1", source_id: A, target_id: B, type: "RUNS_ON", attributes: { x_not: "kluster" } },
        { id: "e2", source_id: A, target_id: HEMLIG, type: "INTEGRATES_WITH", attributes: { direction: "SOURCE_TO_TARGET" } },
      ]);
      return skicka(200, []);
    }
    const id = p.match(/^\/nodes\/(.+)$/)?.[1];
    if (id) return NODER[id] ? skicka(200, NODER[id]) : skicka(404, { detail: "Node not found" });
    skicka(500, { detail: "okänd väg " + p });
  });
  await new Promise((klar) => portal.listen(0, "127.0.0.1", klar));
  const inst = { ...läsInställningar({}), apiBas: `http://127.0.0.1:${portal.address().port}/api/v1`, publik: "https://mcp.example.org", hyresgäst: "tenant-1", omfång: ["api://x/access"], ursprung: ["https://tillaten.example.org"] };
  mcp = skapaHttpServer(inst);
  await new Promise((klar) => mcp.listen(0, "127.0.0.1", klar));
  bas = `http://127.0.0.1:${mcp.address().port}`;
});

after(() => { portal.close(); mcp.close(); });

async function klient(token = "bra") {
  const k = new Client({ name: "test", version: "1" });
  await k.connect(new StreamableHTTPClientTransport(new URL(bas + "/mcp"), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
  return k;
}
const kör = async (k, name, args = {}) => {
  const r = await k.callTool({ name, arguments: args });
  return { fel: r.isError === true, data: r.isError ? r.content[0].text : JSON.parse(r.content[0].text) };
};
const post = (rubriker = {}, kropp = { jsonrpc: "2.0", id: 1, method: "tools/list" }) =>
  fetch(bas + "/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...rubriker }, body: typeof kropp === "string" ? kropp : JSON.stringify(kropp) });

test("utan inloggning: 401 med hänvisning till var man loggar in, och portalen anropas inte", async () => {
  const före = anrop.length;
  for (const rubriker of [{}, { authorization: "Basic abc" }, { authorization: "Bearer " }]) {
    const r = await post(rubriker);
    assert.equal(r.status, 401);
    assert.equal(r.headers.get("www-authenticate"), 'Bearer resource_metadata="https://mcp.example.org/.well-known/oauth-protected-resource"');
  }
  assert.equal(anrop.length, före);
});

test("metadata pekar ut Entra för hyresgästen", async () => {
  const r = await (await fetch(bas + "/.well-known/oauth-protected-resource")).json();
  assert.deepEqual(r, { resource: "https://mcp.example.org/mcp", authorization_servers: ["https://login.microsoftonline.com/tenant-1/v2.0"], bearer_methods_supported: ["header"], scopes_supported: ["api://x/access"] });
});

test("bara POST, bara tillåtna ursprung, och rimliga fel för trasiga anrop", async () => {
  assert.equal((await fetch(bas + "/mcp", { headers: { authorization: "Bearer bra" } })).status, 405);
  assert.equal((await post({ authorization: "Bearer bra", origin: "https://elak.example.org" })).status, 403);
  assert.equal((await post({ authorization: "Bearer bra", origin: "https://tillaten.example.org" })).status, 200);
  assert.equal((await post({ authorization: "Bearer bra" }, "{inte json")).status, 400);
  assert.equal((await post({ authorization: "Bearer bra" }, JSON.stringify({ x: "a".repeat(1_100_000) }))).status, 413);
  assert.equal((await fetch(bas + "/annat")).status, 404);
  assert.deepEqual(Object.keys(await (await fetch(bas + "/health")).json()), ["status", "version"]);
});

test("verktygen är sex, alla märkta som läsande", async () => {
  const k = await klient();
  const { tools } = await k.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), ["beskriv_modellen", "lista_objekt", "sok_objekt", "sok_ordlista", "visa_kopplingar", "visa_objekt"]);
  for (const t of tools) assert.equal(t.annotations?.readOnlyHint, true, t.name);
  await k.close();
});

test("personens token följer med till portalen, och bara GET skickas", async () => {
  anrop.length = 0;
  const k = await klient();
  await kör(k, "sok_objekt", { text: "eko" });
  await kör(k, "visa_kopplingar", { id: A });
  await k.close();
  assert.ok(anrop.length > 0);
  for (const a of anrop) {
    assert.equal(a.metod, "GET");
    assert.equal(a.inloggning, "Bearer bra");
    assert.equal(a.nyckel, null);
  }
});

test("ett token portalen inte godkänner ger ett fel i verktyget, inget innehåll", async () => {
  const k = await klient("dåligt");
  const r = await kör(k, "sok_objekt", { text: "eko" });
  assert.equal(r.fel, true);
  assert.match(r.data, /godkände inte inloggningen/);
  await k.close();
});

test("sok_objekt sållar på typ och kortar beskrivningen", async () => {
  const k = await klient();
  const alla = await kör(k, "sok_objekt", { text: "x" });
  assert.equal(alla.data.antal, 2);
  const appar = await kör(k, "sok_objekt", { text: "x", typ: "Application" });
  assert.deepEqual(appar.data.objekt.map((o) => [o.namn, o.typnamn]), [["Ekonomi", "Applikation"]]);
  assert.equal(appar.data.objekt[0].beskrivning.length, 300);
  assert.equal((await kör(k, "lista_objekt", { typ: "Server" })).data.objekt[0].namn, "SRV-01");
  await k.close();
});

test("visa_objekt ger fälten med organisationens namn och hoppar över tomma", async () => {
  const k = await klient();
  const r = await kör(k, "visa_objekt", { id: A });
  assert.equal(r.data.beskrivning.length, 400);
  assert.deepEqual(r.data.fält, [
    { nyckel: "systemägare", namn: "Avtalsägare", värde: "Anna" },
    { nyckel: "status", namn: "Status", värde: "I drift" },
    { nyckel: "x_avtal", namn: "Avtal till", värde: "2027" },
  ]);
  const saknas = await kör(k, "visa_objekt", { id: HEMLIG });
  assert.equal(saknas.fel, true);
  assert.match(saknas.data, /Finns inte/);
  await k.close();
});

test("visa_kopplingar namnger det andra objektet och utelämnar det personen inte får se", async () => {
  const k = await klient();
  const r = await kör(k, "visa_kopplingar", { id: A });
  assert.equal(r.data.antal, 2);
  assert.deepEqual(r.data.kopplingar, [
    { typ: "RUNS_ON", namn: "Körs på", håll: "ut", annat_objekt: { id: B, typ: "Server", typnamn: "Server", namn: "SRV-01" }, fält: { x_not: "kluster" } },
  ]);
  await k.close();
});

test("beskriv_modellen visar typer, egna fält och egna listor", async () => {
  const k = await klient();
  const r = (await kör(k, "beskriv_modellen")).data;
  assert.equal(r.organisation, "Provbolaget");
  const app = r.objekttyper.find((t) => t.typ === "Application");
  assert.deepEqual(app.fält, [
    { nyckel: "systemägare", namn: "Avtalsägare" },
    { nyckel: "status", namn: "Status" },
    { nyckel: "okänt_fält", namn: "okänt_fält" },
    { nyckel: "x_avtal", namn: "Avtal till", eget: true },
  ]);
  assert.equal(r.objekttyper.find((t) => t.typ === "Server").avstängd, true);
  assert.deepEqual(r.egna_listor, [{ nyckel: "avtal", namn: "Avtal" }]);
  assert.deepEqual(r.kopplingstyper.find((t) => t.typ === "RUNS_ON").egna_fält, [{ nyckel: "x_not", namn: "Not" }]);
  await k.close();
});

test("sok_ordlista söker i term och definition", async () => {
  const k = await klient();
  assert.deepEqual((await kör(k, "sok_ordlista", { text: "programvara" })).data.termer, [{ term: "Applikation", definition: "Programvara." }]);
  assert.equal((await kör(k, "sok_ordlista")).data.antal, 2);
  await k.close();
});

test("ogiltiga argument avvisas innan portalen anropas", async () => {
  const k = await klient();
  anrop.length = 0;
  const r = await k.callTool({ name: "visa_objekt", arguments: { id: "../../users" } }).catch((fel) => ({ isError: true, fel }));
  assert.equal(r.isError, true);
  assert.equal(anrop.length, 0);
  await k.close();
});
