"""CSV import endpoints — template download + file upload for all node types.

A column is known by its technical name (`vendor`) and stores its value under
the attribute key the object's detail panel shows (`leverantör`). When an admin
has given a field a name of their own (app.domain_lists `field_labels`), the
templates and the export carry that name as the column heading, and the import
reads every spelling: the technical name, the attribute key and the own name.
"""
from __future__ import annotations

import csv
import io
import re
import uuid
from dataclasses import dataclass, field

import structlog
from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from fastapi.responses import StreamingResponse

from app.access import filter_nodes, get_optional_user
from app.auth import CurrentUser
from app.csv_safety import safe_writer, unescape_cell
from app.dal.graph_repository import GraphRepository
from app.dependencies import get_repository, require_admin
from app.domain_lists import field_labels
from app.schemas.common import EdgeType, ExternalSource, NodeType
from app.schemas.edge import EdgeCreate
from app.schemas.node import NodeCreate, NodeUpdate
from app.services import org_settings

log = structlog.get_logger(__name__)

router = APIRouter(prefix="/import/csv", tags=["csv-import"])


# ── Entity configuration ───────────────────────────────────────────────────────

@dataclass
class EntityConfig:
    node_type: NodeType
    columns: list[str]           # ordered CSV columns (starts with name, description)
    attr_map: dict[str, str]     # csv_column → attribute key, the one the detail panel shows
    filename: str                # suggested download filename
    template_rows: list[list[str]] = field(default_factory=list)
    # Name is the key: a re-import updates the object with the same name instead
    # of adding a copy (external_id "<prefix>:<name in lower case>").
    key_prefix: str | None = None
    # Column with the names of servers the object runs on (RUNS_ON), not an attribute.
    servers_column: str | None = None
    # Attribute keys earlier versions of the import wrote → the column they
    # belong to, so that an export still carries those values.
    legacy_attrs: dict[str, str] = field(default_factory=dict)


