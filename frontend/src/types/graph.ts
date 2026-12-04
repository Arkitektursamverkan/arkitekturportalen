export type NodeType =
  | "Process"
  | "Application"
  | "InformationObject"
  | "InformationSource"
  | "TechnologyComponent"
  | "Server"
  | "ServerService"
  // An object in a list an admin added; attributes.list_key names the list.
  | "CustomObject";

export type EdgeType =
  | "USES"
  | "SUPPORTS"
  | "HANDLES"
  | "REALIZES"
  | "CONTAINS"
  | "RUNS_ON"
  | "INTEGRATES_WITH";

export type ExternalSource = "NONE" | "SHAREPOINT" | "2C8";

/** Which way information flows over an INTEGRATES_WITH edge, relative to the
 *  edge's own source and target. */
export type IntegrationDirection =
  | "SOURCE_TO_TARGET"
  | "BIDIRECTIONAL"
  | "TARGET_TO_SOURCE";

export interface GraphNode {
  id: string;
  type: NodeType;
  name: string;
  description?: string | null;
  external_source: ExternalSource;
  archived: boolean;
  admin_hidden?: boolean;
  is_structure?: boolean;
  /** Marked by hand: the business cannot do without it. */
  is_critical?: boolean;
  attributes: Record<string, unknown>;
  /** Fields changed here that the source does not have yet: "name",
   *  "description" or "attr:<key>" → when and by whom. */
  local_changes?: Record<string, { at: string; by: string }>;
}

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  type: EdgeType;
  attributes: Record<string, unknown>;
}

export interface GraphData {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export interface NodeRead extends GraphNode {
  external_id?: string | null;
  last_synced_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface EdgeRead {
  id: string;
  source_id: string;
  target_id: string;
  type: EdgeType;
  attributes: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface NodeCreate {
  type: NodeType;
  name: string;
  description?: string;
  external_source?: ExternalSource;
  external_id?: string;
  is_critical?: boolean;
  attributes?: Record<string, unknown>;
}

export interface EdgeCreate {
  source_id: string;
  target_id: string;
  type: EdgeType;
  /** Only meaningful for INTEGRATES_WITH; the backend defaults it to BIDIRECTIONAL. */
  direction?: IntegrationDirection;
  attributes?: Record<string, unknown>;
}

export type FlagType =
  | "INCOMPLETE"
  | "OUTDATED"
  | "INCORRECT"
  /** On a process: the DIAGRAM does not show the process as it is documented. */
  | "PROCESS_IMAGE_WRONG"
  /** On a process: what is done deviates from what is documented. */
  | "PROCESS_DEVIATION"
  /** On any other object: what is done or run deviates from what is documented. */
  | "DEVIATION"
  /** From someone who may not edit the object: it ought to be marked critical. */
  | "CRITICAL_PROPOSED";

/** The flags raised from the process view — only valid on a Process. */
export const PROCESS_FLAG_TYPES: FlagType[] = ["PROCESS_IMAGE_WRONG", "PROCESS_DEVIATION"];
/** Every flag type, in the order lists and filters show them. */
export const ALL_FLAG_TYPES: FlagType[] = [
  "INCOMPLETE", "OUTDATED", "INCORRECT", "DEVIATION", ...PROCESS_FLAG_TYPES, "CRITICAL_PROPOSED",
];

/**
 * What the flag dialog offers on an object of the given type — the same
 * wherever the dialog is opened from. A process has its own deviation type
 * and can also have its diagram flagged.
 */
export function flagTypesFor(nodeType: string): FlagType[] {
  return nodeType === "Process"
    ? ["INCOMPLETE", "OUTDATED", "INCORRECT", "PROCESS_DEVIATION", "PROCESS_IMAGE_WRONG"]
    : ["INCOMPLETE", "OUTDATED", "INCORRECT", "DEVIATION"];
}
/** Chip colour per flag type. */
export const FLAG_COLORS: Record<FlagType, "warning" | "default" | "error" | "info"> = {
  INCOMPLETE: "warning",
  OUTDATED: "default",
  INCORRECT: "error",
  PROCESS_IMAGE_WRONG: "error",
  PROCESS_DEVIATION: "info",
  DEVIATION: "info",
  CRITICAL_PROPOSED: "error",
};

export interface NodeFlag {
  id: string;
  node_id: string;
  flag_type: FlagType;
  description: string | null;
  created_by: string | null;
  created_at: string;
  response: string | null;
  responded_by: string | null;
  responded_at: string | null;
}

export interface OverlapGapsData {
  overlaps: {
    overlapping_processes: Array<{ id: string; name: string; app_count: number; app_names: string[] }>;
    overlapping_info_objects: Array<{ id: string; name: string; app_count: number; app_names: string[] }>;
  };
  gaps: {
    unsupported_processes: Array<{ id: string; name: string; external_source: string }>;
    unrealized_info_objects: Array<{ id: string; name: string }>;
    orphaned_applications: Array<{ id: string; name: string; external_source: string }>;
  };
}
