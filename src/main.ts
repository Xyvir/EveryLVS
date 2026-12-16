import './style.css';
import cytoscape, { type Core, type ElementDefinition, type EventObject, type NodeSingular } from 'cytoscape';
import cola from 'cytoscape-cola';
import { parseNetlist } from './lib/parser';
import {
  compareNetlists,
  type ComparisonResult,
  type ComparisonStatus,
  type NodeStatus,
  type NodeView,
  type Side,
  type SideView,
} from './lib/compare';
import { PRESETS } from './lib/presets';
import { buildCanonicalExport, buildDiffReport, statusHeadline } from './lib/report';
import { graphStyles, type Theme } from './lib/graph-styles';
import { buildPalette } from './lib/palette';
import { DEFAULT_OPTIONS, type CanonicalNetlist, type MatchOptions, type ParseResult } from './lib/types';

cytoscape.use(cola);

const EDITOR_LINE_HEIGHT = 21;
const EDITOR_PAD_TOP = 12;

function $id<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`EveryLVS: missing element #${id}`);
  return element as T;
}

function $qs<T extends Element>(selector: string): T {
  const element = document.querySelector(selector);
  if (!element) throw new Error(`EveryLVS: missing element ${selector}`);
  return element as T;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&#39;';
    }
  });
}

/* ------------------------------------------------------------------ */
/* Types and state                                                     */
/* ------------------------------------------------------------------ */

interface ActiveRef {
  side: Side;
  id: string;
}

interface EditorCtx {
  side: Side;
  textarea: HTMLTextAreaElement;
  highlight: HTMLElement;
  codeLayer: HTMLElement;
  gutterLayer: HTMLElement;
}

interface GraphCtx {
  side: Side;
  cy: Core;
  canvasEl: HTMLElement;
  emptyEl: HTMLElement;
  metaEl: HTMLElement;
  engineEl: HTMLElement;
  layoutMode: 'wheel' | 'force';
  lastSize: string;
}

type TraceRelation = 'matched' | 'near' | 'diff' | 'nearest' | 'none';

interface PairColorMaps {
  source: Map<string, string>;
  target: Map<string, string>;
}

const state = {
  options: { ...DEFAULT_OPTIONS } as MatchOptions,
  text: {
    source: PRESETS[0].source,
    target: PRESETS[0].target,
  },
  parse: {
    source: null as ParseResult | null,
    target: null as ParseResult | null,
  },
  comparison: null as ComparisonResult | null,
  theme: 'dark' as Theme,
  pinned: null as ActiveRef | null,
  hovered: null as ActiveRef | null,
  jsonTab: 'source' as Side,
  drawerOpen: false,
};

let compareTimer: number | undefined;
let toastTimer: number | undefined;
let customPresetOption: HTMLOptionElement | null = null;

const presetSelect = $id<HTMLSelectElement>('preset-select');
const editors: Record<Side, EditorCtx> = {
  source: mountEditor('source'),
  target: mountEditor('target'),
};
const graphs: Record<Side, GraphCtx> = {
  source: createGraph('source'),
  target: createGraph('target'),
};

/* ------------------------------------------------------------------ */
/* Editors                                                             */
/* ------------------------------------------------------------------ */

function mountEditor(side: Side): EditorCtx {
  const textarea = $id<HTMLTextAreaElement>(`${side}-input`);
  const highlight = $id<HTMLElement>(`${side}-highlight`);
  const codeLayer = $id<HTMLElement>(`${side}-code`);
  const gutterLayer = $id<HTMLElement>(`${side}-gutter`);
  const editor: EditorCtx = { side, textarea, highlight, codeLayer, gutterLayer };

  textarea.addEventListener('scroll', () => syncEditorScroll(editor));
  textarea.addEventListener('input', () => handleEditorInput(editor));
  textarea.addEventListener('keydown', (event) => {
    if (event.key === 'Tab' && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;
      textarea.setRangeText('  ', start, end, 'end');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    }
  });
  return editor;
}

function handleEditorInput(editor: EditorCtx): void {
  state.text[editor.side] = editor.textarea.value;
  markCustomPreset();
  // Refresh lines and gutter immediately; warnings return after the debounced parse.
  refreshEditorLines(editor, null);
  scheduleCompare();
}

function syncEditorScroll(editor: EditorCtx): void {
  const top = editor.textarea.scrollTop;
  editor.highlight.scrollTop = top;
  editor.highlight.scrollLeft = editor.textarea.scrollLeft;
  editor.gutterLayer.style.transform = `translateY(${-top}px)`;
}

function warningLineSet(parse: ParseResult | null): Set<number> {
  const set = new Set<number>();
  if (!parse) return set;
  for (const diag of parse.diagnostics) {
    if (diag.severity !== 'info' && diag.line !== undefined) set.add(diag.line);
  }
  return set;
}

function refreshEditorLines(editor: EditorCtx, parse: ParseResult | null): void {
  const lines = editor.textarea.value.split('\n');
  const warnings = warningLineSet(parse);
  const codeParts: string[] = [];
  const gutterParts: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const lineNo = i + 1;
    const text = lines[i] ?? '';
    const warn = warnings.has(lineNo) ? ' has-warning' : '';
    const content = text.length > 0 ? escapeHtml(text) : ' ';
    codeParts.push(`<div class="code-line${warn}" data-line="${lineNo}">${content}</div>`);
    gutterParts.push(`<div class="gutter-line${warn}" data-line="${lineNo}">${lineNo}</div>`);
  }
  editor.codeLayer.innerHTML = codeParts.join('');
  editor.gutterLayer.innerHTML = gutterParts.join('');
  syncEditorScroll(editor);
}

