import type { ComponentNode, MatchOptions, NetNode } from './types';
import {
  effectivePinGroup,
  normalizeLabelKey,
  normalizeRefKey,
  normalizeTypeToken,
  normalizeValueKey,
} from './model';

export type NodeKind = 'component' | 'net';

export interface MatchGraphNode {
  id: string;
  kind: NodeKind;
  index: number;
  canonicalIndex: number;
  component?: ComponentNode;
  net?: NetNode;
  /** Normalised labels used for matching and WL hashing. */
  typeKey: string;
  valueKey: string;
  refKey: string;
  rawLabelKey: string;
}

export interface MatchGraphEdge {
  id: string;
  compId: string;
  netId: string;
  /** Original pin spelling, used for edge labels. */
  pin: string;
  /** Effective equivalence class used for comparison. */
  pinGroup: string;
}

export interface IncidentEdge {
  edgeId: string;
  neighborId: string;
  pinGroup: string;
  pin: string;
  compId: string;
  netId: string;
}

/**
 * Bipartite multigraph ready for VF2 and WL. Multiple edges between the same
 * component and net are kept (e.g. both passive pins tied to one net).
 */
export interface MatchGraph {
  nodes: MatchGraphNode[];
  nodeById: Map<string, MatchGraphNode>;
  indexById: Map<string, number>;
  edges: MatchGraphEdge[];
  adj: Map<string, Map<string, string[]>>;
  incident: Map<string, IncidentEdge[]>;
}

export function buildMatchGraph(netlist: { components: ComponentNode[]; nets: NetNode[] }, options: MatchOptions): MatchGraph {
  const nodes: MatchGraphNode[] = [];
  const nodeById = new Map<string, MatchGraphNode>();
  const indexById = new Map<string, number>();
  const addNode = (node: MatchGraphNode): void => {
    node.index = nodes.length;
    nodes.push(node);
    nodeById.set(node.id, node);
    indexById.set(node.id, node.index);
  };

  netlist.components.forEach((comp, i) => {
    addNode({
      id: comp.id,
      kind: 'component',
      index: 0,
      canonicalIndex: i,
      component: comp,
      typeKey: normalizeTypeToken(comp.type),
      valueKey: normalizeValueKey(comp.value, comp.type),
      refKey: normalizeRefKey(comp.rawRef),
      rawLabelKey: '',
    });
  });
  netlist.nets.forEach((net, i) => {
    addNode({
      id: net.id,
      kind: 'net',
      index: 0,
      canonicalIndex: i,
      net,
      typeKey: '',
      valueKey: '',
      refKey: '',
      rawLabelKey: net.rawLabel !== undefined ? normalizeLabelKey(net.rawLabel) : '',
    });
  });

  const edges: MatchGraphEdge[] = [];
  const adj = new Map<string, Map<string, string[]>>();
  const incident = new Map<string, IncidentEdge[]>();
  for (const node of nodes) {
    adj.set(node.id, new Map());
    incident.set(node.id, []);
  }

  for (const net of netlist.nets) {
    for (const attachment of net.attachments) {
      const compNode = nodeById.get(attachment.componentId);
      if (!compNode || !compNode.component) continue;
      const comp = compNode.component;
      const pinGroup = effectivePinGroup(comp, attachment.pin, options.passiveSymmetry);
      const edge: MatchGraphEdge = {
        id: `E${edges.length + 1}`,
        compId: comp.id,
        netId: net.id,
        pin: attachment.pin,
        pinGroup,
      };
      edges.push(edge);

      const compAdj = adj.get(comp.id) as Map<string, string[]>;
      const labels = compAdj.get(net.id);
      if (labels) labels.push(pinGroup);
      else compAdj.set(net.id, [pinGroup]);

      const netAdj = adj.get(net.id) as Map<string, string[]>;
      const netLabels = netAdj.get(comp.id);
      if (netLabels) netLabels.push(pinGroup);
      else netAdj.set(comp.id, [pinGroup]);

      const compIncident: IncidentEdge = {
        edgeId: edge.id,
        neighborId: net.id,
        pinGroup,
        pin: attachment.pin,
        compId: comp.id,
        netId: net.id,
      };
      const netIncident: IncidentEdge = {
        edgeId: edge.id,
        neighborId: comp.id,
        pinGroup,
        pin: attachment.pin,
        compId: comp.id,
        netId: net.id,
      };
      (incident.get(comp.id) as IncidentEdge[]).push(compIncident);
      (incident.get(net.id) as IncidentEdge[]).push(netIncident);
    }
  }

  for (const neighborMap of adj.values()) {
    for (const labels of neighborMap.values()) labels.sort();
  }

  return { nodes, nodeById, indexById, edges, adj, incident };
}

/** Base node-label compatibility used by subgraph matching and prefix checks. */
export function nodeBaseCompatible(a: MatchGraphNode, b: MatchGraphNode, options: MatchOptions): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'component') {
    if (a.typeKey !== b.typeKey || a.valueKey !== b.valueKey) return false;
    if (!options.ignoreRefDesignators && a.refKey !== b.refKey) return false;
    return true;
  }
  if (!options.ignoreNetNames) return a.rawLabelKey === b.rawLabelKey;
  return true;
}

/**
 * Base class key used for candidate restriction in subgraph mode, where full
 * WL colours cannot be compared because the host may contain extra context.
 */
export function baseClassKey(node: MatchGraphNode, options: MatchOptions): string {
  if (node.kind === 'component') {
    const ref = options.ignoreRefDesignators ? '' : `|${node.refKey}`;
    return `C|${node.typeKey}|${node.valueKey}${ref}`;
  }
  return options.ignoreNetNames ? 'N' : `N|${node.rawLabelKey}`;
}

export function degreeOf(graph: MatchGraph, nodeId: string): number {
  return graph.incident.get(nodeId)?.length ?? 0;
}
