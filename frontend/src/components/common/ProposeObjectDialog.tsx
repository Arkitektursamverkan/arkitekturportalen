import React, { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSnackbar } from "notistack";
import {
  Alert, Button, Checkbox, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel,
  Stack, TextField, Typography,
} from "@mui/material";
import { useProposeObject, type SimilarEntry } from "@/api/objectProposals";
import type { NodeType } from "@/types/graph";
import SimilarObjects from "./SimilarObjects";

/**
 * Propose a new object — for whoever may not add one. The name is checked
 * against what is already there while it is typed; when something similar
 * turns up, the proposer says it is not one of those before sending. An
 * administrator or superuser then approves (the object is created) or rejects.
 */
const ProposeObjectDialog: React.FC<{ type: NodeType; open: boolean; onClose: () => void }> = ({ type, open, onClose }) => {
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const propose = useProposeObject();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [comment, setComment] = useState("");
  const [hits, setHits] = useState<SimilarEntry[]>([]);
  const [notAmong, setNotAmong] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) { setName(""); setDescription(""); setComment(""); setHits([]); setNotAmong(false); setError(null); }
  }, [open]);
  // A new set of look-alikes is a new question.
  useEffect(() => { setNotAmong(false); }, [hits.map((h) => h.id).join(",")]); // eslint-disable-line react-hooks/exhaustive-deps

  const send = async () => {
    setError(null);
    try {
      await propose.mutateAsync({
        node_type: type, name: name.trim(),
        description: description.trim() || null, comment: comment.trim() || null,
      });
      enqueueSnackbar(t("propose.sent"), { variant: "success" });
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : t("propose.failed"));
    }
  };

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm">
      <DialogTitle>{t("propose.title", { type: t(`nodeTypes.${type}`) })}</DialogTitle>
      <DialogContent>
        <Typography variant="body2" sx={{ color: "text.secondary", mb: 2 }}>{t("propose.intro")}</Typography>
        <Stack spacing={2}>
          <div>
            <TextField
              autoFocus fullWidth size="small" required label={t("common.name")}
              value={name} onChange={(e) => setName(e.target.value)}
            />
            <SimilarObjects type={type} name={name} onHits={setHits} />
            {hits.length > 0 && (
              <FormControlLabel
                sx={{ mt: 0.5 }}
                control={<Checkbox size="small" checked={notAmong} onChange={(e) => setNotAmong(e.target.checked)} />}
                label={<Typography variant="body2">{t("similar.notAmong")}</Typography>}
              />
            )}
          </div>
          <TextField
            fullWidth size="small" multiline minRows={2} label={t("common.description")}
            value={description} onChange={(e) => setDescription(e.target.value)}
          />
          <TextField
            fullWidth size="small" multiline minRows={2} label={t("propose.comment")}
            helperText={t("propose.commentHelp")}
            value={comment} onChange={(e) => setComment(e.target.value)}
          />
          {error && <Alert severity="error">{error}</Alert>}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{t("common.cancel")}</Button>
        <Button
          variant="contained"
          disabled={!name.trim() || propose.isPending || (hits.length > 0 && !notAmong)}
          onClick={send}
        >
          {t("propose.send")}
        </Button>
      </DialogActions>
    </Dialog>
  );
};

export default ProposeObjectDialog;