function applyWarningMarkers(editor: EditorCtx, parse: ParseResult): void {
  const warnings = warningLineSet(parse);
  editor.codeLayer.querySelectorAll<HTMLElement>('.code-line').forEach((line) => {
    line.classList.toggle('has-warning', warnings.has(Number(line.dataset.line)));
  });
  editor.gutterLayer.querySelectorAll<HTMLElement>('.gutter-line').forEach((line) => {
    line.classList.toggle('has-warning', warnings.has(Number(line.dataset.line)));
  });
}

function setEditorText(side: Side, text: string): void {
  const editor = editors[side];
  editor.textarea.value = text;
  refreshEditorLines(editor, null);
  editor.textarea.scrollTop = 0;
  editor.textarea.scrollLeft = 0;
  syncEditorScroll(editor);
  setEditorHighlights(editor, new Map());
}

function setEditorHighlights(editor: EditorCtx, lineColors: Map<number, string[]>): void {
  const apply = (line: HTMLElement): void => {
    const colors = lineColors.get(Number(line.dataset.line)) ?? [];
    line.classList.remove('hl-inspected', 'hl-counterpart');
    line.classList.toggle('hl', colors.length > 0);
    if (colors.length > 0) {
      line.style.setProperty('--hl-color', colors[0]);
      line.style.setProperty(
        '--hl-shadows',
        colors.map((color, index) => `inset ${(index + 1) * 2}px 0 0 ${color}`).join(', '),
      );
    } else {
      line.style.removeProperty('--hl-color');
      line.style.removeProperty('--hl-shadows');
    }
  };
  editor.codeLayer.querySelectorAll<HTMLElement>('.code-line').forEach(apply);
  editor.gutterLayer.querySelectorAll<HTMLElement>('.gutter-line').forEach(apply);
}

function scrollEditorToLine(editor: EditorCtx, line: number): void {
  const top = EDITOR_PAD_TOP + (line - 1) * EDITOR_LINE_HEIGHT;
  const viewTop = editor.textarea.scrollTop;
  const viewHeight = editor.textarea.clientHeight;
  if (viewHeight <= 0) return;
  if (top < viewTop + EDITOR_PAD_TOP || top + EDITOR_LINE_HEIGHT > viewTop + viewHeight - 6) {
    editor.textarea.scrollTop = Math.max(0, top - Math.max(EDITOR_PAD_TOP, viewHeight / 2 - EDITOR_LINE_HEIGHT));
    syncEditorScroll(editor);
  }
}

/* ------------------------------------------------------------------ */
/* Graph canvases                                                      */
/* ------------------------------------------------------------------ */

function createGraph(side: Side): GraphCtx {
  const canvasEl = $id<HTMLElement>(`cy-${side}`);
  const emptyEl = $id<HTMLElement>(`${side}-empty`);
  const metaEl = $id<HTMLElement>(`${side}-graph-meta`);
  const engineEl = $id<HTMLElement>(`${side}-engine`);

  const cy = cytoscape({
    container: canvasEl,
    elements: [],
    style: graphStyles(state.theme),
    layout: { name: 'preset' },
    minZoom: 0.2,
    maxZoom: 3.4,
    boxSelectionEnabled: false,
    autoungrabify: false,
    userZoomingEnabled: true,
    userPanningEnabled: true,
    pixelRatio: 'auto',
  });

  const ctx: GraphCtx = { side, cy, canvasEl, emptyEl, metaEl, engineEl, layoutMode: 'wheel', lastSize: '' };

  cy.on('mouseover', 'node', (event: EventObject) => {
    setHover({ side, id: (event.target as unknown as { id(): string }).id() });
  });
  cy.on('mouseout', 'node', (event: EventObject) => {
    clearHover({ side, id: (event.target as unknown as { id(): string }).id() });
  });
  cy.on('tap', 'node', (event: EventObject) => {
    togglePin({ side, id: (event.target as unknown as { id(): string }).id() });
  });
  cy.on('tap', (event: EventObject) => {
    if ((event.target as unknown) === cy) clearPinnedSelection();
  });

  const observer = new ResizeObserver(() => {
    const size = `${canvasEl.clientWidth}x${canvasEl.clientHeight}`;
    if (size === ctx.lastSize) return;
    ctx.lastSize = size;
    if (canvasEl.clientWidth < 10 || canvasEl.clientHeight < 10) return;
    cy.resize();
    if (cy.nodes().length > 0) fitGraph(ctx);
  });
  observer.observe(canvasEl);

  return ctx;
}

function nodeRank(node: NodeSingular): number {
  return Number(node.data('rank') ?? 0);
}

function runGraphLayout(ctx: GraphCtx): void {
  const nodes = ctx.cy.nodes().toArray();
  if (nodes.length === 0) return;
  const components = nodes.filter((node) => node.hasClass('component'));
  const nets = nodes.filter((node) => node.hasClass('net'));

  // The wheel is readable for the compact circuits this tool targets. Larger
  // netlists fall back to the force layout so nodes do not overlap on the rim.
  if (components.length <= 10 && nets.length <= 10) {
    runWheelLayout(ctx, components, nets);
  } else {
    runForceLayout(ctx, nodes);
  }
  ctx.engineEl.textContent = ctx.layoutMode === 'wheel'
    ? 'Wheel layout · topology order'
    : 'Force layout · topology order';
}

/**
 * Bipartite wheel: components sit on an outer ellipse, nets on an inner one.
 * Nets are ordered by the topology-derived canonical rank. Components are
 * ordered by the circular mean of their connected nets, which keeps spokes
 * radial and makes the result independent of source-text order.
 */
