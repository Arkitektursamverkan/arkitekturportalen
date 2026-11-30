import React, { useMemo } from "react";
import {
  Alert, Autocomplete, Box, Card, Chip, FormControlLabel, IconButton, Stack, Switch,
  Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField,
  Tooltip, Typography,
} from "@mui/material";
import ReportIcon from "@mui/icons-material/Report";
import ReportOutlinedIcon from "@mui/icons-material/ReportOutlined";
import { useTranslation } from "react-i18next";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useNodes, useUpdateNode } from "@/api/nodes";
import { useEdges } from "@/api/edges";
import { NODE_COLORS } from "@/config/graphConfig";
import { useRoleStore } from "@/store/roleStore";
import type { NodeRead } from "@/types/graph";
import ReportTitle from "@/components/reports/ReportTitle";
import {
  OUTAGE_START_TYPES, buildOutageModel, canBeCritical, rankOutages, simulateOutage, summarize,
  type AffectedObject,
} from "@/utils/outageSimulation";

const TYPE_ROUTES: Record<string, string> = {
  Application: "/systems",
  Process: "/processes",
  InformationObject: "/info-objects",
  InformationSource: "/info-sources",
  TechnologyComponent: "/tech-components",
  Server: "/servers",
  ServerService: "/server-services",
};

/** The order the affected objects are listed in: the business first. */
const RESULT_TYPES = [
  "Process", "Application", "InformationSource", "InformationObject",
  "TechnologyComponent", "ServerService", "Server",
];

const RANKING_ROWS = 15;
const colorOf = (type: string) => (NODE_COLORS as Record<string, string>)[type];
const byName = (a: NodeRead, b: NodeRead) => a.name.localeCompare(b.name, "sv");

const Dot: React.FC<{ type: string }> = ({ type }) => (
  <Box sx={{ width: 10, height: 10, borderRadius: "50%", bgcolor: colorOf(type), flexShrink: 0 }} />
);

