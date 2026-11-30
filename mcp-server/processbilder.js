/**
 * Läsverktyg för processbilderna ur Arkitekten: affärsprocesser,
 * systemprocesser och systemskisser.
 *
 * Bilderna läses genom PORTALEN (`/arkflows`), inte ur Arkitekten: där gäller
 * redan personens behörighet – vilka processer och applikationer personen får
 * se, rätten att se systemskisser och skyddsklasserna för klassade bilder.
 * Det som finns här är alltså det som är publicerat till portalen; utkast och
 * personers egna processer i Arkitekten når aldrig hit.
 *
 * En bild kommer som en färdigritad scen (noder, kanter, lager). Verktygen
 * gör om den till text en assistent kan läsa: stegen i ordning, vem som gör
 * vad och vilka applikationer som används.
 */
import { z } from "zod";
import { ApiFel, kort, LÄSER, skyddad } from "./gemensamt.js";

const FAMILJER = { affarsprocess: "Affärsprocess", flodesschema: "Systemprocess", systemskiss: "Systemskiss" };
const STEGTYPER = {
  process: "Process", aktivitet: "Aktivitet", activity: "Aktivitet", vo: "Verksamhetsobjekt", regel: "Regel",
  roll: "Roll", intressent: "Intressent", applikation: "Applikation", arkiv: "Arkiv", krav: "Krav", tid: "Tid", forum: "Forum",
  decision: "Beslut", start: "Start", end: "Slut",
};
const ANSVAR = { H: "Huvudansvar", U: "Utför", K: "Konsulteras", I: "Informeras" };
// Det som hör till ett steg utan att själv vara ett steg i flödet.
const HÄNGS_PÅ = new Set(["roll", "intressent", "applikation", "arkiv", "krav", "tid", "forum"]);
const MAX_TEXTER = 400;

const familjnamn = (f) => FAMILJER[f] ?? f ?? "";
const typnamn = (t) => STEGTYPER[t] ?? t ?? "";

const sammanfattaBild = (f) => ({
  id: f.id,
  namn: f.name,
  slag: familjnamn(f.familj),
  ...(f.prefix ? { nummer: f.prefix } : {}),
  ...(f.status ? { status: f.status } : {}),
  ...(f.beteckning ? { version: f.beteckning } : {}),
  ...(f.ea_nod_id ? { publicerad_på_objekt: f.ea_nod_id } : {}),
  ...(f.ägare ? { ägare: f.ägare } : {}),
  ...(f.beskrivning && f.beskrivning !== f.name ? { beskrivning: kort(f.beskrivning) } : {}),
  ...(f.ursprung?.system ? { kommer_från: f.ursprung.system } : {}),
  ...(f.saved_at ? { sparad: f.saved_at } : {}),
});

const ENTITETER = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const avkoda = (t) => t.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (hel, kod) => {
  if (kod[0] !== "#") return ENTITETER[kod.toLowerCase()] ?? hel;
  const n = kod[1].toLowerCase() === "x" ? parseInt(kod.slice(2), 16) : parseInt(kod.slice(1), 10);
  return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : hel;
});