ENTITY_CONFIGS: dict[str, EntityConfig] = {
    "processes": EntityConfig(
        node_type=NodeType.PROCESS,
        columns=["name", "description", "owner", "category", "frequency", "parent_id"],
        attr_map={"owner": "owner", "category": "category", "frequency": "frequency"},
        legacy_attrs={"ägare": "owner", "kategori": "category", "frekvens": "frequency"},
        filename="processer_mall.csv",
        template_rows=[
            ["Ekonomiprocesser", "Övergripande ekonomiprocess", "Ekonomi", "Ekonomi", "", ""],
            ["Fakturahantering", "Ta emot, granska och bokföra leverantörsfakturor", "Ekonomi", "Leverantörsreskontra", "dagligen", "Ekonomiprocesser"],
            ["Lönekörning", "Månadsvis löneberäkning och utbetalning", "HR", "Lön", "månadsvis", "Ekonomiprocesser"],
            ["Min nya process", "Beskriv processen här", "IT", "ITSM", "löpande", ""],
        ],
    ),
    "applications": EntityConfig(
        node_type=NodeType.APPLICATION,
        columns=[
            "name", "description", "vendor", "category", "application_owner", "business_owner", "lifecycle_stage", "hosting",
            "avdelning", "systemförvaltare", "systemadministratör", "planerad_driftstart", "planerad_avveckling",
        ],
        # The owner, the stage and the hosting are the panel's Applikationsägare,
        # Status and Driftform – the fields the reports read.
        attr_map={
            "vendor": "leverantör", "category": "kategori", "application_owner": "systemägare",
            "business_owner": "business_owner", "lifecycle_stage": "status", "hosting": "driftform",
            "avdelning": "avdelning", "systemförvaltare": "systemförvaltare",
            "systemadministratör": "systemadministratör", "planerad_driftstart": "planerad_driftstart",
            "planerad_avveckling": "planerad_avveckling",
        },
        legacy_attrs={"application_owner": "application_owner", "lifecycle_stage": "lifecycle_stage", "hosting": "hosting"},
        filename="applikationer_mall.csv",
        template_rows=[
            ["SAP S/4HANA", "ERP-system för ekonomi och logistik", "SAP", "ERP", "IT-avdelningen", "Ekonomichef", "I drift", "OnPrem", "Ekonomi", "Anna Andersson", "", "", ""],
            ["Workday", "HR och lönesystem", "Workday", "HCM", "HR-IT", "HR-chef", "I drift", "SaaS", "HR", "", "", "", ""],
            ["Min applikation", "Beskriv applikationen här", "Leverantör", "Kategori", "Applikationsägare", "Verksamhetsägare", "I drift", "Cloud", "", "", "", "", ""],
        ],
    ),
    "information-objects": EntityConfig(
        node_type=NodeType.INFORMATION_OBJECT,
        columns=["name", "description", "definition", "data_owner", "classification", "domain"],
        attr_map={"definition": "definition", "data_owner": "data_owner", "classification": "classification", "domain": "domain"},
        legacy_attrs={"klassificering": "classification"},
        filename="informationsobjekt_mall.csv",
        template_rows=[
            ["Faktura", "Leverantörsfaktura med betalningsinformation", "Dokument som specificerar belopp och betalningsvillkor", "Ekonomi", "Intern", "Ekonomi"],
            ["Medarbetarpost", "HR-data för anställda", "Samlad information om en anställds personuppgifter och anställning", "HR", "Konfidentiell", "HR"],
            ["Mitt informationsobjekt", "Beskriv objektet här", "Definition av objektet", "Dataägare", "Klassificering", "Domän"],
        ],
    ),
    "information-sources": EntityConfig(
        node_type=NodeType.INFORMATION_SOURCE,
        columns=["name", "description", "system", "source_type", "classification"],
        attr_map={"system": "system", "source_type": "type", "classification": "classification"},
        legacy_attrs={"typ": "source_type", "klassificering": "classification"},
        filename="informationskallor_mall.csv",
        template_rows=[
            ["SAP FI-modul", "Finansmodul i SAP S/4HANA", "SAP S/4HANA", "Databas", "Intern"],
            ["Workday HR", "HR-data från Workday", "Workday", "API", "Konfidentiell"],
            ["Min informationskälla", "Beskriv källan här", "Applikation", "Typ", "Klassificering"],
        ],
    ),
    "tech-components": EntityConfig(
        node_type=NodeType.TECHNOLOGY_COMPONENT,
        columns=["name", "description", "vendor", "component_type", "hosting", "platform", "version", "capacity", "technical_owner", "support_team", "maintenance_schedule", "security_classification"],
        attr_map={"vendor": "leverantör", "component_type": "komponenttyp", "hosting": "hosting", "platform": "plattform", "version": "version", "capacity": "kapacitet", "technical_owner": "teknisk_ägare", "support_team": "supportteam", "maintenance_schedule": "underhållsschema", "security_classification": "säkerhetsklassificering"},
        filename="teknikkomponenter_mall.csv",
        template_rows=[
            ["Azure SQL", "Hanterad relationsdatabas i Azure", "Microsoft", "Database", "Azure", "Azure Service", "v12", "S2 Standard", "IT-drift", "Infrastruktur", "Månadsvis", "Intern"],
            ["VMware-kluster", "Virtualiseringsplattform för servrar", "VMware", "Compute", "OnPrem", "ESXi 8.0", "8.0", "128 vCPU / 512 GB", "IT-drift", "Infrastruktur", "Kvartalsvis", "Intern"],
            ["Min teknikkomponent", "Beskriv komponenten här", "Leverantör", "Database", "OnPrem", "Linux", "", "", "Ägare", "Team", "", ""],
        ],
    ),
    "servers": EntityConfig(
        node_type=NodeType.SERVER,
        columns=["name", "description", "hostname", "server_type", "operating_system", "environment", "location", "responsible"],
        attr_map={"hostname": "hostnamn", "server_type": "servertyp", "operating_system": "operativsystem", "environment": "miljö", "location": "placering", "responsible": "ansvarig"},
        filename="servrar_mall.csv",
        template_rows=[
            ["SRV-DB01", "Databasserver för ekonomisystemen", "srv-db01.example.org", "Virtuell", "Windows Server 2022", "Produktion", "Datacenter Nord", "IT-drift"],
            ["SRV-WEB01", "Webbserver för intranätet", "srv-web01.example.org", "Virtuell", "Ubuntu 24.04", "Produktion", "Azure", "IT-drift"],
            ["Min server", "Beskriv servern här", "", "Fysisk", "", "Test", "", ""],
        ],
        key_prefix="server",
    ),
    "server-services": EntityConfig(
        node_type=NodeType.SERVER_SERVICE,
        columns=["name", "description", "vendor", "component_type", "hosting_type", "environment", "lifecycle_status", "responsible", "servers"],
        attr_map={"vendor": "leverantör", "component_type": "komponenttyp", "hosting_type": "driftform", "environment": "miljö", "lifecycle_status": "livscykelstatus", "responsible": "ansvarig"},
        filename="servertjanster_mall.csv",
        template_rows=[
            ["DNS", "Namnuppslagning för det interna nätet", "Microsoft", "Nätverkstjänst", "Egen drift", "Produktion", "I drift", "IT-drift", "SRV-DB01, SRV-WEB01"],
            ["Säkerhetskopiering", "Nattlig säkerhetskopiering av servrarna", "Veeam", "Backup", "Egen drift", "Produktion", "I drift", "IT-drift", "SRV-DB01"],
            ["Min servertjänst", "Beskriv tjänsten här", "", "", "", "", "", "", ""],
        ],
        key_prefix="serverservice",
        servers_column="servers",
    ),
}


