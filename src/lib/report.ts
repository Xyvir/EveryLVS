import type { ComparisonResult, NodeView } from './compare';
import { CANONICAL_SCHEMA, type CanonicalNetlist, type MatchOptions, type ParseResult } from './types';

export interface CanonicalExport {
  schema: 'everylvs.canonical-export/1';
  generator: 'EveryLVS';
  canonicalSchema: typeof CANONICAL_SCHEMA;
  source: CanonicalNetlist;
  target: CanonicalNetlist;
}

export function buildCanonicalExport(comparison: ComparisonResult): CanonicalExport {
  return {
    schema: 'everylvs.canonical-export/1',
    generator: 'EveryLVS',
    canonicalSchema: CANONICAL_SCHEMA,
    source: comparison.source.netlist,
    target: comparison.target.netlist,
  };
}

export function statusHeadline(comparison: ComparisonResult): string {
  switch (comparison.status) {
    case 'match':
      return 'ISOMORPHIC MATCH';
    case 'subgraph':
      return 'SUBGRAPH MATCH';
    case 'mismatch': {
      if (comparison.singleFix) return 'TOPOLOGY MISMATCH — 1 PIN DIFFERENCE';
      if (comparison.divergentTotal > 0) {
        const suffix = comparison.divergentTotal === 1 ? 'NODE' : 'NODES';
        return `TOPOLOGY MISMATCH — ${comparison.divergentTotal} UNMATCHED ${suffix}`;
      }
      if (comparison.edgeDiffs.length > 0) {
        const suffix = comparison.edgeDiffs.length === 1 ? 'CONNECTION DIFFERENCE' : 'CONNECTION DIFFERENCES';
        return `TOPOLOGY MISMATCH — ${comparison.edgeDiffs.length} ${suffix}`;
      }
      return 'TOPOLOGY MISMATCH';
    }
    default:
      return 'AWAITING NETLISTS';
  }
}

function optionValue(value: boolean): string {
  return value ? 'ON' : 'OFF';
}

function mdCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

function nodeLabel(node: NodeView | undefined): string {
  if (!node) return '—';
  return node.displayName;
}

function nodeRef(node: NodeView | undefined): string {
  if (!node) return '—';
  if (node.kind === 'component') return `${node.id} ${node.rawRef ?? ''}`.trim();
  return `${node.id} ${node.rawLabel !== undefined ? `“${node.rawLabel}”` : `Net ${node.id.replace(/^N/, '')}`}`;
}

function singleFixSentence(comparison: ComparisonResult): string {
  const fix = comparison.singleFix;
  if (!fix) return '';
  const sideName = fix.side === 'source' ? 'Source' : 'Target';
  const pin = fix.pin ? ` pin ${fix.pin}` : '';
  return `Move ${sideName} ${fix.componentRawRef}${pin} from ${fix.fromNetLabel} to ${fix.toNetLabel}.`;
}

function summaryParagraph(comparison: ComparisonResult): string {
  switch (comparison.status) {
    case 'match':
      return `Exact VF2 isomorphism confirmed under the active match rules: all ${comparison.source.nodeCount} Source nodes and ${comparison.target.nodeCount} Target nodes map 1:1 with matching pin equivalence classes.`;
    case 'subgraph':
      return `Sub-assembly mode: every Target node and edge embeds in the Source. ${comparison.verifiedPairs} Target nodes were paired; ${comparison.contextSource} Source node${comparison.contextSource === 1 ? '' : 's'} remain as unused context.`;
    case 'mismatch': {
      const parts = [
        `Exact VF2 matching failed. Best-effort alignment pairs ${comparison.alignedPairs} nodes: ${comparison.verifiedPairs} exact WL-verified pair${comparison.verifiedPairs === 1 ? '' : 's'} and ${comparison.nearPairs} near-match pair${comparison.nearPairs === 1 ? '' : 's'}.`,
      ];
      if (comparison.diffPairs > 0) {
        parts.push(`${comparison.diffPairs} pair${comparison.diffPairs === 1 ? '' : 's'} touch differing connections.`);
      }
      if (comparison.divergentTotal > 0) {
        parts.push(`${comparison.divergentSource} Source and ${comparison.divergentTarget} Target nodes remain unmatched.`);
      }
      if (comparison.singleFix) {
        parts.push(`Near match: ${singleFixSentence(comparison)} This makes the graphs isomorphic.`);
      }
      return parts.join(' ');
    }
    default:
      return 'Both sides need at least one parsed component-net connection before a comparison can run.';
  }
}

function appendDiagnostics(lines: string[], title: string, parse: ParseResult | undefined): void {
  lines.push(`### ${title}`);
  lines.push('');
  if (!parse) {
    lines.push('_Parse details were not supplied._');
    lines.push('');
    return;
  }
  lines.push(`${parse.stats.parsedLines} data lines parsed · ${parse.stats.totalLines} total lines · ${parse.stats.warnings} warning${parse.stats.warnings === 1 ? '' : 's'} · ${parse.stats.errors} error${parse.stats.errors === 1 ? '' : 's'}.`);
  lines.push('');
  if (parse.diagnostics.length === 0) {
    lines.push('No diagnostics. Every recognized line parsed cleanly.');
  } else {
    for (const diag of parse.diagnostics) {
      const lineRef = diag.line !== undefined ? `L${diag.line}` : '—';
      lines.push(`- **${lineRef}** (${diag.severity}): ${diag.message}`);
    }
  }
  lines.push('');
}

