/**
 * An own report of the kind **dubbletter** – pairs of objects that may be the
 * same thing. The report merges nothing: it is a list to work through. A pair
 * where one object is gone counts as dealt with; an administrator can put a
 * pair aside as "inte dubblett".
 */
import React, { useMemo, useState } from "react";
import {
  Alert, Box, Button, Chip, CircularProgress, Collapse, FormControl, IconButton, InputLabel, Link, MenuItem, Paper,
  Select, Stack, TextField, ToggleButton, ToggleButtonGroup, Tooltip, Typography,
} from "@mui/material";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import ChevronRightIcon from "@mui/icons-material/ChevronRight";
import UndoIcon from "@mui/icons-material/Undo";
import { useSnackbar } from "notistack";
import { useTranslation } from "react-i18next";
import { Link as RouterLink, useParams } from "react-router-dom";
import { useCustomReport, useDecide, type DuplicateObject, type DuplicateRow } from "@/api/customReports";
import { NODE_COLORS } from "@/config/graphConfig";
import { NODE_ROUTE } from "@/utils/nodeRoutes";
import { useRoleStore } from "@/store/roleStore";
import LoadingSpinner from "@/components/common/LoadingSpinner";
import type { NodeType } from "@/types/graph";
import { DUPLICATE_STATUSES, duplicateStatus, type DuplicateStatus } from "./duplicateStatus";

const TOM = "__alla__";
const SÄKERHETSORDNING = ["hög", "medel", "låg"];
const STATUS_FÄRG: Record<DuplicateStatus, "info" | "success" | "default"> = { mojlig: "info", atgardad: "success", inte: "default" };

function Objekt({ o }: { o: DuplicateObject }) {
  const { t } = useTranslation();
  if (!o) {
    return (
      <Typography variant="body2" sx={{ color: "text.secondary", fontStyle: "italic" }}>
        {t("customReports.duplicates.gone")}
      </Typography>
    );
  }
  const väg = NODE_ROUTE[o.type];
  return (
    <Box sx={{ minWidth: 0 }}>
      {väg ? (
        <Link component={RouterLink} to={`${väg}?id=${o.id}`} underline="hover" variant="body2" sx={{ fontWeight: 600, overflowWrap: "anywhere" }}>
          {o.name}
        </Link>
      ) : (
        <Typography variant="body2" sx={{ fontWeight: 600, overflowWrap: "anywhere" }}>{o.name}</Typography>
      )}
      <Stack direction="row" spacing={0.5} sx={{ alignItems: "center" }}>
        <Box sx={{ width: 8, height: 8, borderRadius: "50%", bgcolor: NODE_COLORS[o.type as NodeType] ?? "grey.500" }} />
        <Typography variant="caption" sx={{ color: "text.secondary" }}>
          {t(`nodeTypes.${o.type}`, { defaultValue: o.type })} · {t("customReports.duplicates.connections", { count: o.kopplingar })}
        </Typography>
      </Stack>
    </Box>
  );
}

