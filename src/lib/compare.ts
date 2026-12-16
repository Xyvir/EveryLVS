import type { CanonicalNetlist, MatchOptions } from './types';
import {
  baseClassKey,
  buildMatchGraph,
  type MatchGraph,
  type MatchGraphNode,
  type NodeKind,
} from './graph';
import { computeWL, type WLMap, type WLRecord } from './wl';
import { vf2Match, type Vf2Mode, type Vf2Result } from './vf2';
import { canonicalNodeOrder } from './canonical';
import { normalizePair } from './normalize';

export type Side = 'source' | 'target';
export type NodeStatus = 'verified' | 'divergent' | 'context';
export type EdgeStatus = NodeStatus;
export type ComparisonStatus = 'match' | 'subgraph' | 'mismatch' | 'empty';

export interface NodeView {
  id: string;
  side: Side;
  kind: NodeKind;
  status: NodeStatus;
  rawRef?: string;
  type?: string;
  value?: string;
  rawLabel?: string;
  displayName: string;
  subLabel: string;
  /** Label shown inside the Cytoscape node. */
  cyLabel: string;
  lineRefs: number[];
  wl: WLRecord | null;
}

export interface EdgeView {
  id: string;
  sourceId: string;
  targetId: string;
  pin: string;
  pinGroup: string;
  status: EdgeStatus;
}

export interface SideView {
  side: Side;
  netlist: CanonicalNetlist;
  nodes: NodeView[];
  edges: EdgeView[];
  nodeById: Map<string, NodeView>;
  componentCount: number;
  netCount: number;
  nodeCount: number;
  edgeCount: number;
  /** Topology-derived node order used by the visualizer. */
  canonicalOrder: string[];
}

export interface SinglePinFix {
  side: Side;
  componentId: string;
  componentRawRef: string;
  pin: string;
  fromNetId: string;
  toNetId: string;
  fromNetLabel: string;
  toNetLabel: string;
}

export interface ComparisonResult {
  status: ComparisonStatus;
  options: MatchOptions;
  source: SideView;
  target: SideView;
  /** Verified / embedded counterpart maps (node id in one side -> node id in the other). */
  sourceToTarget: Map<string, string>;
  targetToSource: Map<string, string>;
  /** Nearest divergent node by WL fingerprint, used for the hover trace only. */
  sourceNearest: Map<string, string>;
  targetNearest: Map<string, string>;
  divergentSource: number;
  divergentTarget: number;
  divergentTotal: number;
  verifiedPairs: number;
  contextSource: number;
  contextTarget: number;
  vf2Mode: Vf2Mode | null;
  vf2Matched: boolean;
  vf2Steps: number;
  vf2Reason?: string;
  /** One pin move that would make the graphs isomorphic, when a mismatch is one edit away. */
  singleFix?: SinglePinFix;
  engineNote: string;
  wl: { source: WLMap; target: WLMap };
}

/* ------------------------------------------------------------------ */
/* WL multiset subtraction + nearest candidate search                  */
/* ------------------------------------------------------------------ */

interface WLDiffResult {
  sourceToTarget: Map<string, string>;
  targetToSource: Map<string, string>;
  sourceStatus: Map<string, NodeStatus>;
  targetStatus: Map<string, NodeStatus>;
  sourceEdgeStatus: Map<string, EdgeStatus>;
  targetEdgeStatus: Map<string, EdgeStatus>;
  sourceNearest: Map<string, string>;
  targetNearest: Map<string, string>;
}

function wlGroupKey(node: MatchGraphNode, record: WLRecord): string {
  return `${node.kind}|${record.r3}`;
}

function groupNodesByWL(graph: MatchGraph, wl: WLMap): Map<string, MatchGraphNode[]> {
  const groups = new Map<string, MatchGraphNode[]>();
  for (const node of graph.nodes) {
    const record = wl.get(node.id);
    if (!record) continue;
    const key = wlGroupKey(node, record);
    const list = groups.get(key);
    if (list) list.push(node);
    else groups.set(key, [node]);
  }
  return groups;
}

function multisetOverlap(a: readonly string[], b: readonly string[]): number {
  let i = 0;
  let j = 0;
  let common = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      common += 1;
      i += 1;
      j += 1;
    } else if (a[i] < b[j]) {
      i += 1;
    } else {
      j += 1;
    }
  }
  return common;
}