function runWheelLayout(ctx: GraphCtx, components: NodeSingular[], nets: NodeSingular[]): void {
  const { cy } = ctx;
  const width = cy.width() || 640;
  const height = cy.height() || 380;
  const centerX = width / 2;
  const centerY = height / 2;
  const outerRx = Math.max(120, width * 0.38);
  const outerRy = Math.max(90, height * 0.38);
  const innerRx = Math.max(55, width * 0.15);
  const innerRy = Math.max(40, height * 0.15);

  const orderedNets = nets.slice().sort((a, b) => nodeRank(a) - nodeRank(b));
  const netAngle = new Map<string, number>();
  orderedNets.forEach((net, index) => {
    const angle = -Math.PI / 2 + (index / Math.max(1, orderedNets.length)) * Math.PI * 2;
    netAngle.set(net.id(), angle);
    net.position({
      x: centerX + innerRx * Math.cos(angle),
      y: centerY + innerRy * Math.sin(angle),
    });
  });

  const componentMean = new Map<string, number>();
  const isolated: NodeSingular[] = [];
  components.forEach((component) => {
    const angles: number[] = [];
    component.connectedEdges().forEach((edge) => {
      const other = edge.source().id() === component.id() ? edge.target() : edge.source();
      const angle = netAngle.get(other.id());
      if (angle !== undefined) angles.push(angle);
    });
    if (angles.length === 0) {
      isolated.push(component);
      return;
    }
    let sumX = 0;
    let sumY = 0;
    for (const angle of angles) {
      sumX += Math.cos(angle);
      sumY += Math.sin(angle);
    }
    componentMean.set(
      component.id(),
      Math.hypot(sumX, sumY) < 1e-6 ? angles[0] : Math.atan2(sumY, sumX),
    );
  });
  isolated.forEach((component, index) => {
    componentMean.set(
      component.id(),
      -Math.PI / 2 + (index / Math.max(1, isolated.length)) * Math.PI * 2,
    );
  });

  const orderedComponents = components.slice().sort((a, b) => {
    const angleA = componentMean.get(a.id()) ?? 0;
    const angleB = componentMean.get(b.id()) ?? 0;
    if (Math.abs(angleA - angleB) > 1e-9) return angleA - angleB;
    return nodeRank(a) - nodeRank(b);
  });

  let offsetX = 0;
  let offsetY = 0;
  orderedComponents.forEach((component, index) => {
    const evenAngle = -Math.PI / 2 + (index / Math.max(1, orderedComponents.length)) * Math.PI * 2;
    const difference = (componentMean.get(component.id()) ?? evenAngle) - evenAngle;
    offsetX += Math.cos(difference);
    offsetY += Math.sin(difference);
  });
  const offset = Math.hypot(offsetX, offsetY) < 1e-6 ? 0 : Math.atan2(offsetY, offsetX);

  orderedComponents.forEach((component, index) => {
    const angle = -Math.PI / 2 + (index / Math.max(1, orderedComponents.length)) * Math.PI * 2 + offset;
    component.position({
      x: centerX + outerRx * Math.cos(angle),
      y: centerY + outerRy * Math.sin(angle),
    });
  });

  ctx.layoutMode = 'wheel';
  fitGraph(ctx);
}

function runForceLayout(ctx: GraphCtx, nodes: NodeSingular[]): void {
  const { cy } = ctx;
  const ordered = nodes.slice().sort((a, b) => nodeRank(a) - nodeRank(b));
  const count = ordered.length;
  const width = cy.width() || 640;
  const height = cy.height() || 380;
  const cols = Math.max(3, Math.ceil(Math.sqrt(count * 1.2)));
  const rows = Math.ceil(count / cols);
  const seedWidth = Math.min(width * 0.76, cols * 104);
  const seedHeight = Math.min(height * 0.67, rows * 65);
  const left = (width - seedWidth) / 2;
  const top = (height - seedHeight) / 2;
  ordered.forEach((node, i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    node.position({
      x: cols === 1 ? width / 2 : left + (col / (cols - 1)) * seedWidth,
      y: rows === 1 ? height / 2 : top + (row / (rows - 1)) * seedHeight,
    });
  });

  const options = {
    name: 'cola',
    animate: false,
    randomize: false,
    fit: false,
    padding: 20,
    avoidOverlap: true,
    handleDisconnected: true,
    centerGraph: false,
    nodeDimensionsIncludeLabels: false,
    nodeSpacing: 10,
    edgeLength: count > 40 ? 42 : count > 24 ? 50 : 60,
    maxSimulationTime: 1800,
    convergenceThreshold: 0.05,
  };
  cy.one('layoutstop', () => fitGraph(ctx));
  const layout = cy.layout(options as unknown as Parameters<Core['layout']>[0]);
  layout.run();
  ctx.layoutMode = 'force';
  fitGraph(ctx);
}

function fitGraph(ctx: GraphCtx): void {
  const { cy } = ctx;
  if (cy.nodes().length === 0) return;
  cy.resize();
  cy.fit(cy.elements(), 18);
  if (cy.zoom() > 1.18) {
    cy.zoom({
      level: 1.18,
      renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 },
    });
    cy.center(cy.elements());
  }
}

function statusAccent(status: NodeStatus, theme: Theme): string {
  switch (status) {
    case 'verified':
      return theme === 'dark' ? '#34d399' : '#0f8a5f';
    case 'near':
      return theme === 'dark' ? '#38bdf8' : '#0284c7';
    case 'diff':
      return theme === 'dark' ? '#fbbf24' : '#d97706';
    case 'divergent':
      return theme === 'dark' ? '#fb7185' : '#e11d48';
    default:
      return theme === 'dark' ? '#7b93a8' : '#64748b';
  }
}

