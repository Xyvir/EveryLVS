import type { MatchGraph } from './graph';
import { hashString } from './hash';

interface NodeKey {
  base: string;
  local: string;
  hash: string;
}

/**
 * Three rounds of structural colour refinement. Values, reference designators
 * and net labels are deliberately excluded: the layout follows connectivity,
 * not the names or component values in the source text.
 */
function structuralColors(graph: MatchGraph): Map<string, string> {
  let colors = new Map<string, string>();

  for (const node of graph.nodes) {
    const incident = graph.incident.get(node.id) ?? [];
    const pinGroups = incident
      .map((edge) => edge.pinGroup)
      .sort()
      .join(',');
    if (node.kind === 'component') {
      colors.set(node.id, hashString(`C|${node.typeKey}|${incident.length}|${pinGroups}`));
    } else {
      const neighborTypes = incident
        .map((edge) => {
          const neighbor = graph.nodeById.get(edge.neighborId);
          return `${neighbor?.typeKey ?? ''}:${edge.pinGroup}`;
        })
        .sort()
        .join(',');
      colors.set(node.id, hashString(`N|${incident.length}|${neighborTypes}`));
    }
  }

  for (let round = 0; round < 3; round += 1) {
    const next = new Map<string, string>();
    for (const node of graph.nodes) {
      const neighborColors = (graph.incident.get(node.id) ?? [])
        .map((edge) => colors.get(edge.neighborId) ?? '')
        .sort()
        .join(',');
      next.set(node.id, hashString(`${colors.get(node.id)}|${neighborColors}`));
    }
    colors = next;
  }

  return colors;
}

function buildKeys(graph: MatchGraph): Map<string, NodeKey> {
  const structural = structuralColors(graph);
  const keys = new Map<string, NodeKey>();

  for (const node of graph.nodes) {
    const incident = graph.incident.get(node.id) ?? [];
    const pinGroups = incident
      .map((edge) => edge.pinGroup)
      .sort()
      .join(',');
    const neighborBase = incident
      .map((edge) => {
        const neighbor = graph.nodeById.get(edge.neighborId);
        if (!neighbor) return '';
        return `${neighbor.kind}:${neighbor.typeKey}:${edge.pinGroup}`;
      })
      .sort()
      .join(',');
    const base = [
      node.kind,
      node.typeKey,
      String(incident.length),
      pinGroups,
      structural.get(node.id) ?? '',
    ].join('|');
    const local = `${base}|${neighborBase}`;
    keys.set(node.id, { base, local, hash: hashString(local) });
  }

  return keys;
}

function compareKeys(a: NodeKey, b: NodeKey): number {
  if (a.base !== b.base) return a.base < b.base ? -1 : 1;
  if (a.local !== b.local) return a.local < b.local ? -1 : 1;
  if (a.hash !== b.hash) return a.hash < b.hash ? -1 : 1;
  return 0;
}

/**
 * Best-first traversal from a root. The frontier is always expanded at the
 * structurally smallest node, so the resulting order is independent of the
 * order in which nodes and edges were read from the source text.
 */
function traversalOrder(graph: MatchGraph, keys: Map<string, NodeKey>, rootId: string): string[] {
  const visited = new Set<string>();
  const order: string[] = [];
  const frontier: string[] = [];
  let current: string | undefined = rootId;

  while (order.length < graph.nodes.length) {
    if (current !== undefined && !visited.has(current)) {
      visited.add(current);
      order.push(current);
      for (const neighborId of graph.adj.get(current)?.keys() ?? []) {
        if (!visited.has(neighborId) && !frontier.includes(neighborId)) frontier.push(neighborId);
      }
    }

    if (frontier.length > 0) {
      let best = 0;
      for (let i = 1; i < frontier.length; i += 1) {
        if (compareKeys(keys.get(frontier[i]) as NodeKey, keys.get(frontier[best]) as NodeKey) < 0) best = i;
      }
      current = frontier.splice(best, 1)[0];
      continue;
    }

    let next: string | undefined;
    for (const node of graph.nodes) {
      if (visited.has(node.id)) continue;
      if (next === undefined || compareKeys(keys.get(node.id) as NodeKey, keys.get(next) as NodeKey) < 0) {
        next = node.id;
      }
    }
    current = next;
  }

  return order;
}

function orderSignature(order: string[], keys: Map<string, NodeKey>): string {
  return order.map((id) => (keys.get(id) as NodeKey).local).join(';');
}

/**
 * Canonical node order for layout. Every possible root is tried and the
 * lexicographically smallest traversal signature wins. Isomorphic graphs have
 * the same set of signatures, so they receive the same order up to genuinely
 * symmetric nodes. Symmetric ties are interchangeable by definition.
 */
export function canonicalNodeOrder(graph: MatchGraph): string[] {
  if (graph.nodes.length === 0) return [];
  const keys = buildKeys(graph);
  let bestOrder: string[] | null = null;
  let bestSignature = '';

  for (const node of graph.nodes) {
    const order = traversalOrder(graph, keys, node.id);
    const signature = orderSignature(order, keys);
    if (bestOrder === null || signature < bestSignature) {
      bestOrder = order;
      bestSignature = signature;
    }
  }

  return bestOrder ?? graph.nodes.map((node) => node.id);
}