def _get_config(entity: str) -> EntityConfig:
    cfg = ENTITY_CONFIGS.get(entity)
    if not cfg:
        raise HTTPException(status_code=404, detail=f"Unknown entity type: '{entity}'. Valid: {', '.join(ENTITY_CONFIGS)}")
    return cfg


# ── Column headings ────────────────────────────────────────────────────────────

# The names the roles on an application are shown under. The attribute keys
# keep their older names (systemägare …), and so do the technical column
# headings – a file may use either.
_ROLE_NAMES = {
    "systemägare": "applikationsägare",
    "systemförvaltare": "applikationsförvaltare",
    "systemadministratör": "applikationsadministratör",
}


def _norm(heading: str) -> str:
    return " ".join(heading.split()).lower()


def _labels(cfg: EntityConfig) -> dict[str, str]:
    """The installation's own names for the type's fields: attribute key → name."""
    return field_labels(org_settings.domain_lists(), cfg.node_type.value)


def _header(cfg: EntityConfig, col: str, labels: dict[str, str]) -> str:
    """The heading a column has in a file: the field's own name, or the technical one."""
    attr = cfg.attr_map.get(col)
    return (labels.get(attr) if attr else None) or col


def _aliases(cfg: EntityConfig, labels: dict[str, str], reserved: frozenset[str] = frozenset()) -> dict[str, str]:
    """Every heading a file may use for the type's columns, normalised → column.
    The technical names go first, so an own name never takes one over."""
    out: dict[str, str] = {c: c for c in cfg.columns}
    for col, attr in cfg.attr_map.items():
        out.setdefault(_norm(attr), col)
    for col, attr in cfg.attr_map.items():
        if labels.get(attr):
            out.setdefault(_norm(labels[attr]), col)
    for col, attr in cfg.attr_map.items():
        if attr in _ROLE_NAMES:
            out.setdefault(_ROLE_NAMES[attr], col)
    return {k: v for k, v in out.items() if k not in reserved or k == v}


def label_conflict(labels_by_type: dict[str, dict[str, str]]) -> str | None:
    """Why these own names cannot be saved, or None: a name that is another
    column's technical name in the same type's file would be read as that column."""
    for cfg in ENTITY_CONFIGS.values():
        labels = labels_by_type.get(cfg.node_type.value, {})
        technical: dict[str, str] = {c: c for c in cfg.columns}
        for col, attr in cfg.attr_map.items():
            technical.setdefault(_norm(attr), col)
        own_col = {attr: col for col, attr in cfg.attr_map.items()}
        for attr, label in labels.items():
            taken_by = technical.get(_norm(label))
            if taken_by and taken_by != own_col.get(attr):
                return f"Namnet {label} är redan en annan kolumn ({taken_by}) i CSV-mallen för objekttypen"
    return None


def _columns_of(row: dict[str, str | None], aliases: dict[str, str]) -> dict[str, str]:
    """A file's row with its headings turned into column names. When two
    headings mean the same column, the first one with a value counts."""
    out: dict[str, str] = {}
    for heading, value in row.items():
        if not heading:
            continue
        key = _norm(heading)
        col = aliases.get(key, key)
        text = unescape_cell((value or "").strip()).strip()
        if col not in out or not out[col]:
            out[col] = text
    return out


@router.get("/columns")
async def list_columns() -> dict:
    """The columns of each type's file, with the heading the template has now."""
    out: dict[str, dict] = {}
    for entity, cfg in ENTITY_CONFIGS.items():
        labels = _labels(cfg)
        out[entity] = {
            "node_type": cfg.node_type.value,
            "columns": [
                {"name": col, "attribute": cfg.attr_map.get(col), "header": _header(cfg, col, labels)}
                for col in cfg.columns
            ],
        }
    return out


# ── CSV parsing ────────────────────────────────────────────────────────────────

def _parse_csv(content: bytes, cfg: EntityConfig, labels: dict[str, str] | None = None) -> tuple[list[dict], list[str]]:
    try:
        text = content.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = content.decode("latin-1")

    delimiter = _detect_delimiter(text)
    reader = csv.DictReader(io.StringIO(text), delimiter=delimiter)

    if not reader.fieldnames:
        return [], ["Filen verkar vara tom eller saknar rubrikrad."]

    aliases = _aliases(cfg, labels or {})
    fieldnames_norm = [aliases.get(_norm(f), _norm(f)) for f in reader.fieldnames]

    if "name" not in fieldnames_norm:
        return [], [f"Obligatorisk kolumn 'name' saknas. Hittade: {', '.join(reader.fieldnames)}"]

    rows: list[dict] = []
    errors: list[str] = []

    for i, raw_row in enumerate(reader, start=2):
        row = _columns_of(raw_row, aliases)

        name = row.get("name", "")
        if not name:
            errors.append(f"Rad {i}: 'name' är obligatoriskt och får inte vara tomt.")
            continue

        parsed: dict = {
            "id": _external_id(cfg, name),
            "name": name,
            "description": row.get("description", ""),
        }
        # Extra entity-specific columns
        for col in cfg.columns:
            if col not in ("name", "description"):
                parsed[col] = row.get(col, "")

        rows.append(parsed)

    return rows, errors


