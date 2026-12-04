/**
 * The flag button: opens the flag dialog for an object and shows how many
 * flags are raised on it. The same dialog as the object panel opens.
 */
import { useState } from "react";
import { Badge, IconButton, Tooltip } from "@mui/material";
import FlagIcon from "@mui/icons-material/Flag";
import { useTranslation } from "react-i18next";
import { useNodeFlags } from "@/api/flags";
import FlagDialog from "./FlagDialog";

interface Props {
  nodeId: string;
  nodeType: string;
}

export default function FlagButton({ nodeId, nodeType }: Props) {
  const { t } = useTranslation();
  const { data: flags = [] } = useNodeFlags(nodeId);
  const [open, setOpen] = useState(false);

  return (
    <>
      <Tooltip
        title={flags.length ? `${t("flags.addFlag")} · ${t("flags.count", { count: flags.length })}` : t("flags.addFlag")}
      >
        <IconButton
          size="small"
          color="warning"
          onClick={() => setOpen(true)}
          sx={{ bgcolor: "background.paper" }}
          aria-label={t("flags.addFlag")}
        >
          <Badge badgeContent={flags.length} color="warning" overlap="circular">
            <FlagIcon fontSize="small" />
          </Badge>
        </IconButton>
      </Tooltip>
      <FlagDialog nodeId={nodeId} nodeType={nodeType} open={open} onClose={() => setOpen(false)} />
    </>
  );
}
