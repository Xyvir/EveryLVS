import { nodeBaseCompatible, type MatchGraph } from './graph';
import type { MatchOptions } from './types';

export type Vf2Mode = 'iso' | 'subgraph';

export interface Vf2ClassMap {
  pattern: Map<string, string>;
  host: Map<string, string>;
}

export interface Vf2Result {
  matched: boolean;
  /** Pattern node id -> host node id. Empty when unmatched. */
  mapping: Map<string, string>;
  steps: number;
  reason?: string;
}

interface NeighborRef {
  index: number;
  labels: readonly string[];
}

interface PreparedGraph {
  graph: MatchGraph;
  neighbors: NeighborRef[][];
  edgeLabels: Array<Map<number, readonly string[]>>;
  neighborClasses: string[][];
  degree: number[];
}

function sortedLabelsEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

/** Sub-multiset check for sorted label arrays: every count in `small` <= count in `large`. */
function sortedLabelsSubset(small: readonly string[], large: readonly string[]): boolean {
  if (small.length > large.length) return false;
  let i = 0;
  let j = 0;
  while (i < small.length && j < large.length) {
    const cmp = small[i].localeCompare(large[j]);
    if (cmp === 0) {
      i += 1;
      j += 1;
    } else if (cmp < 0) {
      return false;
    } else {
      j += 1;
    }
  }
  return i === small.length;
}

function prepare(graph: MatchGraph, classMap: Map<string, string>): PreparedGraph {
  const neighbors: NeighborRef[][] = [];
  const edgeLabels: Array<Map<number, readonly string[]>> = [];
  const neighborClasses: string[][] = [];
  const degree: number[] = [];

  for (const node of graph.nodes) {
    const adj = graph.adj.get(node.id) ?? new Map<string, string[]>();
    const nbrs: NeighborRef[] = [];
    const labelsByIndex = new Map<number, readonly string[]>();
    const classes: string[] = [];
    for (const [neighborId, labels] of adj) {
      const neighborIndex = graph.indexById.get(neighborId);
      if (neighborIndex === undefined) continue;
      nbrs.push({ index: neighborIndex, labels });
      labelsByIndex.set(neighborIndex, labels);
      classes.push(classMap.get(neighborId) ?? '');
    }
    neighbors.push(nbrs);
    edgeLabels.push(labelsByIndex);
    neighborClasses.push(classes);
    degree.push(graph.incident.get(node.id)?.length ?? 0);
  }
  return { graph, neighbors, edgeLabels, neighborClasses, degree };
}

function countValues(values: Iterable<string>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return counts;
}

function failed(steps: number, reason: string): Vf2Result {
  return { matched: false, mapping: new Map(), steps, reason };
}

/**
 * VF2 feasibility + backtracking search over the bipartite component/net graph.
 *
 * mode = 'iso'      : bijective, induced, edge-label-preserving isomorphism.
 * mode = 'subgraph' : non-induced monomorphism of `pattern` into `host`
 *                     (every pattern node/edge maps; extra host nodes/edges are allowed).
 *
 * The pattern is always the Target and the host is always the Source.
 * `classMap` restricts candidates to matching colour classes. For exact
 * isomorphism these are 3-round WL colours; for subgraph mode they are base
 * label classes, because host context changes WL colours.
 */
