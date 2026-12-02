import { describe, expect, it } from "vitest";
import { canCreateSomething } from "./roleStore";

describe("vem som får öppna Skapa objekt", () => {
  it("REGRESSION: en vanlig användare med rätt att lägga till en typ genom en grupp släpps in", () => {
    // Rollen är user, men gruppen ger Förvaltare på processer: knappen Ny
    // visades, och formuläret skickade användaren till startsidan.
    expect(canCreateSomething({ typeAccess: { Process: "edit", Application: "read" } })).toBe(true);
  });

  it("den som bara får läsa släpps inte in", () => {
    expect(canCreateSomething({ typeAccess: { Process: "read", Application: "none" } })).toBe(false);
    expect(canCreateSomething({ typeAccess: {} })).toBe(false);
  });
});
