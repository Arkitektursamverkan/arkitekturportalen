import type { EdgeRead, IntegrationDirection, NodeRead } from "@/types/graph";
import { isCountedProcess, structuralProcessIds } from "@/utils/processStructure";

/**
 * Avbrottssimulering: what stops working when an object goes down?
 *
 * The connections say what depends on what:
 *
 *   A RUNS_ON B          A needs B (application on a component or server,
 *                        component or server service on a server)
 *   A SUPPORTS P         the process P needs the application A
 *   P USES X             the process P needs X
 *   A CONTAINS X         X lives in A (information source or component of an
 *                        application, information object in a source)
 *   S REALIZES O         the information object O is held by S
 *   A HANDLES O          the information object O is handled in A
 *   A INTEGRATES_WITH B  whoever receives information is disturbed, not down
 *
 * Two outcomes: `down` — something the object needs is gone — and `degraded`
 * — it only loses an integration. An integration is followed one step: the
 * applications next to a failed one are disturbed, and so is what needs them,
 * but the disturbance is not carried on over further integrations, or one
 * outage would colour the whole landscape.
 *
 * An information object is where the trail ends. The same information usually
 * lives in several places, so losing one of them does not take down every
 * process that uses it.
 */

export type Impact = "down" | "degraded";

export interface AffectedObject {
  node: NodeRead;
  impact: Impact;
  /** From the failed object to this one, both ends included. */
  path: NodeRead[];
}

export interface OutageOptions {
  /** Count applications that lose an integration as disturbed. Default true. */
  integrations?: boolean;
}

/** The object types an outage can start in. */
export const OUTAGE_START_TYPES = [
  "Application", "TechnologyComponent", "Server", "ServerService", "InformationSource",
] as const;

/** The object types that can be marked critical. */
export const CRITICAL_TYPES = [
  "Process", "Application", "InformationObject", "InformationSource",
  "TechnologyComponent", "Server", "ServerService",
] as const;

export function canBeCritical(type: string): boolean {
  return (CRITICAL_TYPES as readonly string[]).includes(type);
}

interface Dependency {
  /** Goes down (or is disturbed) … */
  dependent: string;
  /** … when this one does. */
  on: string;
  soft: boolean;
}

function dependenciesOf(edge: EdgeRead, typeOf: (id: string) => string | undefined): Dependency[] {
  const { source_id: s, target_id: t } = edge;
  switch (edge.type) {
    case "RUNS_ON":
      return [{ dependent: s, on: t, soft: false }];
    case "SUPPORTS":
    case "CONTAINS":
    case "REALIZES":
    case "HANDLES":
      return [{ dependent: t, on: s, soft: false }];
    case "USES":
      // An object in an own list may "use" anything; what that means is the
      // installation's to say, so only a process's use counts.
      return typeOf(s) === "Process" ? [{ dependent: s, on: t, soft: false }] : [];
    case "INTEGRATES_WITH": {
      const direction = (edge.attributes?.direction as IntegrationDirection | undefined) ?? "BIDIRECTIONAL";
      const out: Dependency[] = [];
      if (direction !== "TARGET_TO_SOURCE") out.push({ dependent: t, on: s, soft: true });
      if (direction !== "SOURCE_TO_TARGET") out.push({ dependent: s, on: t, soft: true });
      return out;
    }
    default:
      return [];
  }
}

/** The objects a simulation reckons with: live ones, and of processes only real work. */
function liveNodes(nodes: NodeRead[]): Map<string, NodeRead> {
  const structural = structuralProcessIds(nodes);
  const live = new Map<string, NodeRead>();
  for (const n of nodes) {
    if (n.archived) continue;
    if (n.type === "Process" && !isCountedProcess(n, structural)) continue;
    live.set(n.id, n);
  }
  return live;
}

/** Everything that depends on each object, built once and reused per simulation. */
export interface OutageModel {
  nodes: Map<string, NodeRead>;
  /** on → the objects that need it. */
  dependents: Map<string, Array<{ id: string; soft: boolean }>>;
}