def _external_id(cfg: EntityConfig | None, name: str) -> str:
    if cfg and cfg.key_prefix:
        return f"{cfg.key_prefix}:{name.strip().lower()}"
    return f"csv-{uuid.uuid4().hex[:8]}"


def _server_names(value: str) -> list[str]:
    """"SRV-1, SRV-2" (or ; or |) → the names, without blanks or repeats."""
    names: list[str] = []
    for part in re.split(r"[,;|\n]", value or ""):
        part = part.strip()
        if part and part.lower() not in (n.lower() for n in names):
            names.append(part)
    return names


async def _connect_to_servers(
    repo: GraphRepository, links: list[tuple[str, str, list[str]]],
) -> tuple[int, list[str]]:
    """RUNS_ON from each imported object to the servers named in its row.
    Servers are found by name (any source, not archived); an existing
    connection is left alone, so a re-import adds nothing twice."""
    if not any(names for _, _, names in links):
        return 0, []
    servers = await repo.list_nodes(node_type=NodeType.SERVER.value, limit=100_000)
    by_name: dict[str, list[str]] = {}
    for n in servers:
        if not n.archived:
            by_name.setdefault(n.name.strip().lower(), []).append(str(n.id))
    existing = {
        (str(e.source_id), str(e.target_id))
        for e in await repo.list_edges(edge_type=EdgeType.RUNS_ON.value)
    }
    created = 0
    errors: list[str] = []
    for node_id, node_name, names in links:
        for server in names:
            found = by_name.get(server.lower(), [])
            if not found:
                errors.append(f"{node_name}: servern '{server}' finns inte")
                continue
            if len(found) > 1:
                errors.append(f"{node_name}: flera servrar heter '{server}' – kopplingen gjordes inte")
                continue
            if (node_id, found[0]) in existing:
                continue
            try:
                await repo.create_edge(EdgeCreate(
                    source_id=uuid.UUID(node_id), target_id=uuid.UUID(found[0]), type=EdgeType.RUNS_ON,
                ))
                existing.add((node_id, found[0]))
                created += 1
            except Exception as exc:
                log.warning("csv.import.runs_on.error", node=node_name, server=server, error=str(exc))
                errors.append(f"{node_name} → {server}: {exc}")
    return created, errors


# ── Unified CSV endpoints (must be before parameterized routes) ────────────────

def _all_attr_columns() -> list[str]:
    """Collect all unique attribute columns across all entity configs, preserving order."""
    seen: set[str] = set()
    cols: list[str] = []
    for cfg in ENTITY_CONFIGS.values():
        for col in cfg.columns:
            if col not in ("name", "description", cfg.servers_column) and col not in seen:
                seen.add(col)
                cols.append(col)
    return cols


def _unified_header(attr_cols: list[str]) -> list[str]:
    """The headings of the unified file. A column several types share gets an
    own name only when every type that has the column calls it the same."""
    labels = {entity: _labels(cfg) for entity, cfg in ENTITY_CONFIGS.items()}
    header: list[str] = []
    for col in attr_cols:
        names = {_header(cfg, col, labels[entity]) for entity, cfg in ENTITY_CONFIGS.items() if col in cfg.columns}
        header.append(names.pop() if len(names) == 1 else col)
    return header


def _export_columns(cfg: EntityConfig | None, attributes: dict) -> dict[str, str]:
    """An object's attributes as column → value: the fields the panel shows
    first, then what earlier imports stored under other keys."""
    if cfg is None:
        return {k: str(v) for k, v in attributes.items()}
    to_col = {attr: col for col, attr in cfg.attr_map.items()}
    out: dict[str, str] = {}
    for key, value in attributes.items():
        if key in to_col and value not in (None, ""):
            out[to_col[key]] = str(value)
    for key, value in attributes.items():
        if key in to_col:
            continue
        col = cfg.legacy_attrs.get(key, key)
        if value not in (None, "") and not out.get(col):
            out[col] = str(value)
    return out