/** Small upper-right status pip, separate from the matched-pair colour. */
function statusPip(status: NodeStatus, theme: Theme): string {
  const ring = theme === 'dark' ? '#07121c' : '#ffffff';
  const fill = statusAccent(status, theme);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 18 18"><circle cx="9" cy="9" r="6.2" fill="${fill}" stroke="${ring}" stroke-width="2.4"/></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

/**
 * Assign one palette colour to each verified pair. The source canonical order
 * decides the indices, so changing the source text order does not reshuffle
 * the colours. Both sides of a pair receive the same colour.
 */
function buildPairColors(comparison: ComparisonResult, theme: Theme): PairColorMaps {
  const palette = buildPalette(theme);
  const rank = new Map(comparison.source.canonicalOrder.map((id, index) => [id, index]));
  const paired = comparison.source.nodes
    .filter((node) => comparison.sourceToTarget.has(node.id))
    .sort((a, b) => (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0));
  const source = new Map<string, string>();
  const target = new Map<string, string>();
  paired.forEach((node, index) => {
    const color = palette[index % palette.length];
    source.set(node.id, color);
    const targetId = comparison.sourceToTarget.get(node.id);
    if (targetId) target.set(targetId, color);
  });
  return { source, target };
}

function renderGraph(ctx: GraphCtx, view: SideView): void {
  const { cy } = ctx;
  cy.style(graphStyles(state.theme));
  cy.elements().remove();

  const sideName = ctx.side === 'source' ? 'Source' : 'Target';
  if (view.nodes.length === 0) {
    ctx.emptyEl.hidden = false;
    ctx.metaEl.textContent = '0 nodes · 0 edges';
    ctx.engineEl.textContent = '';
    ctx.canvasEl.setAttribute('aria-label', `${sideName} topology graph: empty`);
    return;
  }
  ctx.emptyEl.hidden = true;

  const comparison = state.comparison;
  const fix = comparison?.singleFix;
  const fixIds = fix && fix.side === ctx.side
    ? new Set([fix.componentId, fix.fromNetId, fix.toNetId])
    : null;
  const pairColors = comparison
    ? buildPairColors(comparison, state.theme)
    : { source: new Map<string, string>(), target: new Map<string, string>() };
  const sideColors = pairColors[ctx.side];
  const rankById = new Map(view.canonicalOrder.map((id, index) => [id, index]));
  const sortedNodes = [...view.nodes].sort(
    (a, b) => (rankById.get(a.id) ?? 0) - (rankById.get(b.id) ?? 0),
  );
  const sortedEdges = [...view.edges].sort((a, b) => {
    const sourceA = rankById.get(a.sourceId) ?? 0;
    const sourceB = rankById.get(b.sourceId) ?? 0;
    if (sourceA !== sourceB) return sourceA - sourceB;
    const targetA = rankById.get(a.targetId) ?? 0;
    const targetB = rankById.get(b.targetId) ?? 0;
    if (targetA !== targetB) return targetA - targetB;
    const pinGroup = a.pinGroup.localeCompare(b.pinGroup);
    if (pinGroup !== 0) return pinGroup;
    return a.pin.localeCompare(b.pin);
  });

  const elements: ElementDefinition[] = [];
  for (const node of sortedNodes) {
    const accent = sideColors.get(node.id) ?? statusAccent(node.status, state.theme);
    elements.push({
      group: 'nodes',
      data: {
        id: node.id,
        label: node.cyLabel,
        accent,
        rank: rankById.get(node.id) ?? 0,
        pip: statusPip(node.status, state.theme),
      },
      classes: `${node.kind} status-${node.status}${fixIds?.has(node.id) ? ' fix-hint' : ''}`,
    });
  }
  for (const edge of sortedEdges) {
    const accent = edge.status === 'diff' || edge.status === 'context'
      ? statusAccent(edge.status, state.theme)
      : (sideColors.get(edge.targetId) ?? sideColors.get(edge.sourceId) ?? statusAccent(edge.status, state.theme));
    elements.push({
      group: 'edges',
      data: { id: edge.id, source: edge.sourceId, target: edge.targetId, label: edge.pin, accent },
      classes: `status-${edge.status}`,
    });
  }
  cy.add(elements);
  runGraphLayout(ctx);

  ctx.metaEl.textContent = `${view.nodeCount} nodes · ${view.edgeCount} edges`;
  ctx.canvasEl.setAttribute(
    'aria-label',
    `${sideName} topology graph: ${view.componentCount} components, ${view.netCount} nets, ${view.edgeCount} pin-to-net edges`,
  );
}

function bindGraphTools(): void {
  document.querySelectorAll<HTMLButtonElement>('[data-graph-action]').forEach((button) => {
    button.addEventListener('click', () => {
      const side = button.dataset.graphSide;
      const action = button.dataset.graphAction;
      if (side !== 'source' && side !== 'target') return;
      const ctx = graphs[side];
      const { cy } = ctx;
      if (action === 'fit') {
        fitGraph(ctx);
        return;
      }
      const factor = action === 'zoom-in' ? 1.25 : 0.8;
      const level = Math.min(3.4, Math.max(0.2, cy.zoom() * factor));
      cy.zoom({
        level,
        renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 },
      });
    });
  });
}

/* ------------------------------------------------------------------ */
/* Selection, synchronized highlighting and editor line trace          */
/* ------------------------------------------------------------------ */

function shortNodeLabel(node: NodeView | undefined): string {
  if (!node) return '—';
  if (node.kind === 'component') return node.rawRef ?? node.id;
  return node.rawLabel ?? `Net ${node.id.replace(/^N/, '')}`;
}

function nodeAccent(node: NodeView, side: Side, pairColors: PairColorMaps | null, theme: Theme): string {
  if (node.status === 'verified') {
    return pairColors?.[side].get(node.id) ?? statusAccent('verified', theme);
  }
  return statusAccent(node.status, theme);
}

/**
 * Give each editor line the colour of the highlighted node that owns it.
 * The selected node wins, then related nodes in canonical order. This lets
 * a pink component keep its own line pink while its yellow and red nets
 * colour the other lines.
 */
