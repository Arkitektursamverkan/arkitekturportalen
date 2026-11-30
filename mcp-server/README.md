# MCP-server för Arkitekturportalen

Ger en AI-assistent (Claude, Copilot m.fl.) portalens innehåll som verktyg
genom [Model Context Protocol](https://modelcontextprotocol.io). Den här
första versionen **läser bara** – inget verktyg skapar, ändrar eller tar bort
något, och servern skickar bara `GET` till portalens API.

## Verktygen

| Verktyg | Gör |
|---|---|
| `beskriv_modellen` | Objekttyper, fält och kopplingstyper hos installationen, med egna listor, egna fält och egna fältnamn |
| `sok_objekt` | Söker på namn och beskrivning, valfritt inom en objekttyp |
| `lista_objekt` | Listar objekten av en typ, sida för sida |
| `visa_objekt` | Ett objekt i sin helhet, med fälten under de namn webben visar |
| `visa_kopplingar` | Vad ett objekt är kopplat till, med typ, håll och integrationens riktning |
| `sok_ordlista` | Organisationens definitioner av begrepp |
| `lista_processbilder` | Processbilderna ur Arkitekten som är publicerade i portalen: affärsprocesser, systemprocesser och systemskisser |
| `visa_processbild` | En process som steg i flödets ordning, med roller och ansvar, applikationer, regler och vägval – eller en systemskiss som lager och texter |

Processbilderna läses genom portalen, inte ur Arkitekten: där gäller redan
personens behörighet, rätten att se systemskisser och skyddsklasserna för
klassade bilder. Utkast och personers egna processer i Arkitekten finns alltså
inte här – bara det som är publicerat.

## Vem assistenten är

Servern har **ingen egen behörighet**. Varje anrop bär personens inloggning,
och den skickas vidare till portalens API som avgör vad personen får se –
samma behörigheter, skyddsklasser och grupper som i webben. Det personen inte
får se finns inte heller för assistenten.

## Köra

```bash
npm ci
EA_API_URL=http://localhost:8000/api/v1 node server.js      # HTTP, väg /mcp
```

| Inställning | Betydelse | Förval |
|---|---|---|
| `EA_API_URL` | Portalens API | `http://localhost:8000/api/v1` |
| `MCP_HOST`, `MCP_PORT` | Var servern lyssnar | `127.0.0.1`, `8420` |
| `MCP_PUBLIC_URL` | Adressen servern nås på utifrån, utan `/mcp` | – |
| `MCP_ENTRA_TENANT_ID` | Entra-hyresgästen där klienten loggar in | – |
| `MCP_SCOPE` | Omfång klienten ska begära, t.ex. `api://<klient-id>/access_as_user` | – |
| `MCP_ALLOWED_ORIGINS` | Webbsidor som får anropa (rubriken `Origin`) | inga |

**HTTP-läget** (förval) är till för en assistent som når servern över nätet.
Varje anrop måste ha `Authorization: Bearer <token>`: ett token för portalens
API, utfärdat till personen. Utan det svarar servern `401`. När
`MCP_PUBLIC_URL` och `MCP_ENTRA_TENANT_ID` är satta talar svaret och
`/.well-known/oauth-protected-resource` om för klienten var den loggar in.
Servern sparar ingenting mellan anropen och kan köras i flera kopior.

**Lokalt läge** för en assistent på samma dator:

```bash
EA_TOKEN=<personens token> node server.js --stdio
```

`EA_API_KEY` går också, men portalens nyckel ser allt, som en administratör –
använd den bara för prov.

`/health` svarar utan inloggning.

## Säkerhet

- **Promptinjektion.** Namn, beskrivningar och fältvärden är skrivna av
  människor och hämtade från andra källor. De kan innehålla text som försöker
  styra assistenten. Verktygen här kan bara läsa, men en assistent som också
  har skrivande verktyg någon annanstans kan luras att använda dem. Låt en
  människa godkänna skrivande verktygsanrop.
- **Det assistenten läser lämnar portalen.** Svaren går till AI-tjänsten som
  assistenten kör hos. Bestäm vilka tjänster som får användas innan servern
  görs nåbar för dem.
- **Öppna inte porten direkt mot internet.** Ställ servern bakom samma
  omvända proxy med TLS som portalen. Den lyssnar som förval bara på
  `127.0.0.1`.
- Anrop från en webbsida (`Origin`) avvisas om sidan inte står i
  `MCP_ALLOWED_ORIGINS`.

## Inte prövat

Servern är prövad med MCP-SDK:ns egen klient och mot en riktig portal i
lokalt läge. Inloggningen genom Entra från en riktig assistent (Microsoft 365
Copilot, Claude) är inte prövad – den kräver att servern nås utifrån och en
app-registrering för den.

## Test

```bash
npm test
```
