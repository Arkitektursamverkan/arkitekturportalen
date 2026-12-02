import React, { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, Box, Link, Typography } from "@mui/material";
import { useSimilarObjects, type SimilarEntry } from "@/api/objectProposals";
import { NODE_ROUTE } from "@/utils/nodeRoutes";

/**
 * "Finns den redan?" — what already goes by a name like the one being typed:
 * objects of the type, and proposals waiting for a decision. Advice to the
 * person typing, never a refusal; `onHits` tells the form whether to ask for
 * a confirmation before going on.
 */
const SimilarObjects: React.FC<{
  type: string;
  name: string;
  onHits?: (hits: SimilarEntry[]) => void;
  /** An id to leave out – the proposal being decided is not its own look-alike. */
  exclude?: string;
}> = ({ type, name, onHits, exclude }) => {
  const { t } = useTranslation();
  // Wait for a pause in the typing before asking.
  const [asked, setAsked] = useState(name);
  useEffect(() => {
    const id = window.setTimeout(() => setAsked(name), 350);
    return () => window.clearTimeout(id);
  }, [name]);
  const { data } = useSimilarObjects(type, asked);
  const hits = (asked.trim().length >= 2 ? data ?? [] : []).filter((h) => h.id !== exclude);
  useEffect(() => { onHits?.(hits); }, [hits.map((h) => h.id).join(",")]); // eslint-disable-line react-hooks/exhaustive-deps
  if (hits.length === 0) return null;
  const route = NODE_ROUTE[type];
  return (
    <Alert severity="warning" sx={{ mt: 1 }}>
      <Typography variant="body2" sx={{ fontWeight: 600 }}>{t("similar.title")}</Typography>
      <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
        {hits.map((h) => (
          <li key={`${h.kind}-${h.id}`}>
            {h.kind === "object" && route ? (
              <Link href={`${route}?id=${h.id}`} target="_blank" rel="noopener">{h.name}</Link>
            ) : (
              <span>{h.name}</span>
            )}
            {h.kind === "proposal" && (
              <Typography component="span" variant="caption" sx={{ color: "text.secondary" }}> – {t("similar.pending")}</Typography>
            )}
          </li>
        ))}
      </Box>
    </Alert>
  );
};

export default SimilarObjects;