const DuplicateReport: React.FC = () => {
  const { key } = useParams<{ key: string }>();
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const { isAdmin } = useRoleStore();
  const { data: report, isLoading, error } = useCustomReport(key);
  const decide = useDecide(key ?? "");

  const [sök, setSök] = useState("");
  const [statusar, setStatusar] = useState<DuplicateStatus[]>(["mojlig"]);
  const [grupp, setGrupp] = useState(TOM);
  const [säkerhet, setSäkerhet] = useState(TOM);
  const [typ, setTyp] = useState(TOM);
  const [stängda, setStängda] = useState<Set<string>>(new Set());
  const [arbetar, setArbetar] = useState<string | null>(null);

  const rader = useMemo(() => (report?.rows ?? []) as unknown as DuplicateRow[], [report]);
  const typnamn = (v: string) => t(`nodeTypes.${v}`, { defaultValue: v });

  const val = useMemo(() => {
    const unika = (v: Array<string | undefined>) => [...new Set(v.filter((x): x is string => Boolean(x)))];
    return {
      grupper: unika(rader.map((r) => r.grupp)).sort((a, b) => a.localeCompare(b, "sv")),
      säkerheter: unika(rader.map((r) => r.säkerhet)).sort(
        (a, b) => (SÄKERHETSORDNING.indexOf(a) + 9) % 9 - (SÄKERHETSORDNING.indexOf(b) + 9) % 9 || a.localeCompare(b, "sv"),
      ),
      typer: unika(rader.flatMap((r) => [r.a?.type, r.b?.type])),
    };
  }, [rader]);

  const antal = useMemo(() => {
    const n: Record<DuplicateStatus, number> = { mojlig: 0, atgardad: 0, inte: 0 };
    for (const r of rader) n[duplicateStatus(r)]++;
    return n;
  }, [rader]);

  const grupperade = useMemo(() => {
    const q = sök.trim().toLowerCase();
    const visade = rader.filter((r) => {
      if (statusar.length && !statusar.includes(duplicateStatus(r))) return false;
      if (grupp !== TOM && r.grupp !== grupp) return false;
      if (säkerhet !== TOM && r.säkerhet !== säkerhet) return false;
      if (typ !== TOM && r.a?.type !== typ && r.b?.type !== typ) return false;
      return !q || [r.a?.name, r.b?.name, r.motivering, r.grupp].some((s) => s?.toLowerCase().includes(q));
    });
    const m = new Map<string, DuplicateRow[]>();
    for (const r of visade) m.set(r.grupp || "–", [...(m.get(r.grupp || "–") ?? []), r]);
    return { antal: visade.length, grupper: [...m.entries()].sort(([a], [b]) => a.localeCompare(b, "sv")) };
  }, [rader, sök, statusar, grupp, säkerhet, typ]);

  const besluta = async (id: string, v: "avstå" | null) => {
    setArbetar(id);
    try {
      await decide.mutateAsync({ rowIds: [id], val: v });
    } catch {
      enqueueSnackbar(t("customReports.decideError"), { variant: "error" });
    } finally {
      setArbetar(null);
    }
  };

  if (isLoading) return <LoadingSpinner />;
  if (error || !report) {
    return (
      <Box sx={{ p: 3 }}>
        <Alert severity="info">{t("customReports.missing")}</Alert>
      </Box>
    );
  }

  const väljare = (etikett: string, värde: string, sätt: (v: string) => void, alternativ: string[], visa: (v: string) => string = (v) => v) =>
    alternativ.length > 1 && (
      <FormControl size="small" sx={{ minWidth: 150 }}>
        <InputLabel>{etikett}</InputLabel>
        <Select value={värde} label={etikett} onChange={(e) => sätt(e.target.value)}>
          <MenuItem value={TOM}>{t("customReports.all")}</MenuItem>
          {alternativ.map((a) => (
            <MenuItem key={a} value={a}>{visa(a)}</MenuItem>
          ))}
        </Select>
      </FormControl>
    );

  return (
    <Box sx={{ p: 3 }}>
      <Typography variant="h5" gutterBottom sx={{ fontWeight: 700 }}>
        {report.title}
      </Typography>
      {report.description && (
        <Typography variant="body2" sx={{ color: "text.secondary", mb: 2, whiteSpace: "pre-line", maxWidth: 900 }}>
          {report.description}
        </Typography>
      )}

      <Stack direction="row" spacing={1} useFlexGap sx={{ mb: 2, alignItems: "center", flexWrap: "wrap" }}>
        <ToggleButtonGroup size="small" value={statusar} onChange={(_, v: DuplicateStatus[]) => setStatusar(v)}>
          {DUPLICATE_STATUSES.filter((s) => antal[s] > 0 || s === "mojlig").map((s) => (
            <ToggleButton key={s} value={s} sx={{ px: 1.5, textTransform: "none" }}>
              {t(`customReports.duplicates.status.${s}`)}&nbsp;<strong>{antal[s]}</strong>
            </ToggleButton>
          ))}
        </ToggleButtonGroup>
        {report.admin_only && (
          <Chip size="small" variant="outlined" label={t(report.superusers ? "customReports.adminAndSuperusers" : "customReports.adminOnly")} />
        )}
      </Stack>

      <Stack direction="row" spacing={1} useFlexGap sx={{ mb: 2, alignItems: "center", flexWrap: "wrap" }}>
        <TextField size="small" placeholder={t("common.search")} value={sök} onChange={(e) => setSök(e.target.value)} sx={{ minWidth: 220 }} />
        {väljare(t("customReports.group"), grupp, setGrupp, val.grupper)}
        {väljare(t("customReports.confidence"), säkerhet, setSäkerhet, val.säkerheter)}
        {väljare(t("customReports.duplicates.type"), typ, setTyp, val.typer, typnamn)}
      </Stack>

      <Typography variant="caption" sx={{ color: "text.secondary", display: "block", mb: 1 }}>
        {t("customReports.duplicates.showing", { shown: grupperade.antal, total: rader.length })}
      </Typography>
      {grupperade.antal === 0 && <Alert severity="info">{t("customReports.duplicates.nothing")}</Alert>}

      <Stack spacing={1.5}>
        {grupperade.grupper.map(([namn, grupprader]) => {
          const stängd = stängda.has(namn);
          return (
            <Paper key={namn} variant="outlined">
              <Stack
                direction="row"
                spacing={1}
                sx={{ alignItems: "center", px: 1, py: 0.5, bgcolor: "action.hover", cursor: "pointer" }}
                onClick={() =>
                  setStängda((s) => {
                    const n = new Set(s);
                    if (n.has(namn)) n.delete(namn);
                    else n.add(namn);
                    return n;
                  })
                }
              >
                <IconButton size="small">{stängd ? <ChevronRightIcon /> : <ExpandMoreIcon />}</IconButton>
                <Typography variant="subtitle2" sx={{ flex: 1, overflowWrap: "anywhere" }}>{namn}</Typography>
                <Chip size="small" label={grupprader.length} />
              </Stack>
              <Collapse in={!stängd} unmountOnExit>
                {grupprader.map((r) => {
                  const status = duplicateStatus(r);
                  return (
                    <Box
                      key={r.id}
                      sx={{
                        display: "grid",
                        gridTemplateColumns: { xs: "1fr", md: "minmax(0,1fr) minmax(0,1fr) minmax(0,1.6fr) auto" },
                        gap: 1.5,
                        alignItems: "center",
                        px: 2,
                        py: 1,
                        borderTop: 1,
                        borderColor: "divider",
                        opacity: status === "mojlig" ? 1 : 0.65,
                      }}
                    >
                      <Objekt o={r.a} />
                      <Objekt o={r.b} />
                      <Box sx={{ minWidth: 0 }}>
                        {r.säkerhet && (
                          <Chip
                            size="small"
                            variant="outlined"
                            label={`${t("customReports.confidence")}: ${r.säkerhet}`}
                            color={r.säkerhet === "hög" ? "success" : r.säkerhet === "låg" ? "warning" : "default"}
                            sx={{ height: 20, mb: 0.25 }}
                          />
                        )}
                        <Typography variant="body2" sx={{ color: "text.secondary", whiteSpace: "pre-line" }}>{r.motivering}</Typography>
                      </Box>
                      <Stack direction="row" spacing={0.5} sx={{ alignItems: "center", justifyContent: "flex-end", minWidth: 150 }}>
                        {arbetar === r.id ? (
                          <CircularProgress size={20} />
                        ) : status === "mojlig" ? (
                          isAdmin && (
                            <Button size="small" color="inherit" disabled={Boolean(arbetar)} onClick={() => besluta(r.id, "avstå")}>
                              {t("customReports.duplicates.notDuplicate")}
                            </Button>
                          )
                        ) : (
                          <>
                            <Tooltip
                              title={
                                status === "inte" && r.beslut
                                  ? `${r.beslut.av ?? ""} · ${new Date(r.beslut.när).toLocaleString()}`
                                  : t("customReports.duplicates.goneHelp")
                              }
                            >
                              <Chip size="small" color={STATUS_FÄRG[status]} label={t(`customReports.duplicates.status.${status}`)} />
                            </Tooltip>
                            {isAdmin && status === "inte" && (
                              <Tooltip title={t("customReports.undo")}>
                                <IconButton size="small" disabled={Boolean(arbetar)} onClick={() => besluta(r.id, null)}>
                                  <UndoIcon fontSize="small" />
                                </IconButton>
                              </Tooltip>
                            )}
                          </>
                        )}
                      </Stack>
                    </Box>
                  );
                })}
              </Collapse>
            </Paper>
          );
        })}
      </Stack>
    </Box>
  );
};

export default DuplicateReport;