@router.get("/template/unified")
async def download_unified_template() -> StreamingResponse:
    """Return a unified CSV template with all node types + connections."""
    attr_cols = _all_attr_columns()
    header = ["type", "name", "description"] + _unified_header(attr_cols)

    buf = io.StringIO()
    buf.write("# EA-applikation — Komplett import\n")
    buf.write("# Alla objekttyper och kopplingar i en fil\n\n")
    buf.write("[NODES]\n")
    writer = safe_writer(buf)
    writer.writerow(header)

    # Write example rows from each entity config
    for cfg in ENTITY_CONFIGS.values():
        for template_row in cfg.template_rows[:1]:  # first example row per type
            row_dict: dict[str, str] = {}
            row_dict["type"] = cfg.node_type.value
            # template_row matches cfg.columns order
            for i, col in enumerate(cfg.columns):
                if i < len(template_row):
                    row_dict[col] = template_row[i]
            csv_row = [row_dict.get("type", ""), row_dict.get("name", ""), row_dict.get("description", "")]
            for ac in attr_cols:
                csv_row.append(row_dict.get(ac, ""))
            writer.writerow(csv_row)

    buf.write("\n")
    buf.write("[CONNECTIONS]\n")
    writer.writerow(["source", "target", "type"])
    writer.writerow(["SAP S/4HANA", "Ekonomiprocesser", "SUPPORTS"])
    writer.writerow(["Workday", "Fakturahantering", "SUPPORTS"])
    writer.writerow(["Ekonomiprocesser", "Faktura", "USES"])
    writer.writerow(["SAP S/4HANA", "Faktura", "HANDLES"])
    writer.writerow(["SAP FI-modul", "Faktura", "REALIZES"])
    writer.writerow(["SAP S/4HANA", "SAP FI-modul", "CONTAINS"])
    writer.writerow(["SAP S/4HANA", "Azure SQL", "RUNS_ON"])
    writer.writerow(["SAP S/4HANA", "Workday", "INTEGRATES_WITH"])
    buf.seek(0)
    return StreamingResponse(
        iter([buf.getvalue()]),
        media_type="text/csv",
        headers={"Content-Disposition": "attachment; filename=ea_komplett_mall.csv"},
    )


@router.get("/export")
async def export_csv(user: CurrentUser | None = Depends(get_optional_user)) -> StreamingResponse:
    """Export all nodes and connections as a unified CSV, re-importable via /import/csv/unified."""
    repo: GraphRepository = get_repository()
    # Connections are written only between exported nodes, so hiding a node
    # hides its connections too.
    nodes = await filter_nodes(user, await repo.list_nodes(limit=100_000))
    edges = await repo.list_edges()

    attr_cols = _all_attr_columns()
    header = ["type", "name", "description"] + _unified_header(attr_cols)

    # Build a map from node UUID → name (for parent_id and connection resolution)
    id_to_name: dict[str, str] = {}
    for n in nodes:
        id_to_name[str(n.id)] = n.name

    buf = io.StringIO()
    buf.write("[NODES]\n")
    writer = safe_writer(buf)
    writer.writerow(header)

    for n in nodes:
        if n.archived:
            continue
        node_type = n.type.value if hasattr(n.type, "value") else str(n.type)
        # Map attributes back to columns
        attributes = dict(n.attributes or {})
        parent = attributes.pop("parent_id", None)
        col_vals = _export_columns(_CONFIG_BY_NAME.get(node_type), attributes)
        if parent:
            # Resolve parent UUID to name
            col_vals["parent_id"] = id_to_name.get(str(parent), str(parent))

        csv_row = [node_type, n.name, n.description or ""]
        for ac in attr_cols:
            csv_row.append(col_vals.get(ac, ""))
        writer.writerow(csv_row)

    buf.write("\n[CONNECTIONS]\n")
    writer.writerow(["source", "target", "type"])
    for e in edges:
        source_name = id_to_name.get(str(e.source_id))
        target_name = id_to_name.get(str(e.target_id))
        if source_name and target_name:
            edge_type = e.type.value if hasattr(e.type, "value") else str(e.type)
            writer.writerow([source_name, target_name, edge_type])

    buf.seek(0)
    return StreamingResponse(
        iter([buf.getvalue()]),
        media_type="text/csv",
        headers={"Content-Disposition": "attachment; filename=ea_export.csv"},
    )


@router.post("/preview/unified", dependencies=[Depends(require_admin)])
async def preview_unified_csv(file: UploadFile = File(...)) -> dict:
    """Parse a unified CSV and return what would be imported."""
    content = await file.read()
    nodes, edges, errors = _parse_unified_csv(content)
    return {
        "nodes": [{"id": n["id"], "type": n["type"].value, "name": n["name"], "description": n["description"], **n["attributes"]} for n in nodes],
        "edges": edges,
        "errors": errors,
        "total_nodes": len(nodes),
        "total_edges": len(edges),
    }


