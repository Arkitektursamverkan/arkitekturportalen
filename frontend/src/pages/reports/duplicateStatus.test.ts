import { describe, expect, it } from "vitest";
import { duplicateStatus } from "./duplicateStatus";

const o = (name: string) => ({ id: name, name, type: "Application", kopplingar: 0 });

describe("var ett par möjliga dubbletter står", () => {
  it("två objekt som finns är en möjlig dubblett", () => {
    expect(duplicateStatus({ a: o("Teams"), b: o("Microsoft Teams") })).toBe("mojlig");
  });

  it("ett par som lagts åt sidan är inte en dubblett", () => {
    expect(duplicateStatus({ a: o("A"), b: o("B"), beslut: { val: "avstå", av: null, när: "" } })).toBe("inte");
  });

  it("när det ena objektet är borta är paret åtgärdat – även om det lagts åt sidan", () => {
    expect(duplicateStatus({ a: o("A"), b: null })).toBe("atgardad");
    expect(duplicateStatus({ a: null, b: o("B"), beslut: { val: "avstå", av: null, när: "" } })).toBe("atgardad");
  });
});
