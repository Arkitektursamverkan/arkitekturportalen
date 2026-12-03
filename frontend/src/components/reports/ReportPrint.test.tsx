import { describe, expect, it } from "vitest";
import { isReportPath } from "@/config/reportCatalog";
import { pageRule, printTitle } from "./ReportPrint";

describe("printTitle", () => {
  it("names the printout after the report and the day", () => {
    expect(printTitle("  Avbrotts\n simulering ", "2026-12-03", "EA-portalen")).toBe("Avbrotts simulering 2026-12-03");
  });
  it("keeps the page's own title when the report has no heading", () => {
    expect(printTitle("", "2026-12-03", "EA-portalen")).toBe("EA-portalen");
    expect(printTitle(undefined, "2026-12-03", "EA-portalen")).toBe("EA-portalen");
  });
});

describe("isReportPath", () => {
  it("is true for built-in, published and own reports", () => {
    expect(isReportPath("/reports/outage")).toBe(true);
    expect(isReportPath("/reports/published/abc")).toBe(true);
    expect(isReportPath("/reports/egna/eventuella-dubbletter")).toBe(true);
  });
  it("is false for the overview and for other pages", () => {
    expect(isReportPath("/reports")).toBe(false);
    expect(isReportPath("/reports/")).toBe(false);
    expect(isReportPath("/systems")).toBe(false);
    expect(isReportPath("/reports/egna/")).toBe(false);
  });
});

describe("pageRule", () => {
  it("turns the sheet", () => {
    expect(pageRule("landscape")).toContain("A4 landscape");
    expect(pageRule("portrait")).toContain("A4 portrait");
  });
});