@router.post("/unified", dependencies=[Depends(require_admin)])
async def import_unified_csv(file: UploadFile = File(...)) -> dict:
    """Import all node types + connections from a single CSV file."""
    content = await file.read()
    node_rows, edge_rows, parse_errors = _parse_unified_csv(content)

    repo: GraphRepository = get_repository()
    nodes_created = nodes_updated = edges_created = 0
    import_errors: list[str] = list(parse_errors)

    # Map csv-id → actual UUID for connection resolution
    id_map: dict[str, str] = {}

    # Phase 1: Import nodes
    for row in node_rows:
        try:
            node_data = NodeCreate(
                type=row["type"],
                name=row["name"],
                description=row["description"] or None,
                external_source=ExternalSource.CSV,
                external_id=row["id"],
                attributes=row["attributes"],
            )
            result, was_created = await repo.upsert_node_by_external(
                ExternalSource.CSV.value, row["id"], node_data,
            )
            id_map[row["id"]] = str(result.id)
            id_map[row["name"]] = str(result.id)  # also allow lookup by name
            if was_created:
                nodes_created += 1
            else:
                nodes_updated += 1
        except Exception as exc:
            log.error("unified.import.node.error", row_id=row.get("id"), error=str(exc))
            import_errors.append(f"Node '{row.get('name', '?')}': {exc}")

    # Also build name→id map from existing nodes for connections referencing pre-existing nodes
    existing_nodes = await repo.list_nodes(limit=10_000)
    for n in existing_nodes:
        if n.external_id and n.external_id not in id_map:
            id_map[n.external_id] = str(n.id)
        if n.name not in id_map:
            id_map[n.name] = str(n.id)

    # Phase 1b: Resolve parent_id references (for process hierarchy)
    for row in node_rows:
        parent_csv_id = row["attributes"].get("parent_id")
        if not parent_csv_id:
            continue
        resolved_uuid = id_map.get(parent_csv_id)
        if resolved_uuid and resolved_uuid != row["attributes"].get("parent_id"):
            # Update the node's parent_id attribute to the actual UUID
            try:
                node_uuid = id_map.get(row["id"])
                if node_uuid:
                    await repo.update_node(
                        uuid.UUID(node_uuid),
                        NodeUpdate(attributes={**row["attributes"], "parent_id": resolved_uuid}),
                    )
            except Exception as exc:
                log.warning("unified.import.parent_resolve.error", node=row.get("name"), error=str(exc))

    # Phase 2: Import edges
    for row in edge_rows:
        try:
            source_uuid = id_map.get(row["source"])
            target_uuid = id_map.get(row["target"])
            if not source_uuid:
                import_errors.append(f"Connection row {row.get('line', '?')}: source '{row['source']}' not found")
                continue
            if not target_uuid:
                import_errors.append(f"Connection row {row.get('line', '?')}: target '{row['target']}' not found")
                continue
            edge_data = EdgeCreate(
                source_id=uuid.UUID(source_uuid),
                target_id=uuid.UUID(target_uuid),
                type=EdgeType(row["type"]),
            )
            await repo.create_edge(edge_data)
            edges_created += 1
        except Exception as exc:
            log.error("unified.import.edge.error", source=row.get("source"), target=row.get("target"), error=str(exc))
            import_errors.append(f"Connection '{row.get('source')}' → '{row.get('target')}': {exc}")

    log.info("unified.import.done", nodes_created=nodes_created, nodes_updated=nodes_updated, edges_created=edges_created)
    return {
        "source": "CSV (unified)",
        "nodes_created": nodes_created,
        "nodes_updated": nodes_updated,
        "edges_created": edges_created,
        "errors": import_errors,
    }


# ── Template download ──────────────────────────────────────────────────────────

@router.get("/template/{entity}")
async def download_template(entity: str) -> StreamingResponse:
    """Return a CSV template for the given entity type."""
    cfg = _get_config(entity)
    buf = io.StringIO()
    writer = safe_writer(buf)
    labels = _labels(cfg)
    writer.writerow([_header(cfg, col, labels) for col in cfg.columns])
    for row in cfg.template_rows:
        writer.writerow(row + [""] * (len(cfg.columns) - len(row)))
    buf.seek(0)
    return StreamingResponse(
        iter([buf.getvalue()]),
        media_type="text/csv",
        headers={"Content-Disposition": f"attachment; filename={cfg.filename}"},
    )


# ── Preview (dry-run) ──────────────────────────────────────────────────────────

@router.post("/preview/{entity}", dependencies=[Depends(require_admin)])
async def preview_csv(entity: str, file: UploadFile = File(...)) -> dict:
    """Parse a CSV and return rows that would be imported — no database writes."""
    cfg = _get_config(entity)
    content = await file.read()
    rows, errors = _parse_csv(content, cfg, _labels(cfg))
    return {"rows": rows, "errors": errors, "total": len(rows)}


# ── Import ─────────────────────────────────────────────────────────────────────

