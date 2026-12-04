/**
 * The flag button as it sits on an object's graph: top right, to the left of
 * the zoom controls. Shown to signed-in users only — raising a flag needs a
 * known user. Opens the same dialog as the object panel.
 */
import { Box } from "@mui/material";
import { useRoleStore } from "@/store/roleStore";
import FlagButton from "./FlagButton";

interface Props {
  nodeId: string;
  nodeType: string;
}

export default function GraphFlagButton({ nodeId, nodeType }: Props) {
  // The id is set by UserSync once the user is known.
  const signedIn = useRoleStore((s) => Boolean(s.id));
  if (!signedIn) return null;
  return (
    <Box sx={{ position: "absolute", top: 12, right: 56, zIndex: 10 }}>
      <FlagButton nodeId={nodeId} nodeType={nodeType} />
    </Box>
  );
}

/** The same button inline, e.g. beside an object's heading. */
export function InlineFlagButton({ nodeId, nodeType }: Props) {
  const signedIn = useRoleStore((s) => Boolean(s.id));
  if (!signedIn) return null;
  return <FlagButton nodeId={nodeId} nodeType={nodeType} />;
}
