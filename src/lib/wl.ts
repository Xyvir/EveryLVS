import { hashString } from './hash';
import type { MatchGraph } from './graph';
import type { MatchOptions } from './types';

export interface WLRecord {
  r0: string;
  r1: string;
  r2: string;
  r3: string;
  rounds: readonly [string, string, string, string];
  /** Sorted multiset of 3-round hashes of adjacent nodes. */
  neighborFinal: string[];
}

export type WLMap = Map<string, WLRecord>;

export const WL_ROUNDS = 3;

/**
 * 1-dimensional Weisfeiler-Lehman colour refinement, exactly three update
 * rounds after the initial (round 0) node colouring.
 *
 * Round 0:
 *   component -> hash(type, value[, rawRef when designators are strict])
 *   net       -> hash(degree, sorted(componentType:pinGroup)[, rawLabel when names are strict])
 *
 * Round r (1..3):
 *   hash(previous colour, sorted multiset of neighbour previous colours)
 */
export function computeWL(graph: MatchGraph, options: MatchOptions): WLMap {
  const round0 = new Map<string, string>();

  for (const node of graph.nodes) {
    const incident = graph.incident.get(node.id) ?? [];
    if (node.kind === 'component') {
      const refPart = options.ignoreRefDesignators ? '' : `|ref=${node.refKey}`;
      round0.set(node.id, hashString(`C|${node.typeKey}|${node.valueKey}${refPart}`));
    } else {
      const signatures = incident
        .map((edge) => {
          const neighbor = graph.nodeById.get(edge.neighborId);
          if (!neighbor) return '';
          const refPart = options.ignoreRefDesignators ? '' : `#${neighbor.refKey}`;
          return `${neighbor.typeKey}${refPart}:${edge.pinGroup}`;
        })
        .sort();
      const labelPart = options.ignoreNetNames ? '' : node.rawLabelKey;
      round0.set(node.id, hashString(`N|${labelPart}|${incident.length}|${signatures.join(',')}`));
    }
  }

  const rounds: Array<Map<string, string>> = [round0];
  for (let r = 1; r <= WL_ROUNDS; r += 1) {
    const previous = rounds[r - 1];
    const next = new Map<string, string>();
    for (const node of graph.nodes) {
      const neighborHashes = (graph.incident.get(node.id) ?? [])
        .map((edge) => previous.get(edge.neighborId) as string)
        .sort();
      const input = `R${r}|${previous.get(node.id)}|${neighborHashes.join(',')}`;
      next.set(node.id, hashString(input));
    }
    rounds.push(next);
  }

  const result: WLMap = new Map();
  for (const node of graph.nodes) {
    const r0 = rounds[0].get(node.id) as string;
    const r1 = rounds[1].get(node.id) as string;
    const r2 = rounds[2].get(node.id) as string;
    const r3 = rounds[3].get(node.id) as string;
    const neighborFinal = (graph.incident.get(node.id) ?? [])
      .map((edge) => rounds[WL_ROUNDS].get(edge.neighborId) as string)
      .sort();
    result.set(node.id, { r0, r1, r2, r3, rounds: [r0, r1, r2, r3], neighborFinal });
  }
  return result;
}
