/**
 * The flag dialog — one and the same wherever an object is flagged from: the
 * object panel, the process diagram, the process graph.
 *
 * Two things are done here:
 *
 *   - Raise a quality flag (`/nodes/{id}/flags`): information is incomplete,
 *     outdated or incorrect, or reality deviates from what is documented. A
 *     process can also have its diagram flagged. The flags show in the object
 *     panel and in the report of flagged objects, where an editor answers.
 *   - Set the field Kritisk. Whoever may edit the object writes the field
 *     itself, so the lists, the panel and the outage simulation follow. Anyone
 *     else leaves a flag proposing it.
 *
 * The dialog lists what is already flagged, so nobody flags the same thing twice.
 */
import { useEffect, useState } from "react";
import {
  Box, Button, Checkbox, Chip, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle,
  Divider, FormControl, FormControlLabel, FormLabel, Radio, RadioGroup, Stack, Switch, TextField, Typography,
} from "@mui/material";
import { useSnackbar } from "notistack";
import { useTranslation } from "react-i18next";
import { useNodePermissions } from "@/api/access";
import { useCreateFlag, useNodeFlags } from "@/api/flags";
import { useNode, useUpdateNode } from "@/api/nodes";
import { useRoleStore } from "@/store/roleStore";
import { FLAG_COLORS, flagTypesFor, type FlagType } from "@/types/graph";
import { canBeCritical } from "@/utils/outageSimulation";

interface Props {
  nodeId: string;
  nodeType: string;
  open: boolean;
  onClose: () => void;
}