function highlightedLineColors(
  comparison: ComparisonResult | null,
  side: Side,
  primaryId: string | null,
  pairColors: PairColorMaps | null,
  theme: Theme,
): Map<number, string[]> {
  const result = new Map<number, string[]>();
  if (!comparison || !primaryId) return result;
  const view = comparison[side];
  const primary = view.nodeById.get(primaryId);
  if (!primary) return result;

  const rank = new Map(view.canonicalOrder.map((id, index) => [id, index]));
  const relatedIds = new Set<string>();
  for (const edge of view.edges) {
    if (edge.sourceId === primaryId) relatedIds.add(edge.targetId);
    else if (edge.targetId === primaryId) relatedIds.add(edge.sourceId);
  }

  const entries: Array<{ node: NodeView; priority: number; rank: number }> = [
    { node: primary, priority: 0, rank: rank.get(primary.id) ?? 0 },
  ];
  for (const id of relatedIds) {
    const node = view.nodeById.get(id);
    if (node) entries.push({ node, priority: 1, rank: rank.get(id) ?? 0 });
  }
  entries.sort((a, b) => a.priority - b.priority || a.rank - b.rank);

  for (const entry of entries) {
    const color = nodeAccent(entry.node, side, pairColors, theme);
    for (const line of entry.node.lineRefs) {
      const colors = result.get(line);
      if (!colors) result.set(line, [color]);
      else if (!colors.includes(color)) colors.push(color);
    }
  }
  return result;
}

function traceRelationForNode(node: NodeView | undefined): TraceRelation {
  if (node?.status === 'diff') return 'diff';
  if (node?.status === 'verified') return 'matched';
  return 'near';
}

function setHover(ref: ActiveRef): void {
  if (state.hovered && state.hovered.side === ref.side && state.hovered.id === ref.id) return;
  state.hovered = { ...ref };
  applySelection();
}

function clearHover(ref: ActiveRef): void {
  if (!state.hovered || state.hovered.side !== ref.side || state.hovered.id !== ref.id) return;
  state.hovered = null;
  applySelection();
}

function togglePin(ref: ActiveRef): void {
  const same = state.pinned !== null && state.pinned.side === ref.side && state.pinned.id === ref.id;
  state.pinned = same ? null : { ...ref };
  state.hovered = null;
  applySelection();
}

function clearPinnedSelection(): void {
  state.pinned = null;
  state.hovered = null;
  applySelection();
}

function applySelection(): void {
  const comparison = state.comparison;
  const active = state.hovered ?? state.pinned;

  let sourceId: string | null = null;
  let targetId: string | null = null;
  let relation: TraceRelation = 'none';

  if (active && comparison) {
    if (active.side === 'source') {
      sourceId = active.id;
      const direct = comparison.sourceToTarget.get(active.id);
      if (direct) {
        targetId = direct;
        relation = traceRelationForNode(comparison.source.nodeById.get(active.id));
      } else {
        const nearest = comparison.sourceNearest.get(active.id);
        if (nearest) {
          targetId = nearest;
          relation = 'nearest';
        }
      }
    } else {
      targetId = active.id;
      const direct = comparison.targetToSource.get(active.id);
      if (direct) {
        sourceId = direct;
        relation = traceRelationForNode(comparison.target.nodeById.get(active.id));
      } else {
        const nearest = comparison.targetNearest.get(active.id);
        if (nearest) {
          sourceId = nearest;
          relation = 'nearest';
        }
      }
    }
  }

  const pairColors = comparison ? buildPairColors(comparison, state.theme) : null;
  const sourceLineColors = highlightedLineColors(comparison, 'source', sourceId, pairColors, state.theme);
  const targetLineColors = highlightedLineColors(comparison, 'target', targetId, pairColors, state.theme);
  const sourceLines = [...sourceLineColors.keys()].sort((a, b) => a - b);
  const targetLines = [...targetLineColors.keys()].sort((a, b) => a - b);

  setEditorHighlights(editors.source, sourceLineColors);
  setEditorHighlights(editors.target, targetLineColors);
  if (sourceLines.length > 0) scrollEditorToLine(editors.source, Math.min(...sourceLines));
  if (targetLines.length > 0) scrollEditorToLine(editors.target, Math.min(...targetLines));

  const sides: Side[] = ['source', 'target'];
  for (const side of sides) {
    const { cy } = graphs[side];
    cy.batch(() => {
      cy.elements().removeClass('dim inspected counterpart trace related label-hidden');
      if (!active) return;

      const highlightId = side === active.side ? active.id : side === 'source' ? sourceId : targetId;
      if (!highlightId) {
        cy.nodes().addClass('label-hidden');
        return;
      }

      const highlighted = cy.getElementById(highlightId);
      if (highlighted.empty()) {
        cy.nodes().addClass('label-hidden');
        return;
      }
      const related = highlighted.neighborhood('node');
      const relatedIds = new Set(related.map((node) => node.id()));

      cy.nodes().forEach((node) => {
        if (node.id() !== highlightId && !relatedIds.has(node.id())) {
          node.addClass('dim label-hidden');
        }
      });
      cy.edges().forEach((edge) => {
        if (edge.source().id() === highlightId || edge.target().id() === highlightId) {
          edge.addClass('trace');
        } else {
          edge.addClass('dim');
        }
      });
      highlighted.addClass(side === active.side ? 'inspected' : 'counterpart');
      related.addClass('related');
    });
  }

  renderTraceChip(active, comparison, sourceId, targetId, relation);
}