@router.post("/{entity}", dependencies=[Depends(require_admin)])
async def import_csv(entity: str, file: UploadFile = File(...)) -> dict:
    """Parse a CSV file and upsert nodes of the given entity type."""
    cfg = _get_config(entity)
    content = await file.read()
    rows, parse_errors = _parse_csv(content, cfg, _labels(cfg))

    if not rows and parse_errors:
        raise HTTPException(status_code=422, detail=parse_errors)

    repo: GraphRepository = get_repository()
    created = updated = 0
    import_errors: list[str] = list(parse_errors)

    # Map csv-id / name → actual UUID for parent_id resolution
    id_map: dict[str, str] = {}
    server_links: list[tuple[str, str, list[str]]] = []

    for row in rows:
        try:
            attrs: dict = {}
            for csv_col, attr_key in cfg.attr_map.items():
                if row.get(csv_col):
                    attrs[attr_key] = row[csv_col]

            # Store raw parent_id for later resolution
            raw_parent_id = row.get("parent_id", "")
            if raw_parent_id:
                attrs["parent_id"] = raw_parent_id  # placeholder — resolved below

            node_data = NodeCreate(
                type=cfg.node_type,
                name=row["name"],
                description=row["description"] or None,
                external_source=ExternalSource.CSV,
                external_id=row["id"],
                attributes=attrs,
            )
            result, was_created = await repo.upsert_node_by_external(
                ExternalSource.CSV.value,
                row["id"],
                node_data,
            )
            id_map[row["id"]] = str(result.id)
            id_map[row["name"]] = str(result.id)
            if cfg.servers_column:
                server_links.append((str(result.id), row["name"], _server_names(row.get(cfg.servers_column, ""))))
            if was_created:
                created += 1
            else:
                updated += 1
        except Exception as exc:
            log.error("csv.import.error", entity=entity, row_id=row.get("id"), error=str(exc))
            import_errors.append(f"{row.get('id', '?')}: {exc}")

    # Also index existing nodes so parent_id can reference pre-existing processes
    existing_nodes = await repo.list_nodes(node_type=cfg.node_type.value, limit=10_000)
    for n in existing_nodes:
        if n.external_id and n.external_id not in id_map:
            id_map[n.external_id] = str(n.id)
        if n.name not in id_map:
            id_map[n.name] = str(n.id)

    # Resolve parent_id references (CSV id or name → actual UUID)
    for row in rows:
        raw_parent = row.get("parent_id", "")
        if not raw_parent:
            continue
        resolved = id_map.get(raw_parent)
        if not resolved:
            import_errors.append(f"{row.get('id', '?')}: parent_id '{raw_parent}' not found")
            continue
        node_uuid = id_map.get(row["id"])
        if not node_uuid:
            continue
        try:
            # Re-read current attributes, set resolved parent_id
            current = await repo.get_node(uuid.UUID(node_uuid))
            if current:
                new_attrs = dict(current.attributes)
                new_attrs["parent_id"] = resolved
                await repo.update_node(uuid.UUID(node_uuid), NodeUpdate(attributes=new_attrs))
        except Exception as exc:
            log.warning("csv.import.parent_resolve.error", node=row.get("name"), error=str(exc))

    connections, link_errors = await _connect_to_servers(repo, server_links)
    import_errors.extend(link_errors)

    log.info("csv.import.done", entity=entity, created=created, updated=updated,
             connections=connections, errors=len(import_errors))
    return {
        "source": "CSV",
        "total": len(rows),
        "created": created,
        "updated": updated,
        "connections": connections,
        "errors": import_errors,
    }


# ── Unified CSV (all types + connections in one file) ─────────────────────────

NODE_TYPE_MAP: dict[str, NodeType] = {
    "process": NodeType.PROCESS,
    "application": NodeType.APPLICATION,
    "informationobject": NodeType.INFORMATION_OBJECT,
    "informationsource": NodeType.INFORMATION_SOURCE,
    "technologycomponent": NodeType.TECHNOLOGY_COMPONENT,
    "server": NodeType.SERVER,
    "serverservice": NodeType.SERVER_SERVICE,
}

# The per-type configuration of each type, for its column → attribute names
# and its key in the unified file.
_CONFIG_BY_TYPE: dict[NodeType, EntityConfig] = {c.node_type: c for c in ENTITY_CONFIGS.values()}
_CONFIG_BY_NAME: dict[str, EntityConfig] = {c.node_type.value: c for c in ENTITY_CONFIGS.values()}

# Headings of the unified file that are never a field.
_UNIFIED_FIXED = frozenset({"id", "type", "name", "description"})

EDGE_TYPE_SET = {e.value for e in EdgeType}


def _detect_delimiter(text: str) -> str:
    """Auto-detect CSV delimiter (comma or semicolon) from the first data lines."""
    for line in text.splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith(("#", "[")):
            continue
        # First real data/header line — check which delimiter produces more columns
        if stripped.count(";") > stripped.count(","):
            return ";"
        return ","
    return ","


