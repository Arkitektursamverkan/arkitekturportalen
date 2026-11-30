import assert from "node:assert/strict";
import { test } from "node:test";
import { beskrivProcess, beskrivSkiss, texterUrSvg } from "./processbilder.js";

const nod = (id, typ, etikett, x, y = 0) => ({ id, typ, etikett, x, y, w: 10, h: 10 });
const kant = (källa, mål, typ = "flode", extra = {}) => ({ id: `${källa}-${mål}`, källa, mål, typ, ...extra });

// Start → Granska → (Ja) Godkänn → Klart, (Nej) Rätta → tillbaka till Granska.
const SCEN = {
  noder: [
    nod("klart", "vo", "Klart", 500), nod("ratta", "aktivitet", "Rätta", 300, 100), nod("godkann", "aktivitet", "Godkänn", 400),
    nod("val", "regel", "Rätt?", 300), nod("granska", "aktivitet", "Granska", 200), nod("start", "vo", "Start", 100),
    nod("r1", "roll", "Handläggare", 200, -50), nod("r2", "roll", "Chef", 400, -50), nod("a1", "applikation", "Ekonomi", 200, 50),
    nod("k1", "krav", "Inom två dagar", 400, 50), nod("ensam", "roll", "Används inte", 900),
  ],
  kanter: [
    kant("start", "granska"), kant("granska", "val"), kant("val", "godkann", "flode", { etikett: "Ja" }), kant("val", "ratta", "flode", { etikett: "Nej" }),
    kant("ratta", "granska"), kant("godkann", "klart"),
    kant("r1", "granska", "huki", { markör: "ap-arrow-huki-U" }), kant("r2", "godkann", "huki", { markör: "ap-arrow-huki-H" }), kant("r1", "godkann", "huki", { markör: "ap-arrow-huki-I" }),
    kant("granska", "a1", "samverkar"), kant("k1", "godkann", "adresserar"), kant("saknas", "granska"),
  ],
  steg: { granska: { typ: "aktivitet", text: "Granska underlaget" } },
};

test("stegen kommer i flödets ordning, också genom en slinga", () => {
  const r = beskrivProcess(SCEN);
  assert.deepEqual(r.steg.map((s) => [s.steg, s.typ, s.text]), [
    [1, "Verksamhetsobjekt", "Start"], [2, "Aktivitet", "Granska underlaget"], [3, "Regel", "Rätt?"],
    [4, "Aktivitet", "Rätta"], [5, "Aktivitet", "Godkänn"], [6, "Verksamhetsobjekt", "Klart"],
  ]);
});

test("roller med ansvar, applikationer, krav och vägval hamnar på sitt steg", () => {
  const r = beskrivProcess(SCEN);
  const [, granska, val, , godkänn] = r.steg;
  assert.deepEqual(granska.roller, [{ namn: "Handläggare", ansvar: "Utför" }]);
  assert.deepEqual(granska.applikationer, ["Ekonomi"]);
  assert.deepEqual(val.går_till, [{ steg: 5, text: "Godkänn", när: "Ja" }, { steg: 4, text: "Rätta", när: "Nej" }]);
  assert.deepEqual(godkänn.roller, [{ namn: "Chef", ansvar: "Huvudansvar" }, { namn: "Handläggare", ansvar: "Informeras" }]);
  assert.deepEqual(godkänn.annat, [{ typ: "Krav", text: "Inom två dagar" }]);
  assert.deepEqual(r.roller, ["Chef", "Handläggare"]);
  assert.deepEqual(r.applikationer, ["Ekonomi"]);
});

test("en bild utan flödespilar ger stegen i läsordning", () => {
  const r = beskrivProcess({ noder: [nod("b", "activity", "Sedan", 200), nod("a", "activity", "Först", 100), nod("r", "roll", "Någon", 100, -50)], kanter: [kant("r", "a", "huki", { markör: "ap-arrow-huki-U" })] });
  assert.deepEqual(r.steg.map((s) => s.text), ["Först", "Sedan"]);
  assert.deepEqual(r.steg[0].roller, [{ namn: "Någon", ansvar: "Utför" }]);
  assert.deepEqual(beskrivProcess({}), { steg: [], roller: [], applikationer: [] });
});

test("texterna ur en ritad bild: taggar bort, tecken avkodade, tomma rader bort", () => {
  const svg = '<svg><text x="1">Fil &amp; <tspan>mapp</tspan></text><rect/><text>  </text><text>R&#229;d &lt;3 &#x1F600; &okänd;</text></svg>';
  assert.deepEqual(texterUrSvg(svg), ["Fil & mapp", "Råd <3 😀 &okänd;"]);
  assert.deepEqual(texterUrSvg(undefined), []);
});

test("en skiss med flera lager visar lagren först och texterna per lager", () => {
  const scen = { lager: [{ namn: "Applikationer", bakgrund: "<text>Portalen</text><text>Arkitekten</text>" }, { namn: "Data", bakgrund: "<text>Databas</text>" }] };
  assert.deepEqual(beskrivSkiss(scen).lager, [{ namn: "Applikationer", antal_texter: 2 }, { namn: "Data", antal_texter: 1 }]);
  assert.deepEqual(beskrivSkiss(scen, "data"), { lager: "Data", antal_texter: 1, texter: ["Databas"] });
  assert.deepEqual(beskrivSkiss(scen, "appl").texter, ["Portalen", "Arkitekten"]);
  assert.throws(() => beskrivSkiss(scen, "finns inte"), /Lagren är: Applikationer; Data/);
  assert.deepEqual(beskrivSkiss({ bakgrund: "<text>Ensam</text>" }), { antal_texter: 1, texter: ["Ensam"] });
  const lång = { bakgrund: "<text>x</text>".repeat(450) };
  assert.equal(beskrivSkiss(lång).texter.length, 400);
  assert.equal(beskrivSkiss(lång).avkortad, true);
});