export default function FlagDialog({ nodeId, nodeType, open, onClose }: Props) {
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const types = flagTypesFor(nodeType);
  const hasCritical = canBeCritical(nodeType);

  const { data: flags = [] } = useNodeFlags(open ? nodeId : undefined);
  const { data: node } = useNode(open && hasCritical ? nodeId : undefined);
  const { data: perms } = useNodePermissions(open && hasCritical ? nodeId : undefined);
  const isAdmin = useRoleStore((s) => s.isAdmin);
  const canEdit = isAdmin || Boolean(perms?.edit_object);
  const isCritical = Boolean(node?.is_critical);
  const alreadyProposed = flags.some((f) => f.flag_type === "CRITICAL_PROPOSED");

  const createFlag = useCreateFlag();
  const updateNode = useUpdateNode();
  const [typ, setTyp] = useState<FlagType | null>(null);
  const [text, setText] = useState("");
  // The switch as the user left it; null until touched, so it shows the field.
  const [critical, setCritical] = useState<boolean | null>(null);
  const [propose, setPropose] = useState(false);

  // What was started belongs to the object it was started on.
  useEffect(() => {
    setTyp(null);
    setText("");
    setCritical(null);
    setPropose(false);
  }, [nodeId, open]);

  const criticalChanged = canEdit && critical !== null && critical !== isCritical;
  const proposing = hasCritical && !canEdit && propose;
  const busy = createFlag.isPending || updateNode.isPending;
  const nothingToDo = !typ && !criticalChanged && !proposing;

  const save = async () => {
    const description = text.trim() || null;
    try {
      if (typ) await createFlag.mutateAsync({ nodeId, flag_type: typ, description });
      if (proposing) {
        // The text goes with the flag it was written for.
        await createFlag.mutateAsync({ nodeId, flag_type: "CRITICAL_PROPOSED", description: typ ? null : description });
      }
      if (typ || proposing) enqueueSnackbar(t("flags.createSuccess"), { variant: "success" });
    } catch {
      enqueueSnackbar(t("flags.createError"), { variant: "error" });
      return;
    }
    if (criticalChanged) {
      try {
        await updateNode.mutateAsync({ id: nodeId, is_critical: Boolean(critical) });
        enqueueSnackbar(t("flags.criticalSaved"), { variant: "success" });
      } catch {
        enqueueSnackbar(t("flags.criticalError"), { variant: "error" });
        return;
      }
    }
    onClose();
  };

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="xs">
      <DialogTitle>{t("flags.dialogTitle")}</DialogTitle>
      <DialogContent>
        <FormControl sx={{ mt: 0.5 }}>
          <FormLabel>{t("flags.what")}</FormLabel>
          <RadioGroup value={typ ?? ""} onChange={(e) => setTyp(e.target.value as FlagType)}>
            {types.map((ft) => (
              <FormControlLabel
                key={ft}
                value={ft}
                // A second click takes the choice back: Kritisk can be set without a flag.
                control={<Radio size="small" onClick={() => { if (typ === ft) setTyp(null); }} />}
                sx={{ alignItems: "flex-start", mt: 0.5 }}
                label={
                  <Box sx={{ pt: 0.75 }}>
                    <Typography variant="body2">{t(`flags.types.${ft}`)}</Typography>
                    <Typography variant="caption" sx={{ color: "text.secondary" }}>
                      {t(`flags.help.${ft}`)}
                    </Typography>
                  </Box>
                }
              />
            ))}
          </RadioGroup>
        </FormControl>
        <TextField
          fullWidth
          multiline
          minRows={2}
          size="small"
          sx={{ mt: 2 }}
          label={t("flags.description")}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={t("flags.descriptionPlaceholder")}
        />

        {hasCritical && (
          <Box sx={{ mt: 2 }}>
            <Divider sx={{ mb: 1.5 }} />
            <FormLabel sx={{ display: "block" }}>{t("critical.label")}</FormLabel>
            {canEdit ? (
              <>
                <FormControlLabel
                  control={
                    <Switch
                      size="small" color="error"
                      checked={critical ?? isCritical}
                      onChange={(e) => setCritical(e.target.checked)}
                    />
                  }
                  label={(critical ?? isCritical) ? t("critical.yes") : t("critical.no")}
                  sx={{ ml: 0, mt: 0.5 }}
                />
                <Typography variant="caption" sx={{ color: "text.secondary", display: "block" }}>
                  {t("critical.help")} {t("flags.criticalDirect")}
                </Typography>
              </>
            ) : isCritical ? (
              <Typography variant="body2" sx={{ mt: 0.5 }}>{t("critical.yes")}</Typography>
            ) : alreadyProposed ? (
              <Typography variant="body2" sx={{ mt: 0.5, color: "text.secondary" }}>
                {t("flags.criticalProposed")}
              </Typography>
            ) : (
              <>
                <FormControlLabel
                  control={<Checkbox size="small" checked={propose} onChange={(e) => setPropose(e.target.checked)} />}
                  label={<Typography variant="body2">{t("flags.criticalPropose")}</Typography>}
                />
                <Typography variant="caption" sx={{ color: "text.secondary", display: "block" }}>
                  {t("flags.criticalProposeHelp")}
                </Typography>
              </>
            )}
          </Box>
        )}

        {flags.length > 0 && (
          <Box sx={{ mt: 2 }}>
            <Typography variant="overline" sx={{ color: "text.secondary" }}>
              {t("flags.existing")}
            </Typography>
            <Stack spacing={0.75}>
              {flags.map((f) => (
                <Box key={f.id} sx={{ border: 1, borderColor: "divider", borderRadius: 1, p: 1 }}>
                  <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
                    <Chip size="small" label={t(`flags.types.${f.flag_type}`)} color={FLAG_COLORS[f.flag_type]} />
                    <Typography variant="caption" sx={{ color: "text.secondary" }}>
                      {new Date(f.created_at).toLocaleDateString()}
                      {f.created_by ? ` · ${f.created_by}` : ""}
                    </Typography>
                  </Stack>
                  {f.description && (
                    <Typography variant="body2" sx={{ mt: 0.5, whiteSpace: "pre-line" }}>
                      {f.description}
                    </Typography>
                  )}
                  {f.response && (
                    <Typography variant="body2" sx={{ mt: 0.5, color: "text.secondary", whiteSpace: "pre-line" }}>
                      {t("flags.answer")}: {f.response}
                    </Typography>
                  )}
                </Box>
              ))}
            </Stack>
          </Box>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{t("common.cancel")}</Button>
        <Button variant="contained" color="warning" disabled={busy || nothingToDo} onClick={save}>
          {busy ? <CircularProgress size={16} color="inherit" /> : t("flags.save")}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
