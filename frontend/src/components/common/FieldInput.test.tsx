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

vi.mock("@/api/nodes", () => ({
  useAttributeValues: () => ({ data: ["Aareon", "Microsoft"] }),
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

  it("ett fält med förslag visar värden som redan används, och tar emot ett nytt", async () => {
    const Lev: React.FC = () => {
      const [v, setV] = useState("");
      return <FieldInput label="Leverantör" suggest="leverantör" value={v} onChange={setV} />;
    };
    render(<Lev />);
    const input = screen.getByLabelText("Leverantör") as HTMLInputElement;
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "aa" } });
    await waitFor(() => expect(screen.getByText("Aareon")).toBeTruthy());
    expect(screen.queryByText("Microsoft")).toBeNull();
    fireEvent.click(screen.getByText("Aareon"));
    expect(input.value).toBe("Aareon");
    fireEvent.change(input, { target: { value: "Ny leverantör AB" } });
    expect(input.value).toBe("Ny leverantör AB");
  });
});