function renderTraceChip(
  active: ActiveRef | null,
  comparison: ComparisonResult | null,
  sourceId: string | null,
  targetId: string | null,
  relation: TraceRelation,
): void {
  const chip = $id<HTMLElement>('trace-chip');
  if (!active || !comparison) {
    chip.hidden = true;
    chip.innerHTML = '';
    chip.removeAttribute('title');
    return;
  }

  const sourceNode = sourceId ? comparison.source.nodeById.get(sourceId) : undefined;
  const targetNode = targetId ? comparison.target.nodeById.get(targetId) : undefined;

  if (relation === 'none' || !sourceNode || !targetNode) {
    const activeNode = active.side === 'source'
      ? comparison.source.nodeById.get(active.id)
      : comparison.target.nodeById.get(active.id);
    const sideText = active.side === 'source' ? 'Source' : 'Target';
    chip.innerHTML = `<span class="trace-label"><strong>${escapeHtml(shortNodeLabel(activeNode))}</strong> · ${sideText}</span><span class="trace-tag none">No counterpart</span>`;
    chip.title = activeNode?.displayName ?? '';
  } else {
    let tag = 'Nearest WL candidate';
    let tagClass = 'nearest';
    if (relation === 'matched') {
      tag = comparison.status === 'mismatch' ? 'WL-verified pair' : 'Verified counterpart';
      tagClass = 'matched';
    } else if (relation === 'near') {
      tag = 'Near-match pair';
      tagClass = 'near';
    } else if (relation === 'diff') {
      tag = 'Differs here';
      tagClass = 'diff';
    }
    chip.innerHTML = `<span class="trace-label"><strong>${escapeHtml(shortNodeLabel(sourceNode))}</strong> <span class="trace-arrow">→</span> <strong>${escapeHtml(shortNodeLabel(targetNode))}</strong></span><span class="trace-tag ${tagClass}">${tag}</span>`;
    chip.title = `${sourceNode.displayName}  ↔  ${targetNode.displayName}`;
  }
  chip.hidden = false;
}

/* ------------------------------------------------------------------ */
/* Banner, pane metadata, parse log, JSON drawer                       */
/* ------------------------------------------------------------------ */

function statusIcon(status: ComparisonStatus): string {
  switch (status) {
    case 'match':
      return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11.2V12a8 8 0 1 1-4.7-7.3"/><path d="m8.5 11.2 3.1 3.1 8-8"/></svg>';
    case 'subgraph':
      return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3 9 5-9 5-9-5 9-5Z"/><path d="m3 13 9 5 9-5"/><path d="m3 17 9 5 9-5"/></svg>';
    case 'mismatch':
      return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4 2.8 19.5h18.4L12 4Z"/><path d="M12 9.5v4.6"/><path d="M12 17.1h.01"/></svg>';
    default:
      return '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="12" r="2.2"/><circle cx="18" cy="12" r="2.2"/><path d="M8.2 12h7.6" stroke-dasharray="2 3"/></svg>';
  }
}

function singleFixMessage(comparison: ComparisonResult): string {
  const fix = comparison.singleFix;
  if (!fix) return '';
  const sideName = fix.side === 'source' ? 'Source' : 'Target';
  const pin = fix.pin ? ` pin ${fix.pin}` : '';
  return `Near match — move ${sideName} ${fix.componentRawRef}${pin} from ${fix.fromNetLabel} to ${fix.toNetLabel} to make the netlists match.`;
}

function bannerDetail(comparison: ComparisonResult): string {
  switch (comparison.status) {
    case 'match':
      return `All ${comparison.source.nodeCount} Source nodes and ${comparison.source.edgeCount} edges map 1:1 to Target. Type, value and pin classes agree under the active rules.`;
    case 'subgraph': {
      const extra = comparison.contextSource;
      if (extra === 0) return `All ${comparison.target.nodeCount} Target nodes embed in the Source; the graphs form an exact embedding.`;
      return `All ${comparison.target.nodeCount} Target nodes embed in the ${comparison.source.nodeCount}-node Source. ${extra} Source node${extra === 1 ? '' : 's'} remain as context.`;
    }
    case 'mismatch': {
      const parts: string[] = [];
      const fixMessage = singleFixMessage(comparison);
      if (fixMessage) parts.push(fixMessage);
      if (comparison.alignedPairs > 0) {
        const agree = comparison.verifiedPairs + comparison.nearPairs;
        parts.push(
          `${agree} of ${comparison.alignedPairs} aligned pair${comparison.alignedPairs === 1 ? '' : 's'} agree (${comparison.verifiedPairs} exact, ${comparison.nearPairs} near).`,
        );
      }
      if (comparison.edgeDiffs.length > 0 && !comparison.singleFix) {
        const count = comparison.edgeDiffs.length;
        parts.push(`${count} connection end${count === 1 ? '' : 's'} differ.`);
      }
      if (comparison.divergentTotal > 0) {
        parts.push(`${comparison.divergentTotal} node${comparison.divergentTotal === 1 ? '' : 's'} unmatched.`);
      }
      parts.push('Hover any node to trace its counterpart or nearest candidate.');
      return parts.join(' ');
    }
    default: {
      if (comparison.source.nodeCount === 0 && comparison.target.nodeCount === 0) {
        return 'Paste a netlist into both panes. SPICE elements, net-centric lists, From-To tables and wire schedules are inferred automatically.';
      }
      if (comparison.source.nodeCount === 0) return 'Target parsed. Paste the Source / Schematic netlist to start comparing.';
      return 'Source parsed. Paste the Target / Physical Layout netlist to start comparing.';
    }
  }
}

function renderBanner(comparison: ComparisonResult): void {
  const banner = $id<HTMLElement>('status-banner');
  banner.classList.remove('status-match', 'status-subgraph', 'status-mismatch', 'status-empty');
  banner.classList.add(`status-${comparison.status}`);
  $id<HTMLElement>('status-icon').innerHTML = statusIcon(comparison.status);
  $id<HTMLElement>('status-title').textContent = statusHeadline(comparison);
  $id<HTMLElement>('status-detail').textContent = bannerDetail(comparison);
  const legendFix = $id<HTMLElement>('legend-fix');
  legendFix.hidden = !comparison.singleFix;
  legendFix.title = singleFixMessage(comparison);
}