/**
 * Similarity used only to pick a "nearest WL candidate" for a divergent node.
 * Returns -Infinity when the two nodes cannot plausibly correspond.
 */
function nearestScore(
  a: MatchGraphNode,
  wa: WLRecord,
  b: MatchGraphNode,
  wb: WLRecord,
  options: MatchOptions,
): number {
  if (a.kind !== b.kind) return -Infinity;
  let score = 1;

  if (a.kind === 'component') {
    // A component without a same-type partner has no useful nearest candidate.
    if (a.typeKey !== b.typeKey) return -Infinity;
    score += 4; // same functional type
    if (a.valueKey === b.valueKey) score += 4;
    if (a.refKey === b.refKey) score += 1;
  } else if (!options.ignoreNetNames && a.rawLabelKey === b.rawLabelKey) {
    score += 3;
  }

  if (wa.r0 === wb.r0) score += 5;
  if (wa.r1 === wb.r1) score += 3;
  if (wa.r2 === wb.r2) score += 2;
  if (wa.r3 === wb.r3) score += 2;

  const overlap = multisetOverlap(wa.neighborFinal, wb.neighborFinal);
  const union = wa.neighborFinal.length + wb.neighborFinal.length - overlap;
  if (union > 0) score += 4 * (overlap / union);

  return score;
}

function findNearest(
  sourceNodes: MatchGraphNode[],
  sourceWL: WLMap,
  targetNodes: MatchGraphNode[],
  targetWL: WLMap,
  options: MatchOptions,
): Map<string, string> {
  const nearest = new Map<string, string>();
  for (const node of sourceNodes) {
    const aWL = sourceWL.get(node.id) as WLRecord;
    let bestId: string | null = null;
    let bestScore = -Infinity;
    for (const candidate of targetNodes) {
      const bWL = targetWL.get(candidate.id) as WLRecord;
      const score = nearestScore(node, aWL, candidate, bWL, options);
      if (score > bestScore + 1e-9) {
        bestScore = score;
        bestId = candidate.id;
      }
    }
    const threshold = node.kind === 'component' ? 4 : 2.5;
    if (bestId !== null && bestScore >= threshold) nearest.set(node.id, bestId);
  }
  return nearest;
}

function computeWLDiff(
  sourceGraph: MatchGraph,
  targetGraph: MatchGraph,
  sourceWL: WLMap,
  targetWL: WLMap,
  options: MatchOptions,
): WLDiffResult {
  const sourceStatus = new Map<string, NodeStatus>();
  const targetStatus = new Map<string, NodeStatus>();
  for (const node of sourceGraph.nodes) sourceStatus.set(node.id, 'divergent');
  for (const node of targetGraph.nodes) targetStatus.set(node.id, 'divergent');

  const sourceGroups = groupNodesByWL(sourceGraph, sourceWL);
  const targetGroups = groupNodesByWL(targetGraph, targetWL);

  const sourceToTarget = new Map<string, string>();
  const targetToSource = new Map<string, string>();

  // Multiset subtraction: pair equal final WL hashes one-to-one, in canonical
  // node order. Leftover nodes on either side stay DIVERGENT.
  for (const [key, sNodes] of sourceGroups) {
    const tNodes = targetGroups.get(key);
    if (!tNodes) continue;
    const pairs = Math.min(sNodes.length, tNodes.length);
    for (let i = 0; i < pairs; i += 1) {
      const s = sNodes[i];
      const t = tNodes[i];
      sourceToTarget.set(s.id, t.id);
      targetToSource.set(t.id, s.id);
      sourceStatus.set(s.id, 'verified');
      targetStatus.set(t.id, 'verified');
    }
  }

  // Edges are verified only when both endpoints are paired AND the counterpart
  // edge exists with the same effective pin group. Pin spelling itself may
  // differ when passive symmetry is on.
  const sourceEdgeStatus = new Map<string, EdgeStatus>();
  const targetEdgeStatus = new Map<string, EdgeStatus>();
  for (const edge of sourceGraph.edges) sourceEdgeStatus.set(edge.id, 'divergent');
  for (const edge of targetGraph.edges) targetEdgeStatus.set(edge.id, 'divergent');

  const targetBuckets = new Map<string, string[]>();
  for (const edge of targetGraph.edges) {
    const key = `${edge.compId}|${edge.netId}|${edge.pinGroup}`;
    const bucket = targetBuckets.get(key);
    if (bucket) bucket.push(edge.id);
    else targetBuckets.set(key, [edge.id]);
  }

  for (const edge of sourceGraph.edges) {
    const targetComp = sourceToTarget.get(edge.compId);
    const targetNet = sourceToTarget.get(edge.netId);
    if (!targetComp || !targetNet) continue;
    const bucket = targetBuckets.get(`${targetComp}|${targetNet}|${edge.pinGroup}`);
    const targetEdgeId = bucket?.shift();
    if (targetEdgeId) {
      sourceEdgeStatus.set(edge.id, 'verified');
      targetEdgeStatus.set(targetEdgeId, 'verified');
    }
  }

  const sourceDivergent = sourceGraph.nodes.filter((node) => sourceStatus.get(node.id) === 'divergent');
  const targetDivergent = targetGraph.nodes.filter((node) => targetStatus.get(node.id) === 'divergent');

  // Nearest-candidate lookup searches every node on the other side. A missing
  // capacitor may have no divergent capacitor opposite it, but a verified one
  // can still be the closest structural candidate. The UI labels this result as
  // "nearest", never as a verified counterpart.
  const sourceNearest = findNearest(sourceDivergent, sourceWL, targetGraph.nodes, targetWL, options);
  const targetNearest = findNearest(targetDivergent, targetWL, sourceGraph.nodes, sourceWL, options);

  return {
    sourceToTarget,
    targetToSource,
    sourceStatus,
    targetStatus,
    sourceEdgeStatus,
    targetEdgeStatus,
    sourceNearest,
    targetNearest,
  };
}

