import React, { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import FieldInput from "./FieldInput";

vi.mock("@/api/directory", () => ({
  usePeopleSearch: (text: string) => ({
    data: text.trim().length >= 2
      ? [{ name: "David Berg", email: "david.berg@example.org", department: "IT" }]
      : [],
  }),
}));

const Fält: React.FC = () => {
  const [v, setV] = useState("");
  return <FieldInput label="Ägare" person value={v} onChange={setV} />;
};

describe("personfältet", () => {
  it("REGRESSION: träffarna ur katalogen visas medan namnet skrivs", async () => {
    render(<Fält />);
    const input = screen.getByLabelText("Ägare");
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "dav" } });
    await waitFor(() => expect(screen.getByText("David Berg")).toBeTruthy(), { timeout: 2000 });
    fireEvent.click(screen.getByText("David Berg"));
    expect((input as HTMLInputElement).value).toBe("David Berg");
  });
});
