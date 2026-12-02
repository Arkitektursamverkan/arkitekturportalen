import React, { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Button, Stack, Typography } from "@mui/material";
import AddIcon from "@mui/icons-material/Add";
import { useRoleStore } from "@/store/roleStore";
import type { NodeType } from "@/types/graph";
import ProposeObjectDialog from "./ProposeObjectDialog";

/**
 * The heading over an object list, with **Ny** for whoever may add an object
 * of that type — and **Föreslå ny** for everyone else who is signed in. The button opens the ordinary form (/create) with the type
 * chosen – one way to create an object, reached from where the objects are.
 */
const ListHeader: React.FC<{ title: string; type: NodeType }> = ({ title, type }) => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  // The same question the form asks before it offers the type.
  const canCreate = useRoleStore((s) => s.typeAccess[type] === "edit");
  // Anyone signed in may propose one; an editor decides (ProposeObjectDialog).
  const signedIn = useRoleStore((s) => Boolean(s.id));
  const [proposing, setProposing] = useState(false);
  return (
    <Stack
      direction="row"
      sx={{ alignItems: "center", justifyContent: "space-between", p: 2, borderBottom: 1, borderColor: "divider" }}
    >
      <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>{title}</Typography>
      {canCreate && (
        <Button
          size="small"
          startIcon={<AddIcon />}
          sx={{ my: -0.5 }}
          onClick={() => navigate(`/create?type=${encodeURIComponent(type)}`)}
        >
          {t("common.new")}
        </Button>
      )}
      {!canCreate && signedIn && (
        <Button size="small" startIcon={<AddIcon />} sx={{ my: -0.5 }} onClick={() => setProposing(true)}>
          {t("propose.button")}
        </Button>
      )}
      <ProposeObjectDialog type={type} open={proposing} onClose={() => setProposing(false)} />
    </Stack>
  );
};

export default ListHeader;