export function buildOutageModel(nodes: NodeRead[], edges: EdgeRead[]): OutageModel {
  const live = liveNodes(nodes);
  const dependents: OutageModel["dependents"] = new Map();
  for (const edge of edges) {
    if (!live.has(edge.source_id) || !live.has(edge.target_id)) continue;
    for (const d of dependenciesOf(edge, (id) => live.get(id)?.type)) {
      const list = dependents.get(d.on) ?? [];
      list.push({ id: d.dependent, soft: d.soft });
      dependents.set(d.on, list);
    }
  }
  return { nodes: live, dependents };
}

/**
 * What is affected when `failedIds` go down. The failed objects themselves
 * are not in the result. Each object is reported once, with the shortest way
 * to it; `down` wins over `degraded`.
 */
export function simulateOutage(
  model: OutageModel,
  failedIds: Iterable<string>,
  options: OutageOptions = {},
): AffectedObject[] {
  const { nodes, dependents } = model;
  const failed = new Set([...failedIds].filter((id) => nodes.has(id)));
  const impact = new Map<string, Impact>();
  const parent = new Map<string, string>();

  // The trail ends at an information object (see above).
  const carriesOn = (id: string) => nodes.get(id)?.type !== "InformationObject";

  const spread = (start: string[], as: Impact, follow: (soft: boolean) => boolean): string[] => {
    const reached: string[] = [];
    const queue = [...start];
    for (let i = 0; i < queue.length; i++) {
      const current = queue[i];
      if (!carriesOn(current)) continue;
      for (const dep of dependents.get(current) ?? []) {
        if (!follow(dep.soft)) continue;
        if (failed.has(dep.id) || impact.has(dep.id)) continue;
        impact.set(dep.id, as);
        parent.set(dep.id, current);
        reached.push(dep.id);
        queue.push(dep.id);
      }
    }
    return reached;
  };

  // 1. What needs something that is gone is gone too.
  const down = spread([...failed], "down", (soft) => !soft);

  if (options.integrations ?? true) {
    // 2. One step over an integration: the neighbours are disturbed …
    const neighbours: string[] = [];
    for (const id of [...failed, ...down]) {
      for (const dep of dependents.get(id) ?? []) {
        if (!dep.soft || failed.has(dep.id) || impact.has(dep.id)) continue;
        impact.set(dep.id, "degraded");
        parent.set(dep.id, id);
        neighbours.push(dep.id);
      }
    }
    // 3. … and so is what needs them.
    spread(neighbours, "degraded", (soft) => !soft);
  }

  const pathTo = (id: string): NodeRead[] => {
    const path: NodeRead[] = [];
    for (let at: string | undefined = id; at; at = parent.get(at)) path.unshift(nodes.get(at)!);
    return path;
  };

  return [...impact].map(([id, how]) => ({ node: nodes.get(id)!, impact: how, path: pathTo(id) }));
}

export interface OutageSummary {
  processes: number;
  criticalProcesses: number;
  /** Critical objects of any type, the processes included. */
  critical: number;
  total: number;
}

export function summarize(affected: AffectedObject[]): OutageSummary {
  let processes = 0, criticalProcesses = 0, critical = 0;
  for (const a of affected) {
    if (a.node.is_critical) critical++;
    if (a.node.type !== "Process") continue;
    processes++;
    if (a.node.is_critical) criticalProcesses++;
  }
  return { processes, criticalProcesses, critical, total: affected.length };
}

export interface OutageRanking extends OutageSummary {
  node: NodeRead;
}

/**
 * Every possible single outage, worst first: most critical processes, then
 * most critical objects, then most processes. Outages that touch nothing are
 * left out.
 */
export function rankOutages(model: OutageModel, options: OutageOptions = {}): OutageRanking[] {
  const out: OutageRanking[] = [];
  for (const node of model.nodes.values()) {
    if (!(OUTAGE_START_TYPES as readonly string[]).includes(node.type)) continue;
    const summary = summarize(simulateOutage(model, [node.id], options));
    if (summary.total > 0) out.push({ node, ...summary });
  }
  return out.sort((a, b) =>
    b.criticalProcesses - a.criticalProcesses ||
    b.critical - a.critical ||
    b.processes - a.processes ||
    b.total - a.total ||
    a.node.name.localeCompare(b.node.name, "sv"));
}