/* ------------------------------------------------------------------ */
/* Edge pairing for matched (iso / subgraph) mappings                  */
/* ------------------------------------------------------------------ */

interface EdgePairing {
  ok: boolean;
  sourceEdgeStatus: Map<string, EdgeStatus>;
  targetEdgeStatus: Map<string, EdgeStatus>;
}

/**
 * Pair Target edges to Source edges under a verified node mapping. `mapping`
 * maps Target node ids -> Source node ids.
 */
function pairEdgesForMapping(
  sourceGraph: MatchGraph,
  targetGraph: MatchGraph,
  mapping: Map<string, string>,
): EdgePairing {
  const sourceEdgeStatus = new Map<string, EdgeStatus>();
  const targetEdgeStatus = new Map<string, EdgeStatus>();
  for (const edge of sourceGraph.edges) sourceEdgeStatus.set(edge.id, 'context');
  for (const edge of targetGraph.edges) targetEdgeStatus.set(edge.id, 'divergent');

  const sourceBuckets = new Map<string, string[]>();
  for (const edge of sourceGraph.edges) {
    const key = `${edge.compId}|${edge.netId}|${edge.pinGroup}`;
    const bucket = sourceBuckets.get(key);
    if (bucket) bucket.push(edge.id);
    else sourceBuckets.set(key, [edge.id]);
  }

  let ok = true;
  for (const targetEdge of targetGraph.edges) {
    const sourceComp = mapping.get(targetEdge.compId);
    const sourceNet = mapping.get(targetEdge.netId);
    if (!sourceComp || !sourceNet) {
      ok = false;
      continue;
    }
    const bucket = sourceBuckets.get(`${sourceComp}|${sourceNet}|${targetEdge.pinGroup}`);
    const sourceEdgeId = bucket?.shift();
    if (!sourceEdgeId) {
      ok = false;
      continue;
    }
    sourceEdgeStatus.set(sourceEdgeId, 'verified');
    targetEdgeStatus.set(targetEdge.id, 'verified');
  }
  return { ok, sourceEdgeStatus, targetEdgeStatus };
}

/* ------------------------------------------------------------------ */
/* View assembly                                                       */
/* ------------------------------------------------------------------ */

function ellipsizeLabel(label: string, max = 10): string {
  return label.length > max ? `${label.slice(0, max - 1)}…` : label;
}