function updatePaneMeta(side: Side, parse: ParseResult, netlist: CanonicalNetlist = parse.netlist): void {
  const meta = $id<HTMLElement>(`${side}-editor-meta`);
  const comps = netlist.components.length;
  const nets = netlist.nets.length;
  const problems = parse.stats.warnings + parse.stats.errors;
  const isEmpty = comps === 0 && nets === 0 && state.text[side].trim() === '';
  const parts: string[] = [
    `<span class="meta-chip" title="Components inferred from this pane"><strong>${comps}</strong> comps</span>`,
    `<span class="meta-chip" title="Anonymous nets inferred from connectivity"><strong>${nets}</strong> nets</span>`,
  ];
  if (problems > 0) {
    parts.push(
      `<span class="meta-chip warn" title="Open “Inferred JSON &amp; Parse Log” for details"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4 2.8 19.5h18.4L12 4Z"/><path d="M12 9.5v4.6"/><path d="M12 17.1h.01"/></svg>${problems} warning${problems === 1 ? '' : 's'}</span>`,
    );
  } else if (isEmpty) {
    parts.push('<span class="meta-chip">Empty</span>');
  } else {
    parts.push('<span class="meta-chip ok"><span class="status-dot"></span>Clean parse</span>');
  }
  meta.innerHTML = parts.join('');
}

function renderLog(side: Side, parse: ParseResult): void {
  const list = $id<HTMLElement>(`${side}-log`);
  const stats = $id<HTMLElement>(`${side}-log-stats`);
  stats.textContent = `${parse.stats.parsedLines} data line${parse.stats.parsedLines === 1 ? '' : 's'} · ${parse.stats.skippedLines} skipped`;

  if (parse.diagnostics.length === 0) {
    const noData = parse.netlist.components.length === 0;
    list.innerHTML = `<div class="log-empty">${noData ? 'No data yet — paste a netlist above.' : 'No warnings. Every recognized line parsed cleanly.'}</div>`;
    return;
  }

  list.innerHTML = parse.diagnostics
    .map((diag) => {
      const lineText = diag.line !== undefined ? `L${diag.line}` : '—';
      return `<div class="log-entry severity-${diag.severity}"><span class="log-line">${lineText}</span><span class="log-msg">${escapeHtml(diag.message)}</span></div>`;
    })
    .join('');
}

function renderJsonView(): void {
  const comparison = state.comparison;
  const view = $id<HTMLElement>('json-view');
  const meta = $id<HTMLElement>('json-meta');
  if (!comparison) {
    view.textContent = '{}';
    meta.textContent = '';
    return;
  }
  const netlist = state.jsonTab === 'source' ? comparison.source.netlist : comparison.target.netlist;
  view.textContent = JSON.stringify(netlist, null, 2);
  meta.textContent = `${state.jsonTab === 'source' ? 'Source' : 'Target'} · ${netlist.components.length} components · ${netlist.nets.length} nets`;
  view.setAttribute('aria-labelledby', state.jsonTab === 'source' ? 'tab-source' : 'tab-target');

  document.querySelectorAll<HTMLButtonElement>('[data-json-tab]').forEach((button) => {
    const active = button.dataset.jsonTab === state.jsonTab;
    button.classList.toggle('active', active);
    button.setAttribute('aria-selected', active ? 'true' : 'false');
  });
}

function renderDrawer(comparison: ComparisonResult): void {
  void comparison;
  const source = state.parse.source;
  const target = state.parse.target;
  if (!source || !target) return;

  const problems = source.stats.warnings + source.stats.errors + target.stats.warnings + target.stats.errors;
  const count = $id<HTMLElement>('drawer-count');
  count.textContent = problems === 0 ? 'Clean parse' : `${problems} warning${problems === 1 ? '' : 's'}`;
  count.className = `drawer-count ${problems === 0 ? 'ok' : 'warn'}`;

  renderJsonView();
  renderLog('source', source);
  renderLog('target', target);
}

/* ------------------------------------------------------------------ */
/* Comparison pipeline                                                 */
/* ------------------------------------------------------------------ */

function scheduleCompare(): void {
  if (compareTimer !== undefined) window.clearTimeout(compareTimer);
  compareTimer = window.setTimeout(() => {
    compareTimer = undefined;
    runCompare();
  }, 130);
}

function runCompare(): void {
  if (compareTimer !== undefined) {
    window.clearTimeout(compareTimer);
    compareTimer = undefined;
  }

  const sourceParse = parseNetlist(state.text.source);
  const targetParse = parseNetlist(state.text.target);
  state.parse = { source: sourceParse, target: targetParse };

  const comparison = compareNetlists(sourceParse.netlist, targetParse.netlist, state.options);
  state.comparison = comparison;

  // Rebuilding the canvases invalidates any transient hover or pinned node.
  state.pinned = null;
  state.hovered = null;

  applyWarningMarkers(editors.source, sourceParse);
  applyWarningMarkers(editors.target, targetParse);
  updatePaneMeta('source', sourceParse, comparison.source.netlist);
  updatePaneMeta('target', targetParse, comparison.target.netlist);

  renderBanner(comparison);
  renderGraph(graphs.source, comparison.source);
  renderGraph(graphs.target, comparison.target);
  $id<HTMLElement>('source-engine').textContent = comparison.engineNote;
  renderDrawer(comparison);
  applySelection();
}

/* ------------------------------------------------------------------ */
/* Presets, toggles, exports, drawer, theme                            */
/* ------------------------------------------------------------------ */

function updatePresetTitle(): void {
  const preset = PRESETS.find((item) => item.id === presetSelect.value);
  presetSelect.title = preset
    ? preset.description
    : 'Custom netlists (edited) — choose a preset to restore a built-in case.';
}

