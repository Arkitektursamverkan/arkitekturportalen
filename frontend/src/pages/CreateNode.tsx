import { useSearchParams } from "react-router-dom";
import { useFieldLabel, useShownFields } from "@/api/orgSettings";
import React, { useEffect, useState } from "react";
import { canBeCritical } from "@/utils/outageSimulation";
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  Checkbox,
  CircularProgress,
  Collapse,
  FormControlLabel,
  Divider,
  FormControl,
  IconButton,
  InputLabel,
  MenuItem,
  Paper,
  Select,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import AddCircleOutlineIcon from "@mui/icons-material/AddCircleOutlineOutlined";
import AddLinkIcon from "@mui/icons-material/AddLink";
import DeleteIcon from "@mui/icons-material/Delete";
import CheckCircleIcon from "@mui/icons-material/CheckCircle";
import { useTranslation } from "react-i18next";
import { useSnackbar } from "notistack";
import SimilarObjects from "@/components/common/SimilarObjects";
import FieldInput from "@/components/common/FieldInput";
import type { SimilarEntry } from "@/api/objectProposals";
import { useCreateNode, useNodes } from "@/api/nodes";
import { useCreateEdge } from "@/api/edges";
import { useQueryClient } from "@tanstack/react-query";
import type { EdgeType, IntegrationDirection, NodeRead, NodeType } from "@/types/graph";
import {
  NODE_COLORS,
  EDGE_STYLES,
  ATTR_FIELDS,
  DEFAULT_INTEGRATION_DIRECTION,
  getValidEdgeTypes,
  getValidTargetTypes,
  getValidSourceTypes,
  edgeTypeKey,
} from "@/config/graphConfig";
import IntegrationDirectionSelect from "@/components/graph/IntegrationDirectionSelect";
import { useRoleStore } from "@/store/roleStore";

const DEFINITION_KEYS: Record<NodeType, string> = {
  Process: "process",
  Application: "application",
  InformationObject: "informationObject",
  InformationSource: "informationSource",
  TechnologyComponent: "technologyComponent",
  Server: "server",
  ServerService: "serverService",
  CustomObject: "customObject",
};

const NODE_TYPES: NodeType[] = [
  "Process",
  "Application",
  "InformationObject",
  "InformationSource",
  "TechnologyComponent",
  "Server",
  "ServerService",
];

// ── Pending connection type ────────────────────────────────────────────────

interface PendingConnection {
  id: number;
  /** Which end the new node sits on — "to" makes it the edge source. */
  direction: "from" | "to";
  node: NodeRead | null;
  edgeType: EdgeType | "";
  /** Only used when edgeType is INTEGRATES_WITH. */
  integrationDirection: IntegrationDirection;
}

let connIdCounter = 0;

// ── Component ──────────────────────────────────────────────────────────────