const ReportOutage: React.FC = () => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { isAdmin } = useRoleStore();
  const { data: nodes = [], isLoading: loadingNodes } = useNodes();
  const { data: edges = [], isLoading: loadingEdges } = useEdges();
  const updateNode = useUpdateNode();
  // The choices live in the address, so a simulation can be linked to.
  const [params, setParams] = useSearchParams();
  const integrations = params.get("integrationer") !== "nej";
  const onlyCritical = params.get("kritiska") === "ja";

  const setParam = (key: string, value: string | null) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value); else next.delete(key);
    setParams(next, { replace: true });
  };

  const model = useMemo(() => buildOutageModel(nodes, edges), [nodes, edges]);

  const options = useMemo(
    () => [...model.nodes.values()]
      .filter((n) => (OUTAGE_START_TYPES as readonly string[]).includes(n.type))
      .sort((a, b) =>
        OUTAGE_START_TYPES.indexOf(a.type as never) - OUTAGE_START_TYPES.indexOf(b.type as never) || byName(a, b)),
    [model],
  );

  const failed = useMemo(() => {
    const ids = (params.get("ner") ?? "").split(",").filter(Boolean);
    return ids.map((id) => model.nodes.get(id)).filter((n): n is NodeRead => Boolean(n));
  }, [params, model]);
  const setFailed = (next: NodeRead[]) => setParam("ner", next.map((n) => n.id).join(",") || null);

  const affected = useMemo(
    () => simulateOutage(model, failed.map((n) => n.id), { integrations }),
    [model, failed, integrations],
  );
  const summary = useMemo(() => summarize(affected), [affected]);
  const ranking = useMemo(
    () => (failed.length ? [] : rankOutages(model, { integrations })),
    [model, failed.length, integrations],
  );

  const criticalTotals = useMemo(() => {
    const totals: Record<string, number> = {};
    for (const n of model.nodes.values()) if (n.is_critical) totals[n.type] = (totals[n.type] ?? 0) + 1;
    return totals;
  }, [model]);
  const anyCritical = Object.keys(criticalTotals).length > 0;

  const groups = useMemo(() => {
    const shown = onlyCritical ? affected.filter((a) => a.node.is_critical) : affected;
    return RESULT_TYPES
      .map((type) => ({
        type,
        rows: shown
          .filter((a) => a.node.type === type)
          .sort((a, b) =>
            Number(Boolean(b.node.is_critical)) - Number(Boolean(a.node.is_critical)) ||
            (a.impact === b.impact ? 0 : a.impact === "down" ? -1 : 1) ||
            byName(a.node, b.node)),
      }))
      .filter((g) => g.rows.length > 0);
  }, [affected, onlyCritical]);

  const open = (n: NodeRead) => {
    const route = TYPE_ROUTES[n.type];
    if (route) navigate(`${route}?id=${n.id}`);
  };

  const criticalMark = (n: NodeRead) => {
    if (!canBeCritical(n.type)) return null;
    if (!isAdmin) {
      return n.is_critical ? <Chip label={t("critical.label")} color="error" size="small" /> : null;
    }
    return (
      <Tooltip title={n.is_critical ? t("critical.unmark") : t("critical.mark")}>
        <IconButton
          size="small" color={n.is_critical ? "error" : "default"}
          aria-label={n.is_critical ? t("critical.unmark") : t("critical.mark")}
          aria-pressed={Boolean(n.is_critical)}
          sx={{ opacity: n.is_critical ? 1 : 0.4, "&:hover": { opacity: 1 } }}
          disabled={updateNode.isPending}
          onClick={(e) => {
            e.stopPropagation();
            updateNode.mutate({ id: n.id, is_critical: !n.is_critical });
          }}
        >
          {n.is_critical ? <ReportIcon fontSize="small" /> : <ReportOutlinedIcon fontSize="small" />}
        </IconButton>
      </Tooltip>
    );
  };

  const nameCell = (n: NodeRead) => (
    <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
      <Dot type={n.type} />
      <Typography variant="body2" sx={{ fontWeight: n.is_critical ? 700 : 500 }}>{n.name}</Typography>
      {n.is_critical && <Chip label={t("critical.label")} color="error" size="small" />}
    </Stack>
  );

  const why = (a: AffectedObject) => a.path.slice(0, -1).map((n) => n.name).join(" → ");

  return (
    <Box sx={{ p: 3 }}>
      <Typography variant="h5" gutterBottom><ReportTitle fallback={t("reports.outage.title")} /></Typography>
      <Typography variant="body2" sx={{ color: "text.secondary", mb: 2, maxWidth: 900 }}>
        {t("reports.outage.description")}
      </Typography>

      <Autocomplete
        multiple size="small" sx={{ maxWidth: 720, mb: 1 }}
        options={options} value={failed}
        groupBy={(n) => t(`nodeTypes.${n.type}`)}
        getOptionLabel={(n) => n.name}
        isOptionEqualToValue={(a, b) => a.id === b.id}
        onChange={(_, v) => setFailed(v)}
        noOptionsText={t("reports.outage.noOption")}
        renderOption={(props, n) => (
          <li {...props} key={n.id}>
            <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
              <Dot type={n.type} />
              <span>{n.name}</span>
            </Stack>
          </li>
        )}
        renderInput={(inputProps) => (
          <TextField {...inputProps} label={t("reports.outage.pick")} helperText={t("reports.outage.pickHint")} />
        )}
      />

      <Stack direction="row" spacing={2} useFlexGap sx={{ flexWrap: "wrap", mb: 2 }}>
        <FormControlLabel
          control={<Switch size="small" checked={integrations}
            onChange={(e) => setParam("integrationer", e.target.checked ? null : "nej")} />}
          label={<Typography variant="body2">{t("reports.outage.withIntegrations")}</Typography>}
        />
        <FormControlLabel
          control={<Switch size="small" checked={onlyCritical}
            onChange={(e) => setParam("kritiska", e.target.checked ? "ja" : null)} />}
          label={<Typography variant="body2">{t("reports.outage.onlyCritical")}</Typography>}
        />
      </Stack>

      {!loadingNodes && !loadingEdges && !anyCritical && (
        <Alert severity="info" sx={{ mb: 2, maxWidth: 900 }}>{t("reports.outage.noCriticalYet")}</Alert>
      )}

      {failed.length === 0 ? (
        <>
          {anyCritical && (
            <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: "wrap", alignItems: "center", mb: 2 }}>
              <Typography variant="body2" sx={{ color: "text.secondary" }}>{t("reports.outage.markedCritical")}</Typography>
              {RESULT_TYPES.filter((type) => criticalTotals[type]).map((type) => (
                <Chip key={type} size="small" variant="outlined"
                  label={t(`reports.outage.count.${type}`, { count: criticalTotals[type] })} />
              ))}
            </Stack>
          )}
          <Typography variant="subtitle1" sx={{ fontWeight: 700 }}>{t("reports.outage.rankingTitle")}</Typography>
          <Typography variant="body2" sx={{ color: "text.secondary", mb: 1 }}>{t("reports.outage.rankingHint")}</Typography>
          {ranking.length === 0 ? (
            <Typography variant="body2" sx={{ color: "text.secondary" }}>{t("reports.outage.rankingEmpty")}</Typography>
          ) : (
            <TableContainer component={Card} sx={{ maxWidth: 900 }}>
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell sx={{ fontWeight: 600 }}>{t("reports.outage.ifDown")}</TableCell>
                    <TableCell sx={{ fontWeight: 600 }}>{t("reports.outage.type")}</TableCell>
                    <TableCell sx={{ fontWeight: 600 }} align="right">{t("reports.outage.criticalProcesses")}</TableCell>
                    <TableCell sx={{ fontWeight: 600 }} align="right">{t("reports.outage.processes")}</TableCell>
                    <TableCell sx={{ fontWeight: 600 }} align="right">{t("reports.outage.objects")}</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {ranking.slice(0, RANKING_ROWS).map((r) => (
                    <TableRow key={r.node.id} hover sx={{ cursor: "pointer" }} onClick={() => setFailed([r.node])}>
                      <TableCell>{nameCell(r.node)}</TableCell>
                      <TableCell><Typography variant="caption">{t(`nodeTypes.${r.node.type}`)}</Typography></TableCell>
                      <TableCell align="right">
                        {r.criticalProcesses > 0
                          ? <Chip label={r.criticalProcesses} color="error" size="small" />
                          : <Typography variant="body2" sx={{ color: "text.disabled" }}>0</Typography>}
                      </TableCell>
                      <TableCell align="right">{r.processes}</TableCell>
                      <TableCell align="right">{r.total}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
          )}
        </>
      ) : (
        <>
          <Card sx={{ p: 2, mb: 3, maxWidth: 900, borderLeft: "4px solid", borderLeftColor: summary.critical ? "error.main" : "divider" }}>
            <Typography variant="subtitle1" sx={{ fontWeight: 700, mb: 1 }}>
              {t("reports.outage.resultTitle", { names: failed.map((n) => n.name).join(", ") })}
            </Typography>
            <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: "wrap" }}>
              <Chip
                color={summary.criticalProcesses ? "error" : "default"}
                label={t("reports.outage.sumCriticalProcesses", {
                  count: summary.criticalProcesses, total: criticalTotals.Process ?? 0,
                })}
              />
              <Chip variant="outlined" label={t("reports.outage.count.Process", { count: summary.processes })} />
              {RESULT_TYPES.filter((type) => type !== "Process").map((type) => {
                const count = affected.filter((a) => a.node.type === type).length;
                return count ? (
                  <Chip key={type} variant="outlined" label={t(`reports.outage.count.${type}`, { count })} />
                ) : null;
              })}
            </Stack>
            {affected.length === 0 && (
              <Typography variant="body2" sx={{ color: "text.secondary", mt: 1.5 }}>{t("reports.outage.nothing")}</Typography>
            )}
          </Card>

          {affected.length > 0 && groups.length === 0 && (
            <Typography variant="body2" sx={{ color: "text.secondary" }}>{t("reports.outage.noCriticalHit")}</Typography>
          )}

          {groups.map(({ type, rows }) => (
            <Box key={type} sx={{ mb: 3 }}>
              <Stack direction="row" spacing={1} sx={{ alignItems: "center", mb: 0.5 }}>
                <Dot type={type} />
                <Typography variant="subtitle1" sx={{ fontWeight: 700 }}>
                  {t(`reports.outage.heading.${type}`)} ({rows.length})
                </Typography>
              </Stack>
              <TableContainer component={Card}>
                <Table size="small" sx={{ tableLayout: "fixed" }}>
                  <TableHead>
                    <TableRow>
                      {canBeCritical(type) && isAdmin && <TableCell sx={{ width: 48 }} />}
                      <TableCell sx={{ fontWeight: 600, width: "40%" }}>{t("common.name")}</TableCell>
                      <TableCell sx={{ fontWeight: 600, width: 150 }}>{t("reports.outage.impact")}</TableCell>
                      <TableCell sx={{ fontWeight: 600 }}>{t("reports.outage.why")}</TableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {rows.map((a) => (
                      <TableRow key={a.node.id} hover sx={{ cursor: "pointer" }} onClick={() => open(a.node)}>
                        {canBeCritical(type) && isAdmin && <TableCell sx={{ pr: 0 }}>{criticalMark(a.node)}</TableCell>}
                        <TableCell>
                          <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
                            <Typography variant="body2" sx={{ fontWeight: a.node.is_critical ? 700 : 500 }}>{a.node.name}</Typography>
                            {a.node.is_critical && <Chip label={t("critical.label")} color="error" size="small" />}
                          </Stack>
                        </TableCell>
                        <TableCell>
                          <Chip
                            size="small"
                            color={a.impact === "down" ? "error" : "warning"}
                            variant={a.impact === "down" ? "filled" : "outlined"}
                            label={t(`reports.outage.${a.impact}`)}
                          />
                        </TableCell>
                        <TableCell>
                          <Typography variant="caption" sx={{ color: "text.secondary" }}>{why(a)}</Typography>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </TableContainer>
            </Box>
          ))}
        </>
      )}

      <Typography variant="caption" sx={{ display: "block", color: "text.secondary", mt: 3, maxWidth: 900 }}>
        {t("reports.outage.method")}
      </Typography>
    </Box>
  );
};

export default ReportOutage;