function buildSideView(
  side: Side,
  netlist: CanonicalNetlist,
  graph: MatchGraph,
  wl: WLMap,
  nodeStatus: Map<string, NodeStatus>,
  edgeStatus: Map<string, EdgeStatus>,
): SideView {
  const nodes: NodeView[] = graph.nodes.map((node) => {
    const status = nodeStatus.get(node.id) ?? 'divergent';
    const record = wl.get(node.id) ?? null;
    if (node.kind === 'component' && node.component) {
      const comp = node.component;
      const subParts = [comp.type];
      if (comp.value !== undefined) subParts.push(comp.value);
      const subLabel = subParts.join(' · ');
      return {
        id: node.id,
        side,
        kind: 'component',
        status,
        rawRef: comp.rawRef,
        type: comp.type,
        ...(comp.value !== undefined ? { value: comp.value } : {}),
        displayName: `${comp.rawRef} — ${subLabel}`,
        subLabel,
        cyLabel: `${comp.rawRef}\n${subLabel}`,
        lineRefs: comp.lineRefs,
        wl: record,
      };
    }
    const net = node.net;
    const rawLabel = net?.rawLabel;
    const display = rawLabel !== undefined ? rawLabel : `Net ${node.canonicalIndex + 1}`;
    return {
      id: node.id,
      side,
      kind: 'net',
      status,
      ...(rawLabel !== undefined ? { rawLabel } : {}),
      displayName: rawLabel !== undefined ? `Net “${rawLabel}”` : `Anonymous net Net ${node.canonicalIndex + 1}`,
      subLabel: 'net',
      cyLabel: ellipsizeLabel(display),
      lineRefs: net?.lineRefs ?? [],
      wl: record,
    };
  });

  const edges: EdgeView[] = graph.edges.map((edge) => ({
    id: edge.id,
    sourceId: edge.compId,
    targetId: edge.netId,
    pin: edge.pin,
    pinGroup: edge.pinGroup,
    status: edgeStatus.get(edge.id) ?? 'divergent',
  }));

  return {
    side,
    netlist,
    nodes,
    edges,
    nodeById: new Map(nodes.map((node) => [node.id, node])),
    componentCount: netlist.components.length,
    netCount: netlist.nets.length,
    nodeCount: nodes.length,
    edgeCount: edges.length,
    canonicalOrder: canonicalNodeOrder(graph),
  };
}

/* ------------------------------------------------------------------ */
/* Near-match single-pin fix search                                    */
/* ------------------------------------------------------------------ */

function wlClassMap(graph: MatchGraph, wl: WLMap): Map<string, string> {
  const classes = new Map<string, string>();
  for (const node of graph.nodes) {
    classes.set(node.id, `${node.kind}|${(wl.get(node.id) as WLRecord).r3}`);
  }
  return classes;
}

function netDegreeCounts(graph: MatchGraph): Map<number, number> {
  const counts = new Map<number, number>();
  for (const node of graph.nodes) {
    if (node.kind !== 'net') continue;
    const degree = graph.incident.get(node.id)?.length ?? 0;
    counts.set(degree, (counts.get(degree) ?? 0) + 1);
  }
  return counts;
}

function adjustDegreeCount(counts: Map<number, number>, degree: number, delta: number): void {
  const next = (counts.get(degree) ?? 0) + delta;
  if (next === 0) counts.delete(degree);
  else counts.set(degree, next);
}

function sameDegreeCounts(a: Map<number, number>, b: Map<number, number>): boolean {
  if (a.size !== b.size) return false;
  for (const [degree, count] of a) {
    if (b.get(degree) !== count) return false;
  }
  return true;
}

/**
 * Degree pairs (old net degree, new net degree) for which moving one pin leaves
 * the net-degree multiset equal to the other side. This is a cheap pre-filter
 * before running VF2 on candidate graphs.
 */
function moveDegreePairs(editCounts: Map<number, number>, otherCounts: Map<number, number>): Array<[number, number]> {
  const pairs: Array<[number, number]> = [];
  const degrees = [...editCounts.keys()].filter((degree) => degree > 0);
  for (const fromDegree of degrees) {
    for (const toDegree of degrees) {
      const simulated = new Map(editCounts);
      adjustDegreeCount(simulated, fromDegree, -1);
      adjustDegreeCount(simulated, fromDegree - 1, 1);
      adjustDegreeCount(simulated, toDegree, -1);
      adjustDegreeCount(simulated, toDegree + 1, 1);
      if (sameDegreeCounts(simulated, otherCounts)) pairs.push([fromDegree, toDegree]);
    }
  }
  return pairs;
}