const CreateNode: React.FC = () => {
  const { t } = useTranslation();
  // Servers are created by those with edit access to Servrar.
  const typeAccess = useRoleStore((st) => st.typeAccess);
  const { enqueueSnackbar } = useSnackbar();
  const qc = useQueryClient();

  const createNode = useCreateNode();
  const createEdge = useCreateEdge();
  const { data: existingNodes = [], isLoading: loadingNodes } = useNodes();

  // Form state
  // A list's "Ny" button hands over the type (?type=Process); the form is
  // otherwise the same, and the type can still be changed in it.
  const [searchParams] = useSearchParams();
  const asked = searchParams.get("type") as NodeType | null;
  // The type asked for when the user may add it; otherwise the first type
  // they may add – never a form for a type the save would refuse.
  const allowed = useRoleStore((st) => st.typeAccess);
  const firstAllowed = NODE_TYPES.find((nt) => allowed[nt] === "edit") ?? "Application";
  const [nodeType, setNodeType] = useState<NodeType>(
    asked && asked in ATTR_FIELDS && allowed[asked] === "edit" ? asked : firstAllowed,
  );
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [attrs, setAttrs] = useState<Record<string, string>>({});
  const [critical, setCritical] = useState(false);
  const [parentProcess, setParentProcess] = useState<NodeRead | null>(null);
  const [connections, setConnections] = useState<PendingConnection[]>([]);
  const [created, setCreated] = useState<NodeRead | null>(null);

  // The standard fields, adjusted by what the installation declared (fields
  // its source has, and the choices they take).
  const shown = useShownFields();
  const attrFields = shown(nodeType, ATTR_FIELDS[nodeType]);
  const fieldLabel = useFieldLabel();

  // Reset form when type changes
  const handleTypeChange = (type: NodeType) => {
    setNodeType(type);
    setAttrs({});
    setCritical(false);
    setParentProcess(null);
    setConnections([]);
    setCreated(null);
  };

  const setAttr = (key: string, value: string) =>
    setAttrs((prev) => ({ ...prev, [key]: value }));

  // ── Connection helpers ────────────────────────────────────────────────────

  const addConnection = () => {
    setConnections((prev) => [
      ...prev,
      {
        id: ++connIdCounter,
        direction: "to",
        node: null,
        edgeType: "",
        integrationDirection: DEFAULT_INTEGRATION_DIRECTION,
      },
    ]);
  };

  const updateConnection = (id: number, patch: Partial<PendingConnection>) => {
    setConnections((prev) =>
      prev.map((c) => {
        if (c.id !== id) return c;
        const updated = { ...c, ...patch };
        // Auto-select edge type when direction + node set
        if (updated.node && (patch.node !== undefined || patch.direction !== undefined)) {
          const types =
            updated.direction === "to"
              ? getValidEdgeTypes(nodeType, updated.node.type)
              : getValidEdgeTypes(updated.node.type, nodeType);
          updated.edgeType = types[0] ?? "";
        }
        return updated;
      }),
    );
  };

  const removeConnection = (id: number) =>
    setConnections((prev) => prev.filter((c) => c.id !== id));

  // Filter available targets/sources based on the current nodeType
  const getNodeOptions = (direction: "from" | "to"): NodeRead[] => {
    if (direction === "to") {
      const validTypes = new Set(getValidTargetTypes(nodeType));
      return existingNodes.filter((n) => validTypes.has(n.type));
    }
    const validTypes = new Set(getValidSourceTypes(nodeType));
    return existingNodes.filter((n) => validTypes.has(n.type));
  };

  const getEdgeTypeOptions = (conn: PendingConnection): EdgeType[] => {
    if (!conn.node) return [];
    return conn.direction === "to"
      ? getValidEdgeTypes(nodeType, conn.node.type)
      : getValidEdgeTypes(conn.node.type, nodeType);
  };

  // Check which directions are valid for the selected nodeType
  const canConnectTo = getValidTargetTypes(nodeType).length > 0;
  const canConnectFrom = getValidSourceTypes(nodeType).length > 0;

  // ── Submit ────────────────────────────────────────────────────────────────

  // Something similar is already there: the one who adds says it is not one
  // of those before the button opens – the same question a proposal asks.
  const [similarHits, setSimilarHits] = useState<SimilarEntry[]>([]);
  const [notAmong, setNotAmong] = useState(false);
  const similarKey = similarHits.map((h) => h.id).join(",");
  useEffect(() => { setNotAmong(false); }, [similarKey, nodeType]);
  const canSubmit = name.trim().length > 0 && !createNode.isPending && (similarHits.length === 0 || notAmong);

  const handleSubmit = async () => {
    try {
      const attributes: Record<string, unknown> = {};
      for (const { key } of attrFields) {
        if (attrs[key]?.trim()) attributes[key] = attrs[key].trim();
      }
      if (nodeType === "Process" && parentProcess) {
        attributes.parent_id = parentProcess.id;
      }

      const node = await createNode.mutateAsync({
        type: nodeType,
        name: name.trim(),
        description: description.trim() || undefined,
        ...(critical && canBeCritical(nodeType) ? { is_critical: true } : {}),
        attributes,
      });

      // Create connections
      const validConns = connections.filter((c) => c.node && c.edgeType);
      for (const conn of validConns) {
        try {
          await createEdge.mutateAsync({
            source_id: conn.direction === "to" ? node.id : conn.node!.id,
            target_id: conn.direction === "to" ? conn.node!.id : node.id,
            type: conn.edgeType as EdgeType,
            ...(conn.edgeType === "INTEGRATES_WITH"
              ? { direction: conn.integrationDirection }
              : {}),
          });
        } catch {
          enqueueSnackbar(
            `${t("createNode.connectionError")}: ${conn.node!.name}`,
            { variant: "warning" },
          );
        }
      }

      qc.invalidateQueries({ queryKey: ["views"] });
      setCreated(node);
      enqueueSnackbar(t("createNode.success"), { variant: "success" });

      // Reset form
      setName("");
      setDescription("");
      setAttrs({});
      setParentProcess(null);
      setConnections([]);
    } catch {
      enqueueSnackbar(t("createNode.error"), { variant: "error" });
    }
  };

  return (
    <Box sx={{ p: 3, maxWidth: 800, mx: "auto" }}>
      <Typography variant="h5" sx={{ mb: 0.5 }}>{t("createNode.title")}</Typography>
      <Typography variant="body2" sx={{ color: "text.secondary", mb: 3 }}>
        {t("createNode.subtitle")}
      </Typography>

      {/* ── Success banner ── */}
      <Collapse in={!!created}>
        {created && (
          <Alert
            severity="success"
            icon={<CheckCircleIcon />}
            sx={{ mb: 2 }}
            onClose={() => setCreated(null)}
          >
            <strong>{created.name}</strong> ({t(`nodeTypes.${created.type}`)}) {t("createNode.createdMessage")}
          </Alert>
        )}
      </Collapse>

      {/* ── Node type selector ── */}
      <Card sx={{ mb: 2 }}>
        <CardContent>
          <Typography variant="subtitle2" sx={{ mb: 1.5 }}>{t("common.type")}</Typography>
          <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: "wrap" }}>
            {NODE_TYPES.filter((nt) => typeAccess[nt] === "edit").map((nt) => (
              <Chip
                key={nt}
                label={t(`nodeTypes.${nt}`)}
                onClick={() => handleTypeChange(nt)}
                variant={nodeType === nt ? "filled" : "outlined"}
                sx={{
                  bgcolor: nodeType === nt ? NODE_COLORS[nt] : undefined,
                  color: nodeType === nt ? "#fff" : undefined,
                  borderColor: NODE_COLORS[nt],
                  "&:hover": { bgcolor: NODE_COLORS[nt], color: "#fff", opacity: 0.85 },
                }}
              />
            ))}
          </Stack>
          <Typography variant="body2" sx={{ color: "text.secondary", mt: 1.5, fontStyle: "italic", fontSize: 12 }}>
            {t(`home.definitions.${DEFINITION_KEYS[nodeType]}`)}
          </Typography>
        </CardContent>
      </Card>

      {/* ── Core fields ── */}
      <Card sx={{ mb: 2 }}>
        <CardContent>
          <Typography variant="subtitle2" sx={{ mb: 1.5 }}>{t("createNode.details")}</Typography>

          <TextField
            fullWidth size="small" label={t("common.name")} required
            value={name} onChange={(e) => setName(e.target.value)}
          />
          {/* Finns den redan? Råd till den som skriver – inte ett hinder. */}
          {!created && <SimilarObjects type={nodeType} name={name} onHits={setSimilarHits} />}
          {!created && similarHits.length > 0 && (
            <FormControlLabel
              sx={{ mt: 0.5, display: "flex" }}
              control={<Checkbox size="small" checked={notAmong} onChange={(e) => setNotAmong(e.target.checked)} />}
              label={<Typography variant="body2">{t("similar.notAmong")}</Typography>}
            />
          )}
          <Box sx={{ mb: 2 }} />
          <TextField
            fullWidth size="small" label={t("common.description")} multiline minRows={2}
            value={description} onChange={(e) => setDescription(e.target.value)}
            sx={{ mb: 2 }}
          />

          {canBeCritical(nodeType) && (
            <FormControlLabel
              control={<Checkbox size="small" checked={critical} onChange={(e) => setCritical(e.target.checked)} />}
              label={
                <Box>
                  <Typography variant="body2">{t("critical.label")}</Typography>
                  <Typography variant="caption" sx={{ color: "text.secondary" }}>{t("critical.help")}</Typography>
                </Box>
              }
            />
          )}

          {attrFields.length > 0 && (
            <>
              <Divider sx={{ my: 1.5 }} />
              <Typography variant="caption" sx={{ color: "text.secondary", mb: 1, display: "block" }}>
                {t("createNode.attributes")}
              </Typography>
              <Stack spacing={1.5}>
                {attrFields.map(({ key, labelKey, options, person, suggest }) => (
                  <FieldInput
                    key={key}
                    fullWidth size="small"
                    label={fieldLabel(nodeType, key, labelKey ? t(labelKey) : key)}
                    value={attrs[key] ?? ""}
                    options={options}
                    person={person}
                    suggest={suggest ? key : undefined}
                    onChange={(v) => setAttr(key, v)}
                  />
                ))}
              </Stack>
            </>
          )}

          {nodeType === "Process" && (
            <>
              <Divider sx={{ my: 1.5 }} />
              <Typography variant="caption" sx={{ color: "text.secondary", mb: 1, display: "block" }}>
                {t("createNode.parentProcess")}
              </Typography>
              <Autocomplete
                size="small"
                options={existingNodes.filter((n) => n.type === "Process")}
                loading={loadingNodes}
                value={parentProcess}
                onChange={(_, v) => setParentProcess(v)}
                getOptionLabel={(o) => o.name}
                isOptionEqualToValue={(a, b) => a.id === b.id}
                renderOption={(props, option) => (
                  <Box component="li" {...props} key={option.id}>
                    <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
                      <Box sx={{ width: 10, height: 10, borderRadius: "50%", bgcolor: NODE_COLORS.Process, flexShrink: 0 }} />
                      <Typography variant="body2">{option.name}</Typography>
                    </Stack>
                  </Box>
                )}
                renderInput={(params) => (
                  <TextField {...params} placeholder={t("createNode.selectParentProcess")} />
                )}
              />
            </>
          )}
        </CardContent>
      </Card>

      {/* ── Optional connections ── */}
      <Card sx={{ mb: 3 }}>
        <CardContent>
          <Stack direction="row" sx={{ alignItems: "center", justifyContent: "space-between", mb: 1 }}>
            <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
              <AddLinkIcon sx={{ color: "primary.main", fontSize: 20 }} />
              <Typography variant="subtitle2">{t("createNode.connectionsTitle")}</Typography>
            </Stack>
            <Button
              size="small"
              startIcon={<AddLinkIcon />}
              onClick={addConnection}
              disabled={!canConnectTo && !canConnectFrom}
            >
              {t("createNode.addConnection")}
            </Button>
          </Stack>

          {connections.length === 0 && (
            <Typography variant="body2" sx={{ color: "text.secondary", py: 1 }}>
              {t("createNode.noConnections")}
            </Typography>
          )}

          <Stack spacing={2}>
            {connections.map((conn) => {
              const edgeOptions = getEdgeTypeOptions(conn);
              const connEdgeType = edgeOptions.includes(conn.edgeType as EdgeType)
                ? conn.edgeType
                : edgeOptions[0];
              // The new node is one end of the edge; "to" puts it on the source side.
              const newNodeLabel = name.trim() || t(`nodeTypes.${nodeType}`);
              return (
                <Paper key={conn.id} variant="outlined" sx={{ p: 1.5 }}>
                  <Stack direction={{ xs: "column", sm: "row" }} spacing={1.5} sx={{ alignItems: { sm: "center" } }}>
                    {/* Direction */}
                    <FormControl size="small" sx={{ minWidth: 100 }}>
                      <InputLabel>{t("createNode.direction")}</InputLabel>
                      <Select
                        label={t("createNode.direction")}
                        value={conn.direction}
                        onChange={(e) =>
                          updateConnection(conn.id, {
                            direction: e.target.value as "from" | "to",
                            node: null,
                            edgeType: "",
                          })
                        }
                      >
                        {canConnectTo && (
                          <MenuItem value="to">{t("createNode.directionTo")}</MenuItem>
                        )}
                        {canConnectFrom && (
                          <MenuItem value="from">{t("createNode.directionFrom")}</MenuItem>
                        )}
                      </Select>
                    </FormControl>

                    {/* Target/source node */}
                    <Autocomplete
                      sx={{ flexGrow: 1, minWidth: 200 }}
                      options={getNodeOptions(conn.direction)}
                      loading={loadingNodes}
                      value={conn.node}
                      onChange={(_, v) => updateConnection(conn.id, { node: v })}
                      getOptionLabel={(o) => o.name}
                      groupBy={(o) => t(`nodeTypes.${o.type}`)}
                      isOptionEqualToValue={(a, b) => a.id === b.id}
                      renderOption={(props, option) => (
                        <Box component="li" {...props} key={option.id}>
                          <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
                            <Box sx={{ width: 10, height: 10, borderRadius: "50%", bgcolor: NODE_COLORS[option.type], flexShrink: 0 }} />
                            <Typography variant="body2">{option.name}</Typography>
                          </Stack>
                        </Box>
                      )}
                      renderInput={(params) => (
                        <TextField {...params} label={t("createNode.selectNode")} size="small" />
                      )}
                    />

                    {/* Edge type */}
                    <FormControl size="small" sx={{ minWidth: 160 }} disabled={edgeOptions.length === 0}>
                      <InputLabel>{t("connections.createSection.edgeType")}</InputLabel>
                      <Select
                        label={t("connections.createSection.edgeType")}
                        value={connEdgeType ?? ""}
                        onChange={(e) => updateConnection(conn.id, { edgeType: e.target.value as EdgeType })}
                      >
                        {edgeOptions.map((et) => (
                          <MenuItem key={et} value={et}>
                            <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
                              <Box sx={{ width: 8, height: 8, borderRadius: "50%", bgcolor: EDGE_STYLES[et]?.color, flexShrink: 0 }} />
                              <span>{t(conn.direction === "to" ? edgeTypeKey(et, nodeType, conn.node?.type) : edgeTypeKey(et, conn.node?.type, nodeType, true))}</span>
                            </Stack>
                          </MenuItem>
                        ))}
                      </Select>
                    </FormControl>

                    {/* Remove */}
                    <IconButton size="small" color="error" onClick={() => removeConnection(conn.id)}>
                      <DeleteIcon fontSize="small" />
                    </IconButton>
                  </Stack>

                  {/* Direction — spelled out with both system names */}
                  {connEdgeType === "INTEGRATES_WITH" && (
                    <Box sx={{ mt: 1.5, pt: 1.5, borderTop: 1, borderColor: "divider" }}>
                      <IntegrationDirectionSelect
                        variant="verbose"
                        value={conn.integrationDirection}
                        onChange={(d) => updateConnection(conn.id, { integrationDirection: d })}
                        sourceName={conn.direction === "to" ? newNodeLabel : conn.node?.name}
                        targetName={conn.direction === "to" ? conn.node?.name : newNodeLabel}
                      />
                    </Box>
                  )}
                </Paper>
              );
            })}
          </Stack>
        </CardContent>
      </Card>

      {/* ── Submit ── */}
      <Button
        variant="contained"
        size="large"
        fullWidth
        onClick={handleSubmit}
        disabled={!canSubmit}
        startIcon={createNode.isPending ? <CircularProgress size={18} color="inherit" /> : <AddCircleOutlineIcon />}
      >
        {t("createNode.submit")}
      </Button>
    </Box>
  );
};

export default CreateNode;
