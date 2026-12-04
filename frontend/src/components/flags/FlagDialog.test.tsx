import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import FlagDialog from "./FlagDialog";
import { flagTypesFor } from "@/types/graph";

const createFlag = vi.fn().mockResolvedValue({});
const updateNode = vi.fn().mockResolvedValue({});
let mayEdit = true;
let isCritical = false;

vi.mock("@/api/flags", () => ({
  useNodeFlags: () => ({ data: [] }),
  useCreateFlag: () => ({ mutateAsync: createFlag, isPending: false }),
}));
vi.mock("@/api/nodes", () => ({
  useNode: () => ({ data: { is_critical: isCritical } }),
  useUpdateNode: () => ({ mutateAsync: updateNode, isPending: false }),
}));
vi.mock("@/api/access", () => ({ useNodePermissions: () => ({ data: { edit_object: mayEdit } }) }));
vi.mock("@/store/roleStore", () => ({ useRoleStore: (pick: (s: { isAdmin: boolean }) => unknown) => pick({ isAdmin: false }) }));
vi.mock("notistack", () => ({ useSnackbar: () => ({ enqueueSnackbar: vi.fn() }) }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (k: string) => k }) }));

const open = (nodeType: string) =>
  render(<FlagDialog nodeId="n1" nodeType={nodeType} open onClose={() => {}} />);
const save = () => fireEvent.click(screen.getByRole("button", { name: "flags.save" }));

describe("FlagDialog", () => {
  beforeEach(() => {
    createFlag.mockClear();
    updateNode.mockClear();
    mayEdit = true;
    isCritical = false;
  });
  afterEach(cleanup);

  it("offers a deviation on every object type, and the diagram flag on a process only", () => {
    expect(flagTypesFor("Application")).toContain("DEVIATION");
    expect(flagTypesFor("Server")).toContain("DEVIATION");
    expect(flagTypesFor("Process")).toContain("PROCESS_DEVIATION");
    expect(flagTypesFor("Process")).toContain("PROCESS_IMAGE_WRONG");
    expect(flagTypesFor("Application")).not.toContain("PROCESS_IMAGE_WRONG");
  });

  it("raises a deviation on an application", async () => {
    open("Application");
    fireEvent.click(screen.getByRole("radio", { name: /flags.types.DEVIATION/ }));
    save();
    await waitFor(() => expect(createFlag).toHaveBeenCalledWith({ nodeId: "n1", flag_type: "DEVIATION", description: null }));
    expect(updateNode).not.toHaveBeenCalled();
  });

  it("writes Kritisk to the object for whoever may edit it — no flag needed", async () => {
    open("Application");
    expect((screen.getByRole("button", { name: "flags.save" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("switch"));
    save();
    await waitFor(() => expect(updateNode).toHaveBeenCalledWith({ id: "n1", is_critical: true }));
    expect(createFlag).not.toHaveBeenCalled();
  });

  it("shows the field as it is, and can take the mark away", async () => {
    isCritical = true;
    open("Process");
    expect((screen.getByRole("switch") as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole("switch"));
    save();
    await waitFor(() => expect(updateNode).toHaveBeenCalledWith({ id: "n1", is_critical: false }));
  });

  it("lets a reader propose Kritisk as a flag instead", async () => {
    mayEdit = false;
    open("Application");
    expect(screen.queryByRole("switch")).toBeNull();
    fireEvent.click(screen.getByRole("checkbox"));
    save();
    await waitFor(() =>
      expect(createFlag).toHaveBeenCalledWith({ nodeId: "n1", flag_type: "CRITICAL_PROPOSED", description: null }));
    expect(updateNode).not.toHaveBeenCalled();
  });
});