function fixNetLabel(graph: MatchGraph, netId: string): string {
  const node = graph.nodeById.get(netId);
  if (!node) return netId;
  return node.net?.rawLabel ?? `Net ${node.canonicalIndex + 1}`;
}

function movePinToNet(
  netlist: CanonicalNetlist,
  edge: { compId: string; netId: string; pin: string; pinGroup: string },
  toNetId: string,
): CanonicalNetlist {
  const fromNet = netlist.nets.find((net) => net.id === edge.netId);
  const attachment = fromNet?.attachments.find(
    (item) => item.componentId === edge.compId && item.pin === edge.pin,
  );
  const moved = {
    componentId: edge.compId,
    pin: edge.pin,
    pinGroup: attachment?.pinGroup ?? edge.pinGroup,
  };
  return {
    ...netlist,
    nets: netlist.nets.map((net) => {
      if (net.id === edge.netId) {
        return {
          ...net,
          attachments: net.attachments.filter(
            (item) => !(item.componentId === edge.compId && item.pin === edge.pin),
          ),
        };
      }
      if (net.id === toNetId) {
        return { ...net, attachments: [...net.attachments, moved] };
      }
      return net;
    }),
  };
}

function findSingleFixOnSide(
  side: Side,
  editNetlist: CanonicalNetlist,
  editGraph: MatchGraph,
  otherGraph: MatchGraph,
  otherWL: WLMap,
  options: MatchOptions,
): SinglePinFix | null {
  if (editGraph.nodes.length !== otherGraph.nodes.length) return null;
  if (editGraph.edges.length !== otherGraph.edges.length) return null;

  const degreePairs = moveDegreePairs(netDegreeCounts(editGraph), netDegreeCounts(otherGraph));
  if (degreePairs.length === 0) return null;

  const netsByDegree = new Map<number, MatchGraphNode[]>();
  for (const node of editGraph.nodes) {
    if (node.kind !== 'net') continue;
    const degree = editGraph.incident.get(node.id)?.length ?? 0;
    const list = netsByDegree.get(degree);
    if (list) list.push(node);
    else netsByDegree.set(degree, [node]);
  }
  const edgesById = new Map(editGraph.edges.map((edge) => [edge.id, edge]));
  const otherClasses = wlClassMap(otherGraph, otherWL);

  for (const [fromDegree, toDegree] of degreePairs) {
    const fromNets = netsByDegree.get(fromDegree) ?? [];
    const toNets = netsByDegree.get(toDegree) ?? [];
    for (const fromNet of fromNets) {
      const incident = editGraph.incident.get(fromNet.id) ?? [];
      for (const toNet of toNets) {
        if (toNet.id === fromNet.id) continue;
        for (const incidentEdge of incident) {
          const edge = edgesById.get(incidentEdge.edgeId);
          if (!edge) continue;

          const candidateNetlist = movePinToNet(editNetlist, edge, toNet.id);
          const candidateGraph = buildMatchGraph(candidateNetlist, options);
          const candidateWL = computeWL(candidateGraph, options);
          const candidateClasses = wlClassMap(candidateGraph, candidateWL);
          const hostGraph = side === 'target' ? otherGraph : candidateGraph;
          const patternGraph = side === 'target' ? candidateGraph : otherGraph;
          const hostClasses = side === 'target' ? otherClasses : candidateClasses;
          const patternClasses = side === 'target' ? candidateClasses : otherClasses;

          const vf2 = vf2Match(hostGraph, patternGraph, 'iso', {
            pattern: patternClasses,
            host: hostClasses,
          }, options);
          if (!vf2.matched) continue;

          const pairing = side === 'target'
            ? pairEdgesForMapping(otherGraph, candidateGraph, vf2.mapping)
            : pairEdgesForMapping(candidateGraph, otherGraph, vf2.mapping);
          if (!pairing.ok) continue;

          const componentNode = editGraph.nodeById.get(edge.compId);
          return {
            side,
            componentId: edge.compId,
            componentRawRef: componentNode?.component?.rawRef ?? componentNode?.component?.id ?? edge.compId,
            pin: edge.pin,
            fromNetId: fromNet.id,
            toNetId: toNet.id,
            fromNetLabel: fixNetLabel(editGraph, fromNet.id),
            toNetLabel: fixNetLabel(editGraph, toNet.id),
          };
        }
      }
    }
  }
  return null;
}