/** Textraderna i en färdigritad bild, i den ordning de står i filen. */
export function texterUrSvg(svg) {
  const ut = [];
  for (const m of (svg ?? "").matchAll(/<text\b[^>]*>([\s\S]*?)<\/text>/g)) {
    const rad = avkoda(m[1].replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
    if (rad) ut.push(rad);
  }
  return ut;
}

/** Stegen i den ordning flödet går: varje steg efter dem som leder till det. */
function ordna(ider, kanter, läge) {
  const läsordning = (a, b) => läge(a).x - läge(b).x || läge(a).y - läge(b).y;
  const in_ = new Map(ider.map((id) => [id, 0]));
  const ut = new Map(ider.map((id) => [id, []]));
  for (const k of kanter) {
    in_.set(k.mål, in_.get(k.mål) + 1);
    ut.get(k.källa).push(k.mål);
  }
  const kvar = new Set(ider);
  const redo = ider.filter((id) => in_.get(id) === 0).sort(läsordning);
  const ordnade = [];
  while (kvar.size) {
    // En slinga har ingen början: ta då det som står först i bilden.
    if (!redo.length) redo.push([...kvar].sort(läsordning)[0]);
    const id = redo.shift();
    if (!kvar.delete(id)) continue;
    ordnade.push(id);
    const nya = [];
    for (const mål of ut.get(id)) {
      in_.set(mål, in_.get(mål) - 1);
      if (in_.get(mål) <= 0 && kvar.has(mål)) nya.push(mål);
    }
    redo.push(...nya.sort(läsordning));
    redo.sort(läsordning);
  }
  return ordnade;
}

/** En process som text: stegen i ordning, med roller, applikationer och vägval. */
export function beskrivProcess(scen) {
  const noder = new Map((scen.noder ?? []).map((n) => [n.id, n]));
  const text = (id) => scen.steg?.[id]?.text || noder.get(id)?.etikett || "";
  const kanter = (scen.kanter ?? []).filter((k) => noder.has(k.källa) && noder.has(k.mål));
  const flöde = kanter.filter((k) => k.typ === "flode");
  const iFlödet = new Set(flöde.flatMap((k) => [k.källa, k.mål]));
  // Utan flödespilar (t.ex. en översikt) är allt utom det som hängs på ett steg självt ett steg.
  const stegIder = iFlödet.size ? [...iFlödet] : [...noder.keys()].filter((id) => !HÄNGS_PÅ.has(noder.get(id).typ));
  const stegmängd = new Set(stegIder);
  const ordning = ordna(stegIder, flöde, (id) => noder.get(id));
  const nr = new Map(ordning.map((id, i) => [id, i + 1]));

  const hängerPå = new Map(ordning.map((id) => [id, []]));
  for (const k of kanter) {
    if (k.typ === "flode") continue;
    const [steg, annan] = stegmängd.has(k.mål) ? [k.mål, k.källa] : stegmängd.has(k.källa) ? [k.källa, k.mål] : [];
    if (!steg || stegmängd.has(annan)) continue;
    hängerPå.get(steg).push({ nod: noder.get(annan), kant: k });
  }

  const steg = ordning.map((id) => {
    const n = noder.get(id);
    const roller = [], applikationer = [], annat = [];
    for (const { nod, kant } of hängerPå.get(id)) {
      const namn = text(nod.id);
      if (nod.typ === "roll" || nod.typ === "intressent") {
        const bokstav = /huki-([HUKI])$/.exec(kant.markör ?? "")?.[1];
        roller.push({ namn, ...(bokstav ? { ansvar: ANSVAR[bokstav] } : {}), ...(nod.typ === "intressent" ? { intressent: true } : {}) });
      } else if (nod.typ === "applikation") applikationer.push(namn);
      else annat.push({ typ: typnamn(nod.typ), text: namn });
    }
    const vidare = flöde.filter((k) => k.källa === id).map((k) => ({ steg: nr.get(k.mål), text: text(k.mål), ...(k.etikett ? { när: k.etikett } : {}) }));
    return {
      steg: nr.get(id),
      typ: typnamn(n.typ),
      text: text(id),
      ...(roller.length ? { roller } : {}),
      ...(applikationer.length ? { applikationer } : {}),
      ...(annat.length ? { annat } : {}),
      ...(vidare.length ? { går_till: vidare } : {}),
    };
  });

  const unika = (lista) => [...new Set(lista)].sort((a, b) => a.localeCompare(b, "sv"));
  return {
    steg,
    roller: unika(steg.flatMap((s) => (s.roller ?? []).map((r) => r.namn))),
    applikationer: unika(steg.flatMap((s) => s.applikationer ?? [])),
  };
}

/** En systemskiss som text: lagren, och texterna i ett lager (eller i hela bilden när den saknar lager). */
export function beskrivSkiss(scen, valtLager) {
  const lager = scen.lager ?? [];
  const rader = (svg) => {
    const alla = texterUrSvg(svg);
    return { antal_texter: alla.length, texter: alla.slice(0, MAX_TEXTER), ...(alla.length > MAX_TEXTER ? { avkortad: true } : {}) };
  };
  if (!lager.length) return rader(scen.bakgrund);
  const namnen = lager.map((l) => l.namn);
  if (valtLager === undefined) {
    if (lager.length === 1) return { lager: namnen, ...rader(lager[0].bakgrund) };
    return { lager: lager.map((l) => ({ namn: l.namn, antal_texter: texterUrSvg(l.bakgrund).length })), anvisning: "Ange lager för att läsa texterna i ett lager." };
  }
  const sökt = valtLager.trim().toLowerCase();
  const träff = lager.find((l) => (l.namn ?? "").toLowerCase() === sökt) ?? lager.find((l) => (l.namn ?? "").toLowerCase().includes(sökt));
  if (!träff) throw new ApiFel(404, `Skissen har inget lager som heter så. Lagren är: ${namnen.join("; ")}`);
  return { lager: träff.namn, ...rader(träff.bakgrund) };
}

export function registreraProcessbilder(server, api) {
  server.registerTool("lista_processbilder", {
    title: "Lista processbilder",
    description: "Listar processbilderna som är publicerade i portalen: affärsprocesser, systemprocesser (flödesscheman för en applikation) och systemskisser. Sök på namn eller processnummer, eller ange ett objekts id för att se bilderna som hör till en process, applikation eller server.",
    inputSchema: {
      text: z.string().trim().max(200).optional().describe("Ord i namnet eller ett processnummer, t.ex. 4.2."),
      slag: z.enum(Object.keys(FAMILJER)).optional().describe("affarsprocess, flodesschema (systemprocess) eller systemskiss."),
      objekt_id: z.string().uuid().optional().describe("Bara bilder publicerade på det här objektet (id från sok_objekt)."),
      max: z.number().int().min(1).max(300).default(50).describe("Högsta antal."),
    },
    annotations: LÄSER,
  }, skyddad(async ({ text, slag, objekt_id, max = 50 }) => {
    const { flows = [] } = await api("/arkflows");
    const sökt = (text ?? "").toLowerCase();
    const urval = flows.filter((f) =>
      (!slag || f.familj === slag) &&
      (!objekt_id || f.ea_nod_id === objekt_id) &&
      (!sökt || `${f.name}\n${f.prefix ?? ""}\n${f.beskrivning ?? ""}`.toLowerCase().includes(sökt)));
    return { antal: urval.length, ...(urval.length > max ? { visar: max } : {}), bilder: urval.slice(0, max).map(sammanfattaBild) };
  }));

  server.registerTool("visa_processbild", {
    title: "Visa en processbild som text",
    description: "Läser en processbild. En process ges som steg i den ordning flödet går, med roller och deras ansvar (huvudansvar, utför, konsulteras, informeras), applikationer som används, regler, krav och vägval. En systemskiss ges som sina lager; ange lager för att läsa texterna i ett av dem.",
    inputSchema: {
      id: z.string().regex(/^[A-Za-z0-9._-]{1,200}$/).describe("Bildens id, från lista_processbilder."),
      lager: z.string().trim().min(1).max(200).optional().describe("För en systemskiss: namnet på lagret att läsa."),
    },
    annotations: LÄSER,
  }, skyddad(async ({ id, lager }) => {
    const bild = await api(`/arkflows/${encodeURIComponent(id)}`);
    const scen = bild.scen ?? {};
    const revision = scen.revision ?? {};
    return {
      ...sammanfattaBild(bild),
      ...(revision.klassning?.namn ? { klassning: revision.klassning.namn } : {}),
      ...(revision.ändradAv ? { ändrad_av: revision.ändradAv } : {}),
      ...(bild.familj === "systemskiss" ? beskrivSkiss(scen, lager) : beskrivProcess(scen)),
    };
  }));
}