def _parse_unified_csv(content: bytes) -> tuple[list[dict], list[dict], list[str]]:
    """Parse a unified CSV. Returns (node_rows, edge_rows, errors)."""
    try:
        text = content.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = content.decode("latin-1")

    if not text.strip():
        return [], [], ["File is empty."]

    delimiter = _detect_delimiter(text)

    # What a heading means depends on the row's type; a heading the type does
    # not know is tried as any other type's column.
    type_aliases = {cfg.node_type: _aliases(cfg, _labels(cfg), _UNIFIED_FIXED) for cfg in ENTITY_CONFIGS.values()}
    any_alias: dict[str, str] = {}
    for aliases in type_aliases.values():
        for heading, col in aliases.items():
            if heading == col:
                any_alias[heading] = col
    for aliases in type_aliases.values():
        for heading, col in aliases.items():
            any_alias.setdefault(heading, col)

    # Split text into sections, then parse each with csv.reader for proper multiline handling
    nodes_text = ""
    edges_text = ""
    section = "nodes"

    # Remove comment lines and split by section markers
    clean_lines: list[str] = []
    for raw_line in text.splitlines():
        stripped = raw_line.strip()
        if stripped.upper() in ("[NODES]", "[OBJEKT]"):
            if clean_lines:
                nodes_text = "\n".join(clean_lines)
                clean_lines = []
            section = "nodes"
            continue
        if stripped.upper() in ("[CONNECTIONS]", "[KOPPLINGAR]"):
            if section == "nodes":
                nodes_text = "\n".join(clean_lines)
            clean_lines = []
            section = "edges"
            continue
        if stripped.startswith("#"):
            continue
        clean_lines.append(raw_line)

    if section == "nodes":
        nodes_text = "\n".join(clean_lines)
    elif section == "edges":
        edges_text = "\n".join(clean_lines)

    nodes: list[dict] = []
    edges: list[dict] = []
    errors: list[str] = []

    # Parse nodes section
    if nodes_text.strip():
        reader = csv.DictReader(io.StringIO(nodes_text), delimiter=delimiter)
        if reader.fieldnames:
            fieldnames = [_norm(f) for f in reader.fieldnames]
            reader.fieldnames = fieldnames
            if "type" not in fieldnames or "name" not in fieldnames:
                errors.append(f"Node header must include 'type' and 'name'. Got: {', '.join(fieldnames)}")
                return [], [], errors
            for row_num, raw_row in enumerate(reader, start=2):
                row = {k.strip().lower() if k else "": unescape_cell((v or "").strip()).strip() for k, v in raw_row.items() if k}
                name = row.get("name", "")
                node_type_raw = row.get("type", "")
                if not name:
                    errors.append(f"Node row {row_num}: 'name' is required.")
                    continue
                if not node_type_raw:
                    errors.append(f"Node row {row_num}: 'type' is required.")
                    continue
                node_type_key = node_type_raw.lower().replace(" ", "").replace("_", "")
                if node_type_key not in NODE_TYPE_MAP:
                    errors.append(f"Node row {row_num}: Unknown type '{node_type_raw}'. Valid: Process, Application, InformationObject, InformationSource, TechnologyComponent, Server, ServerService")
                    continue
                node_type = NODE_TYPE_MAP[node_type_key]
                cfg = _CONFIG_BY_TYPE.get(node_type)
                # The attributes go under the names the pages read (leverantör,
                # hostnamn …), not the column names.
                own = type_aliases.get(node_type, {})
                attrs: dict[str, str] = {}
                for k, v in row.items():
                    if k in _UNIFIED_FIXED or not v:
                        continue
                    col = own.get(k) or any_alias.get(k) or k
                    if cfg and col == cfg.servers_column:
                        continue
                    attrs.setdefault(cfg.attr_map.get(col, col) if cfg else col, v)
                nodes.append({
                    "line": row_num,
                    "id": _external_id(cfg, name),
                    "type": node_type,
                    "name": name,
                    "description": row.get("description", "").strip(),
                    "attributes": attrs,
                })

    # Parse edges section
    if edges_text.strip():
        reader = csv.DictReader(io.StringIO(edges_text), delimiter=delimiter)
        if reader.fieldnames:
            reader.fieldnames = [f.strip().lower() for f in reader.fieldnames]
            for row_num, raw_row in enumerate(reader, start=2):
                row = {k.strip().lower() if k else "": unescape_cell((v or "").strip()).strip() for k, v in raw_row.items() if k}
                source = row.get("source", "")
                target = row.get("target", "")
                edge_type = row.get("type", "").upper().replace(" ", "_")
                if not source or not target or not edge_type:
                    errors.append(f"Connection row {row_num}: 'source', 'target', and 'type' are required.")
                    continue
                if edge_type not in EDGE_TYPE_SET:
                    errors.append(f"Connection row {row_num}: Unknown type '{edge_type}'. Valid: {', '.join(sorted(EDGE_TYPE_SET))}")
                    continue
                edges.append({
                    "line": row_num,
                    "source": source,
                    "target": target,
                    "type": edge_type,
                })

    return nodes, edges, errors


