import { describe, expect, it } from "vitest";
import type { EdgeRead, NodeRead } from "@/types/graph";
import { buildOutageModel, rankOutages, simulateOutage, summarize } from "./outageSimulation";

const node = (id: string, type: string, extra: Partial<NodeRead> = {}): NodeRead => ({
  id, name: id, type, external_source: "NONE", archived: false, attributes: {},
  created_at: "", updated_at: "", ...extra,
} as NodeRead);

let edgeNo = 0;
const edge = (source_id: string, type: string, target_id: string, attributes: Record<string, unknown> = {}): EdgeRead => ({
  id: `e${++edgeNo}`, source_id, target_id, type, attributes, created_at: "", updated_at: "",
} as EdgeRead);

// Entra ← Momentum ← (Hyra, Felanmälan);  Momentum → Agresso (integration) ← Bokföring
const nodes = [
  node("Entra", "TechnologyComponent"),
  node("Server1", "Server"),
  node("Momentum", "Application", { is_critical: true }),
  node("Agresso", "Application"),
  node("Intranät", "Application"),
  node("Hyra", "Process", { is_critical: true }),
  node("Felanmälan", "Process"),
  node("Bokföring", "Process", { is_critical: true }),
  node("Nyheter", "Process"),
  node("Hyresgäster", "InformationSource", { is_critical: true }),
  node("Kund", "InformationObject"),
];
const edges = [
  edge("Momentum", "RUNS_ON", "Entra"),
  edge("Entra", "RUNS_ON", "Server1"),
  edge("Momentum", "SUPPORTS", "Hyra"),
  edge("Momentum", "SUPPORTS", "Felanmälan"),
  edge("Momentum", "CONTAINS", "Hyresgäster"),
  edge("Hyresgäster", "REALIZES", "Kund"),
  edge("Momentum", "INTEGRATES_WITH", "Agresso", { direction: "SOURCE_TO_TARGET" }),
  edge("Agresso", "SUPPORTS", "Bokföring"),
  edge("Agresso", "INTEGRATES_WITH", "Intranät", { direction: "SOURCE_TO_TARGET" }),
  edge("Intranät", "SUPPORTS", "Nyheter"),
  edge("Nyheter", "USES", "Kund"),
];
const model = buildOutageModel(nodes, edges);
const outcome = (failed: string[], integrations = true) =>
  Object.fromEntries(simulateOutage(model, failed, { integrations }).map((a) => [a.node.id, a.impact]));

describe("avbrottssimulering", () => {
  it("följer beroendena från en teknikkomponent till processerna", () => {
    expect(outcome(["Entra"], false)).toEqual({
      Momentum: "down", Hyra: "down", Felanmälan: "down", Hyresgäster: "down", Kund: "down",
    });
  });

  it("börjar längre ned: servern tar med sig komponenten", () => {
    expect(outcome(["Server1"], false)).toMatchObject({ Entra: "down", Momentum: "down", Hyra: "down" });
  });

  it("stör mottagaren av en integration ett steg, inte vidare", () => {
    const result = outcome(["Momentum"]);
    expect(result.Agresso).toBe("degraded");
    expect(result.Bokföring).toBe("degraded");
    // Agresso → Intranät är ett andra integrationssteg.
    expect(result.Intranät).toBeUndefined();
    expect(result.Nyheter).toBeUndefined();
  });

  it("följer integrationens riktning", () => {
    // Agresso tar emot från Momentum; Momentum märker inget när Agresso är nere.
    expect(outcome(["Agresso"]).Momentum).toBeUndefined();
    expect(outcome(["Agresso"]).Intranät).toBe("degraded");
  });

  it("stannar vid informationsobjektet", () => {
    // Nyheter använder Kund, men Kund finns på fler ställen än i den källa som föll.
    expect(outcome(["Hyresgäster"])).toEqual({ Kund: "down" });
  });

  it("visar vägen från det som föll", () => {
    const hyra = simulateOutage(model, ["Server1"]).find((a) => a.node.id === "Hyra")!;
    expect(hyra.path.map((n) => n.id)).toEqual(["Server1", "Entra", "Momentum", "Hyra"]);
  });

  it("tar inte med det som föll, och nere går före störd", () => {
    const result = outcome(["Momentum", "Agresso"]);
    expect(result.Momentum).toBeUndefined();
    expect(result.Agresso).toBeUndefined();
    expect(result.Bokföring).toBe("down");
  });

  it("hoppar över arkiverat och strukturprocesser", () => {
    const m = buildOutageModel(
      [node("A", "Application"), node("Gammal", "Process", { archived: true }), node("Rubrik", "Process", { is_structure: true }), node("P", "Process")],
      [edge("A", "SUPPORTS", "Gammal"), edge("A", "SUPPORTS", "Rubrik"), edge("A", "SUPPORTS", "P")],
    );
    expect(simulateOutage(m, ["A"]).map((a) => a.node.id)).toEqual(["P"]);
  });

  it("räknar de kritiska", () => {
    expect(summarize(simulateOutage(model, ["Entra"]))).toEqual({
      processes: 3, criticalProcesses: 2, critical: 4, total: 7,
    });
  });

  it("rangordnar avbrotten efter kritiska processer", () => {
    const ranking = rankOutages(model);
    expect(ranking.slice(0, 3).map((r) => r.node.id).sort()).toEqual(["Entra", "Momentum", "Server1"]);
    expect(ranking[0].criticalProcesses).toBe(2);
    // Intranät drar bara med sig Nyheter.
    expect(ranking.find((r) => r.node.id === "Intranät")).toMatchObject({ processes: 1, criticalProcesses: 0 });
  });
});