export function vf2Match(
  host: MatchGraph,
  pattern: MatchGraph,
  mode: Vf2Mode,
  classMap: Vf2ClassMap,
  options: MatchOptions,
): Vf2Result {
  let steps = 0;
  const patternN = pattern.nodes.length;
  const hostN = host.nodes.length;

  if (patternN === 0) return { matched: true, mapping: new Map(), steps };
  if (patternN > hostN) return failed(steps, 'Target has more nodes than Source.');
  if (mode === 'iso') {
    if (patternN !== hostN) return failed(steps, 'Graph node counts differ.');
    if (pattern.edges.length !== host.edges.length) return failed(steps, 'Graph edge counts differ.');
  } else if (pattern.edges.length > host.edges.length) {
    return failed(steps, 'Target has more edges than Source.');
  }

  // Class histogram pre-check. For iso the histograms must be identical; for
  // subgraph the host must have at least as many nodes of every pattern class.
  const patternClassCounts = countValues(classMap.pattern.values());
  const hostClassCounts = countValues(classMap.host.values());
  if (mode === 'iso') {
    if (patternClassCounts.size !== hostClassCounts.size) {
      return failed(steps, 'WL colour histograms differ.');
    }
    for (const [cls, count] of patternClassCounts) {
      if (hostClassCounts.get(cls) !== count) return failed(steps, 'WL colour histograms differ.');
    }
  } else {
    for (const [cls, count] of patternClassCounts) {
      if ((hostClassCounts.get(cls) ?? 0) < count) {
        return failed(steps, 'Source lacks enough nodes of a required class.');
      }
    }
  }

  const preparedPattern = prepare(pattern, classMap.pattern);
  const preparedHost = prepare(host, classMap.host);

  // Precompute neighbour-class counts per node. These are compared during
  // candidate generation, giving VF2 its strong look-ahead pruning.
  const patternNeighborCounts = preparedPattern.neighbors.map((_, p) => {
    const counts = new Map<string, number>();
    preparedPattern.neighbors[p].forEach((_, k) => {
      const cls = preparedPattern.neighborClasses[p][k];
      counts.set(cls, (counts.get(cls) ?? 0) + 1);
    });
    return counts;
  });
  const hostNeighborCounts = preparedHost.neighbors.map((_, h) => {
    const counts = new Map<string, number>();
    preparedHost.neighbors[h].forEach((_, k) => {
      const cls = preparedHost.neighborClasses[h][k];
      counts.set(cls, (counts.get(cls) ?? 0) + 1);
    });
    return counts;
  });

  const hostByClass = new Map<string, number[]>();
  host.nodes.forEach((node, index) => {
    const cls = classMap.host.get(node.id) ?? '';
    const list = hostByClass.get(cls);
    if (list) list.push(index);
    else hostByClass.set(cls, [index]);
  });

  const neighborCountsCompatible = (p: number, h: number): boolean => {
    const pc = patternNeighborCounts[p];
    const hc = hostNeighborCounts[h];
    if (mode === 'iso') {
      if (pc.size !== hc.size) return false;
      for (const [cls, count] of pc) if (hc.get(cls) !== count) return false;
      return true;
    }
    for (const [cls, count] of pc) if ((hc.get(cls) ?? 0) < count) return false;
    return true;
  };

  // Candidate sets: same class, compatible base label, degree and neighbourhood profile.
  const candidates: number[][] = [];
  for (let p = 0; p < patternN; p += 1) {
    const pNode = pattern.nodes[p];
    const cls = classMap.pattern.get(pNode.id) ?? '';
    const pool = hostByClass.get(cls) ?? [];
    const list: number[] = [];
    for (const h of pool) {
      const hNode = host.nodes[h];
      if (!nodeBaseCompatible(pNode, hNode, options)) continue;
      if (mode === 'iso' && preparedPattern.degree[p] !== preparedHost.degree[h]) continue;
      if (mode === 'subgraph' && preparedPattern.degree[p] > preparedHost.degree[h]) continue;
      if (!neighborCountsCompatible(p, h)) continue;
      list.push(h);
    }
    if (list.length === 0) return failed(steps, 'No candidate remains for a Target node.');
    candidates.push(list);
  }

  const mapping = new Int32Array(patternN).fill(-1); // pattern -> host
  const reverse = new Int32Array(hostN).fill(-1); // host -> pattern

  /** Incremental VF2 feasibility of mapping pattern node p to host node h. */
  const feasible = (p: number, h: number): boolean => {
    const pCounts = preparedPattern.neighbors[p];
    const pEdgeLabels = preparedPattern.edgeLabels[p];
    const hEdgeLabels = preparedHost.edgeLabels[h];

    // 1. Every already-mapped pattern neighbour must have a matching host edge.
    for (const pNeighbor of pCounts) {
      const mappedHost = mapping[pNeighbor.index];
      if (mappedHost === -1) continue;
      const hostLabels = hEdgeLabels.get(mappedHost);
      if (!hostLabels) return false;
      if (mode === 'iso') {
        if (!sortedLabelsEqual(pNeighbor.labels, hostLabels)) return false;
      } else if (!sortedLabelsSubset(pNeighbor.labels, hostLabels)) {
        return false;
      }
    }

    if (mode === 'iso') {
      // 2. In an induced isomorphism, a mapped pattern non-neighbour must not
      //    become a neighbour in the host.
      const pEdgeSet = pEdgeLabels;
      for (const hNeighbor of preparedHost.neighbors[h]) {
        const mappedPattern = reverse[hNeighbor.index];
        if (mappedPattern !== -1 && !pEdgeSet.has(mappedPattern)) return false;
      }
    }

    // 3. Look-ahead: count still-unmapped neighbours in each class. For iso
    //    the counts must match exactly; for subgraph the host must have enough.
    const pUnmapped = new Map<string, number>();
    for (let k = 0; k < pCounts.length; k += 1) {
      if (mapping[pCounts[k].index] === -1) {
        const cls = preparedPattern.neighborClasses[p][k];
        pUnmapped.set(cls, (pUnmapped.get(cls) ?? 0) + 1);
      }
    }
    const hUnmapped = new Map<string, number>();
    const hNeighbors = preparedHost.neighbors[h];
    for (let k = 0; k < hNeighbors.length; k += 1) {
      if (reverse[hNeighbors[k].index] === -1) {
        const cls = preparedHost.neighborClasses[h][k];
        hUnmapped.set(cls, (hUnmapped.get(cls) ?? 0) + 1);
      }
    }
    if (mode === 'iso') {
      if (pUnmapped.size !== hUnmapped.size) return false;
      for (const [cls, count] of pUnmapped) if (hUnmapped.get(cls) !== count) return false;
    } else {
      for (const [cls, count] of pUnmapped) if ((hUnmapped.get(cls) ?? 0) < count) return false;
    }
    return true;
  };

  const search = (mappedCount: number): boolean => {
    if (mappedCount === patternN) return true;

    // Choose the next pattern node: frontier nodes first, then the node with
    // the fewest currently feasible candidates (MRV), then highest degree.
    let bestP = -1;
    let bestOptions: number[] | null = null;
    let bestFrontier = false;
    let bestDegree = -1;

    for (let p = 0; p < patternN; p += 1) {
      if (mapping[p] !== -1) continue;
      const optionsForP: number[] = [];
      for (const h of candidates[p]) {
        if (reverse[h] !== -1) continue;
        if (feasible(p, h)) optionsForP.push(h);
      }
      if (optionsForP.length === 0) return false;

      let frontier = false;
      for (const nbr of preparedPattern.neighbors[p]) {
        if (mapping[nbr.index] !== -1) {
          frontier = true;
          break;
        }
      }
      const degree = preparedPattern.neighbors[p].length;
      const better =
        bestOptions === null ||
        (frontier && !bestFrontier) ||
        (frontier === bestFrontier &&
          (optionsForP.length < bestOptions.length ||
            (optionsForP.length === bestOptions.length && degree > bestDegree)));
      if (better) {
        bestP = p;
        bestOptions = optionsForP;
        bestFrontier = frontier;
        bestDegree = degree;
      }
    }

    if (bestP === -1 || bestOptions === null) return false;

    for (const h of bestOptions) {
      steps += 1;
      mapping[bestP] = h;
      reverse[h] = bestP;
      if (search(mappedCount + 1)) return true;
      mapping[bestP] = -1;
      reverse[h] = -1;
    }
    return false;
  };

  const found = search(0);
  if (!found) return failed(steps, 'No label-preserving VF2 embedding exists.');

  const result = new Map<string, string>();
  for (let p = 0; p < patternN; p += 1) {
    const h = mapping[p];
    if (h !== -1) result.set(pattern.nodes[p].id, host.nodes[h].id);
  }
  return { matched: true, mapping: result, steps };
}