export function buildDiffReport(
  comparison: ComparisonResult,
  parses?: { source: ParseResult; target: ParseResult },
): string {
  const lines: string[] = [];
  const opts: MatchOptions = comparison.options;

  lines.push('# EveryLVS Diff Report');
  lines.push('');
  lines.push(`## ${statusHeadline(comparison)}`);
  lines.push('');
  lines.push(summaryParagraph(comparison));
  lines.push('');

  lines.push('## Match options');
  lines.push('');
  lines.push('| Option | Setting |');
  lines.push('| --- | --- |');
  lines.push(`| Ignore Net Names | ${optionValue(opts.ignoreNetNames)} |`);
  lines.push(`| Ignore Ref Designators | ${optionValue(opts.ignoreRefDesignators)} |`);
  lines.push(`| Passive Pin-Swap Symmetry | ${optionValue(opts.passiveSymmetry)} |`);
  lines.push(`| Subgraph Mode | ${optionValue(opts.subgraphMode)} |`);
  lines.push(`| WL refinement | 3 rounds after round-0 colouring |`);
  lines.push('');

  lines.push('## Topology summary');
  lines.push('');
  lines.push('| Metric | Source / Schematic | Target / Layout |');
  lines.push('| --- | ---: | ---: |');
  lines.push(`| Components | ${comparison.source.componentCount} | ${comparison.target.componentCount} |`);
  lines.push(`| Nets | ${comparison.source.netCount} | ${comparison.target.netCount} |`);
  lines.push(`| Graph nodes | ${comparison.source.nodeCount} | ${comparison.target.nodeCount} |`);
  lines.push(`| Graph edges | ${comparison.source.edgeCount} | ${comparison.target.edgeCount} |`);
  lines.push(`| Aligned node pairs | ${comparison.alignedPairs} | ${comparison.alignedPairs} |`);
  lines.push(`| Exact verified pairs | ${comparison.verifiedPairs} | ${comparison.verifiedPairs} |`);
  lines.push(`| Near-match pairs | ${comparison.nearPairs} | ${comparison.nearPairs} |`);
  lines.push(`| Pairs touching differences | ${comparison.diffPairs} | ${comparison.diffPairs} |`);
  lines.push(`| Unmatched nodes | ${comparison.divergentSource} | ${comparison.divergentTarget} |`);
  lines.push(`| Context nodes | ${comparison.contextSource} | ${comparison.contextTarget} |`);
  lines.push('');
  lines.push(`- **Engine:** ${comparison.engineNote}`);
  lines.push(`- **Aligned node pairs:** ${comparison.alignedPairs}`);
  lines.push(`- **Exact verified counterpart pairs:** ${comparison.verifiedPairs}`);
  if (comparison.nearPairs > 0) lines.push(`- **Near-match pairs:** ${comparison.nearPairs}`);
  if (comparison.diffPairs > 0) lines.push(`- **Pairs touching differing connections:** ${comparison.diffPairs}`);
  lines.push(`- **Unmatched nodes total (both sides):** ${comparison.divergentTotal}`);
  if (comparison.singleFix) {
    lines.push(`- **Suggested single-pin fix:** ${singleFixSentence(comparison)} This would make the graphs isomorphic.`);
  }
  if (comparison.vf2Reason) lines.push(`- **VF2 note:** ${comparison.vf2Reason}`);
  lines.push('');

  // Mapping table.
  const pairs = [...comparison.sourceToTarget.entries()];
  const isMismatch = comparison.status === 'mismatch';
  lines.push(isMismatch ? '## Aligned node pairs' : '## Verified node mapping');
  lines.push('');
  if (pairs.length === 0) {
    lines.push('_No aligned pairs._');
  } else if (isMismatch) {
    lines.push('| Source node | Source label | Target node | Target label | Status | WL hash (round 3) |');
    lines.push('| --- | --- | --- | --- | --- | --- |');
    for (const [sourceId, targetId] of pairs) {
      const sourceNode = comparison.source.nodeById.get(sourceId);
      const targetNode = comparison.target.nodeById.get(targetId);
      lines.push(
        `| ${mdCell(sourceNode?.id ?? sourceId)} | ${mdCell(nodeLabel(sourceNode))} | ${mdCell(targetNode?.id ?? targetId)} | ${mdCell(nodeLabel(targetNode))} | ${sourceNode?.status ?? '—'} | \`${sourceNode?.wl?.r3 ?? '—'}\` |`,
      );
    }
  } else {
    lines.push('| Source node | Source label | Target node | Target label | WL hash (round 3) |');
    lines.push('| --- | --- | --- | --- | --- |');
    for (const [sourceId, targetId] of pairs) {
      const sourceNode = comparison.source.nodeById.get(sourceId);
      const targetNode = comparison.target.nodeById.get(targetId);
      lines.push(
        `| ${mdCell(sourceNode?.id ?? sourceId)} | ${mdCell(nodeLabel(sourceNode))} | ${mdCell(targetNode?.id ?? targetId)} | ${mdCell(nodeLabel(targetNode))} | \`${sourceNode?.wl?.r3 ?? '—'}\` |`,
      );
    }
  }
  lines.push('');

  if (isMismatch) {
    lines.push('## Unmatched nodes');
    lines.push('');
    lines.push('Best-effort alignment pairs corresponding nodes unless their labels conflict or their structure is too different. Nodes still left without a counterpart are UNMATCHED; the nearest candidate is shown only as a hover/diff aid.');
    lines.push('');

    const sourceDivergent = comparison.source.nodes.filter((node) => node.status === 'divergent');
    const targetDivergent = comparison.target.nodes.filter((node) => node.status === 'divergent');

    lines.push(`### Source / Schematic — ${sourceDivergent.length} unmatched`);
    lines.push('');
    if (sourceDivergent.length === 0) {
      lines.push('_None._');
    } else {
      lines.push('| Node | Kind | Label | WL r0 | WL r3 | Nearest Target candidate |');
      lines.push('| --- | --- | --- | --- | --- | --- |');
      for (const node of sourceDivergent) {
        const nearestId = comparison.sourceNearest.get(node.id);
        const nearest = nearestId ? comparison.target.nodeById.get(nearestId) : undefined;
        const nearestText = nearest ? `${nodeRef(nearest)} — ${nearest.displayName}` : '—';
        lines.push(
          `| ${mdCell(node.id)} | ${node.kind} | ${mdCell(node.displayName)} | \`${node.wl?.r0 ?? '—'}\` | \`${node.wl?.r3 ?? '—'}\` | ${mdCell(nearestText)} |`,
        );
      }
    }
    lines.push('');

    lines.push(`### Target / Layout — ${targetDivergent.length} unmatched`);
    lines.push('');
    if (targetDivergent.length === 0) {
      lines.push('_None._');
    } else {
      lines.push('| Node | Kind | Label | WL r0 | WL r3 | Nearest Source candidate |');
      lines.push('| --- | --- | --- | --- | --- | --- |');
      for (const node of targetDivergent) {
        const nearestId = comparison.targetNearest.get(node.id);
        const nearest = nearestId ? comparison.source.nodeById.get(nearestId) : undefined;
        const nearestText = nearest ? `${nodeRef(nearest)} — ${nearest.displayName}` : '—';
        lines.push(
          `| ${mdCell(node.id)} | ${node.kind} | ${mdCell(node.displayName)} | \`${node.wl?.r0 ?? '—'}\` | \`${node.wl?.r3 ?? '—'}\` | ${mdCell(nearestText)} |`,
        );
      }
    }
    lines.push('');

    if (comparison.edgeDiffs.length > 0) {
      lines.push('## Differing connections');
      lines.push('');
      lines.push('These edges have no counterpart under the best-effort alignment. One wrong pin usually appears as one missing edge and one extra edge.');
      lines.push('');
      lines.push('| Side | Component | Pin | Net | Pin class |');
      lines.push('| --- | --- | --- | --- | --- |');
      for (const edge of comparison.edgeDiffs) {
        const view = comparison[edge.side];
        const comp = view.nodeById.get(edge.componentId);
        const net = view.nodeById.get(edge.netId);
        lines.push(
          `| ${edge.side === 'source' ? 'Source' : 'Target'} | ${mdCell(nodeRef(comp))} | ${mdCell(edge.pin)} | ${mdCell(nodeRef(net))} | ${mdCell(edge.pinGroup)} |`,
        );
      }
      lines.push('');
    }
  }

  if (comparison.contextSource > 0 || comparison.contextTarget > 0) {
    lines.push('## Context nodes (allowed by subgraph mode)');
    lines.push('');
    lines.push('| Side | Node | Kind | Label | WL hash (round 3) |');
    lines.push('| --- | --- | --- | --- | --- |');
    const contextNodes = [
      ...comparison.source.nodes.filter((n) => n.status === 'context').map((n) => ({ side: 'Source', node: n })),
      ...comparison.target.nodes.filter((n) => n.status === 'context').map((n) => ({ side: 'Target', node: n })),
    ];
    for (const { side, node } of contextNodes) {
      lines.push(`| ${side} | ${mdCell(node.id)} | ${node.kind} | ${mdCell(node.displayName)} | \`${node.wl?.r3 ?? '—'}\` |`);
    }
    lines.push('');
  }

  lines.push('## Parse diagnostics');
  lines.push('');
  appendDiagnostics(lines, 'Source / Schematic', parses?.source);
  appendDiagnostics(lines, 'Target / Layout', parses?.target);

  lines.push('---');
  lines.push('');
  lines.push('Generated locally by EveryLVS. No source text left this browser.');
  lines.push('');
  return lines.join('\n');
}