function initPresets(): void {
  for (const preset of PRESETS) {
    const option = document.createElement('option');
    option.value = preset.id;
    option.textContent = preset.name;
    presetSelect.append(option);
  }
  customPresetOption = document.createElement('option');
  customPresetOption.value = 'custom';
  customPresetOption.textContent = 'Custom (edited)';
  customPresetOption.disabled = true;
  presetSelect.append(customPresetOption);

  presetSelect.value = PRESETS[0].id;
  updatePresetTitle();
  presetSelect.addEventListener('change', () => {
    if (presetSelect.value === 'custom') return;
    loadPreset(presetSelect.value);
  });
}

function markCustomPreset(): void {
  if (customPresetOption) customPresetOption.disabled = false;
  presetSelect.value = 'custom';
  updatePresetTitle();
}

function loadPreset(id: string): void {
  const preset = PRESETS.find((item) => item.id === id);
  if (!preset) return;
  if (customPresetOption) customPresetOption.disabled = true;
  presetSelect.value = id;
  state.text.source = preset.source;
  state.text.target = preset.target;
  state.pinned = null;
  state.hovered = null;
  setEditorText('source', preset.source);
  setEditorText('target', preset.target);
  updatePresetTitle();
  runCompare();
}

function bindToggle(inputId: string, key: keyof MatchOptions): void {
  const input = $id<HTMLInputElement>(inputId);
  input.checked = state.options[key];
  input.addEventListener('change', () => {
    state.options = { ...state.options, [key]: input.checked };
    runCompare();
  });
}

function downloadFile(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function showToast(message: string): void {
  const toast = $id<HTMLElement>('toast');
  toast.textContent = message;
  toast.classList.add('show');
  if (toastTimer !== undefined) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toast.classList.remove('show');
    toastTimer = undefined;
  }, 2500);
}

function bindExports(): void {
  $id<HTMLButtonElement>('download-json').addEventListener('click', () => {
    if (!state.comparison) return;
    const payload = buildCanonicalExport(state.comparison);
    downloadFile('everylvs-canonical.json', `${JSON.stringify(payload, null, 2)}\n`, 'application/json');
    showToast('Canonical JSON downloaded for both panes');
  });

  $id<HTMLButtonElement>('download-report').addEventListener('click', () => {
    if (!state.comparison || !state.parse.source || !state.parse.target) return;
    const report = buildDiffReport(state.comparison, {
      source: state.parse.source,
      target: state.parse.target,
    });
    downloadFile('everylvs-diff-report.md', report, 'text/markdown;charset=utf-8');
    showToast('Diff report downloaded — everylvs-diff-report.md');
  });
}

function bindDrawer(): void {
  const toggle = $id<HTMLButtonElement>('drawer-toggle');
  const body = $id<HTMLElement>('drawer-body');
  toggle.addEventListener('click', () => {
    state.drawerOpen = !state.drawerOpen;
    body.hidden = !state.drawerOpen;
    toggle.setAttribute('aria-expanded', state.drawerOpen ? 'true' : 'false');
    if (state.drawerOpen) renderJsonView();
  });

  document.querySelectorAll<HTMLButtonElement>('[data-json-tab]').forEach((button) => {
    button.addEventListener('click', () => {
      const tab = button.dataset.jsonTab;
      if (tab !== 'source' && tab !== 'target') return;
      state.jsonTab = tab;
      $id<HTMLElement>('json-view').scrollTop = 0;
      renderJsonView();
    });
  });
}

function refreshGraphAccents(theme: Theme): void {
  const comparison = state.comparison;
  if (!comparison) return;
  const pairColors = buildPairColors(comparison, theme);
  for (const side of ['source', 'target'] as const) {
    const { cy } = graphs[side];
    const view = comparison[side];
    const sideColors = pairColors[side];
    const edgeById = new Map(view.edges.map((edge) => [edge.id, edge]));
    cy.batch(() => {
      cy.nodes().forEach((node) => {
        const viewNode = view.nodeById.get(node.id());
        if (!viewNode) return;
        const accent = viewNode.status === 'verified'
          ? (sideColors.get(node.id()) ?? statusAccent('verified', theme))
          : statusAccent(viewNode.status, theme);
        node.data('accent', accent);
      });
      cy.edges().forEach((edge) => {
        const viewEdge = edgeById.get(edge.id());
        if (!viewEdge) return;
        const accent = viewEdge.status === 'verified'
          ? (sideColors.get(viewEdge.targetId) ?? sideColors.get(viewEdge.sourceId) ?? statusAccent('verified', theme))
          : statusAccent(viewEdge.status, theme);
        edge.data('accent', accent);
      });
    });
  }
}

function applyTheme(theme: Theme): void {
  state.theme = theme;
  document.documentElement.dataset.theme = theme;
  const button = $qs<HTMLButtonElement>('#theme-toggle');
  const next = theme === 'dark' ? 'light' : 'dark';
  button.setAttribute('aria-label', `Switch to ${next} theme`);
  button.title = `Switch to ${next} theme`;
  graphs.source.cy.style(graphStyles(theme));
  graphs.target.cy.style(graphStyles(theme));
  refreshGraphAccents(theme);
  applySelection();
}

/* ------------------------------------------------------------------ */
/* Boot                                                                */
/* ------------------------------------------------------------------ */

function init(): void {
  initPresets();

  bindToggle('opt-ignore-nets', 'ignoreNetNames');
  bindToggle('opt-ignore-refs', 'ignoreRefDesignators');
  bindToggle('opt-passive-symmetry', 'passiveSymmetry');
  bindToggle('opt-subgraph', 'subgraphMode');
  bindGraphTools();
  bindDrawer();
  bindExports();

  $id<HTMLButtonElement>('theme-toggle').addEventListener('click', () => {
    applyTheme(state.theme === 'dark' ? 'light' : 'dark');
  });

  state.text.source = PRESETS[0].source;
  state.text.target = PRESETS[0].target;
  setEditorText('source', state.text.source);
  setEditorText('target', state.text.target);

  applyTheme('dark');
  runCompare();
}

init();