function findSingleFix(
  sourceNetlist: CanonicalNetlist,
  targetNetlist: CanonicalNetlist,
  sourceGraph: MatchGraph,
  targetGraph: MatchGraph,
  sourceWL: WLMap,
  targetWL: WLMap,
  options: MatchOptions,
): SinglePinFix | null {
  return findSingleFixOnSide('target', targetNetlist, targetGraph, sourceGraph, sourceWL, options)
    ?? findSingleFixOnSide('source', sourceNetlist, sourceGraph, targetGraph, targetWL, options);
}

/* ------------------------------------------------------------------ */
/* Public comparison entry point                                       */
/* ------------------------------------------------------------------ */

export function compareNetlists(
  sourceNetlist: CanonicalNetlist,
  targetNetlist: CanonicalNetlist,
  options: MatchOptions,
): ComparisonResult {
  const normalized = normalizePair(sourceNetlist, targetNetlist);
  sourceNetlist = normalized.source;
  targetNetlist = normalized.target;
  const normalizationNote = normalized.mixed ? ' · SPICE/layout normalized' : '';
  const sourceGraph = buildMatchGraph(sourceNetlist, options);
  const targetGraph = buildMatchGraph(targetNetlist, options);
  const sourceWL = computeWL(sourceGraph, options);
  const targetWL = computeWL(targetGraph, options);
  const wl = { source: sourceWL, target: targetWL };

  const sourceNodes = sourceGraph.nodes.length;
  const targetNodes = targetGraph.nodes.length;

  const allStatus = (graph: MatchGraph, status: NodeStatus): Map<string, NodeStatus> =>
    new Map(graph.nodes.map((node) => [node.id, status]));
  const allEdgeStatus = (graph: MatchGraph, status: EdgeStatus): Map<string, EdgeStatus> =>
    new Map(graph.edges.map((edge) => [edge.id, status]));

  // Without data on both sides there is no comparison, only an empty state.
  if (sourceNodes === 0 || targetNodes === 0) {
    const source = buildSideView(
      'source', sourceNetlist, sourceGraph, sourceWL, allStatus(sourceGraph, 'context'), allEdgeStatus(sourceGraph, 'context'),
    );
    const target = buildSideView(
      'target', targetNetlist, targetGraph, targetWL, allStatus(targetGraph, 'context'), allEdgeStatus(targetGraph, 'context'),
    );
    return {
      status: 'empty',
      options,
      source,
      target,
      sourceToTarget: new Map(),
      targetToSource: new Map(),
      sourceNearest: new Map(),
      targetNearest: new Map(),
      divergentSource: 0,
      divergentTarget: 0,
      divergentTotal: 0,
      verifiedPairs: 0,
      contextSource: sourceNodes,
      contextTarget: targetNodes,
      vf2Mode: null,
      vf2Matched: false,
      vf2Steps: 0,
      engineNote: 'Awaiting both netlists',
      wl,
    };
  }

  const mode: Vf2Mode = options.subgraphMode ? 'subgraph' : 'iso';
  let vf2Result: Vf2Result;

  if (mode === 'iso') {
    // 3-round WL colours restrict exact-isomorphism candidates on both sides.
    const patternClasses = new Map<string, string>();
    const hostClasses = new Map<string, string>();
    for (const node of targetGraph.nodes) {
      patternClasses.set(node.id, `${node.kind}|${(targetWL.get(node.id) as WLRecord).r3}`);
    }
    for (const node of sourceGraph.nodes) {
      hostClasses.set(node.id, `${node.kind}|${(sourceWL.get(node.id) as WLRecord).r3}`);
    }
    vf2Result = vf2Match(sourceGraph, targetGraph, 'iso', { pattern: patternClasses, host: hostClasses }, options);
  } else {
    // Subgraph mode: host context changes WL colours, so use base label classes.
    const patternClasses = new Map(targetGraph.nodes.map((node) => [node.id, baseClassKey(node, options)]));
    const hostClasses = new Map(sourceGraph.nodes.map((node) => [node.id, baseClassKey(node, options)]));
    vf2Result = vf2Match(sourceGraph, targetGraph, 'subgraph', { pattern: patternClasses, host: hostClasses }, options);
  }

  if (vf2Result.matched) {
    const targetToSource = vf2Result.mapping;
    const sourceToTarget = new Map<string, string>();
    for (const [targetId, sourceId] of targetToSource) sourceToTarget.set(sourceId, targetId);

    const pairing = pairEdgesForMapping(sourceGraph, targetGraph, targetToSource);
    if (pairing.ok) {
      const sourceNodeStatus = new Map<string, NodeStatus>();
      for (const node of sourceGraph.nodes) {
        sourceNodeStatus.set(node.id, sourceToTarget.has(node.id) ? 'verified' : 'context');
      }
      const targetNodeStatus = new Map<string, NodeStatus>();
      for (const node of targetGraph.nodes) targetNodeStatus.set(node.id, 'verified');

      const source = buildSideView('source', sourceNetlist, sourceGraph, sourceWL, sourceNodeStatus, pairing.sourceEdgeStatus);
      const target = buildSideView('target', targetNetlist, targetGraph, targetWL, targetNodeStatus, pairing.targetEdgeStatus);

      const isExact = mode === 'iso' || targetToSource.size === sourceGraph.nodes.length;
      const engineLabel = mode === 'iso' ? 'VF2 exact isomorphism' : (isExact ? 'VF2 subgraph embedding (exact)' : 'VF2 subgraph embedding');
      return {
        status: mode === 'iso' ? 'match' : 'subgraph',
        options,
        source,
        target,
        sourceToTarget,
        targetToSource,
        sourceNearest: new Map(),
        targetNearest: new Map(),
        divergentSource: 0,
        divergentTarget: 0,
        divergentTotal: 0,
        verifiedPairs: targetToSource.size,
        contextSource: sourceGraph.nodes.length - targetToSource.size,
        contextTarget: 0,
        vf2Mode: mode,
        vf2Matched: true,
        vf2Steps: vf2Result.steps,
        engineNote: `${engineLabel} · ${vf2Result.steps} search step${vf2Result.steps === 1 ? '' : 's'}${normalizationNote}`,
        wl,
      };
    }
    // Defensive fallback: a valid node mapping must pair every target edge.
    vf2Result = { ...vf2Result, matched: false, reason: 'Edge pairing failed after node mapping.' };
  }

  // Exact/subgraph match failed: run 1-WL multiset subtraction for the diff.
  const diff = computeWLDiff(sourceGraph, targetGraph, sourceWL, targetWL, options);
  const singleFix = mode === 'iso'
    ? findSingleFix(sourceNetlist, targetNetlist, sourceGraph, targetGraph, sourceWL, targetWL, options)
    : null;
  const source = buildSideView('source', sourceNetlist, sourceGraph, sourceWL, diff.sourceStatus, diff.sourceEdgeStatus);
  const target = buildSideView('target', targetNetlist, targetGraph, targetWL, diff.targetStatus, diff.targetEdgeStatus);

  let divergentSource = 0;
  let divergentTarget = 0;
  for (const status of diff.sourceStatus.values()) if (status === 'divergent') divergentSource += 1;
  for (const status of diff.targetStatus.values()) if (status === 'divergent') divergentTarget += 1;

  return {
    status: 'mismatch',
    options,
    source,
    target,
    sourceToTarget: diff.sourceToTarget,
    targetToSource: diff.targetToSource,
    sourceNearest: diff.sourceNearest,
    targetNearest: diff.targetNearest,
    divergentSource,
    divergentTarget,
    divergentTotal: divergentSource + divergentTarget,
    verifiedPairs: diff.sourceToTarget.size,
    contextSource: 0,
    contextTarget: 0,
    vf2Mode: mode,
    vf2Matched: false,
    vf2Steps: vf2Result.steps,
    ...(vf2Result.reason ? { vf2Reason: vf2Result.reason } : {}),
    ...(singleFix ? { singleFix } : {}),
    engineNote: (vf2Result.steps === 0
      ? `VF2 ${mode} precheck rejected → 1-WL ×3 diff`
      : `VF2 ${mode} probe · ${vf2Result.steps} step${vf2Result.steps === 1 ? '' : 's'} → 1-WL ×3 diff`) + normalizationNote,
    wl,
  };
}
