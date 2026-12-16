import type { StylesheetJson } from 'cytoscape';

export type Theme = 'dark' | 'light';

interface GraphPalette {
  labelBg: string;
  compVerifiedBg: string;
  compVerifiedBorder: string;
  compVerifiedText: string;
  netVerifiedBg: string;
  netVerifiedBorder: string;
  netVerifiedText: string;
  compNearBg: string;
  compNearText: string;
  netNearBg: string;
  netNearText: string;
  compDiffBg: string;
  compDiffText: string;
  netDiffBg: string;
  netDiffText: string;
  fixHint: string;
  edgeVerified: string;
  edgeVerifiedLabel: string;
  compDivergentBg: string;
  compDivergentBorder: string;
  compDivergentText: string;
  netDivergentBg: string;
  netDivergentBorder: string;
  netDivergentText: string;
  edgeDivergent: string;
  edgeDivergentLabel: string;
  compContextBg: string;
  compContextBorder: string;
  compContextText: string;
  netContextBg: string;
  netContextBorder: string;
  netContextText: string;
  edgeContext: string;
  edgeContextLabel: string;
  edgeBase: string;
  inspected: string;
  counterpart: string;
  shadow: string;
}

const DARK: GraphPalette = {
  labelBg: '#07121c',
  compVerifiedBg: '#102831',
  compVerifiedBorder: '#34d399',
  compVerifiedText: '#dcfdf3',
  netVerifiedBg: '#0d7a67',
  netVerifiedBorder: '#6ee7b7',
  netVerifiedText: '#f0fdfa',
  compNearBg: '#0f2234',
  compNearText: '#dbeafe',
  netNearBg: '#0b5e7a',
  netNearText: '#ecfeff',
  compDiffBg: '#3a2a10',
  compDiffText: '#fef3c7',
  netDiffBg: '#b45309',
  netDiffText: '#fffbeb',
  fixHint: '#c084fc',
  edgeVerified: '#3aa89c',
  edgeVerifiedLabel: '#93e4d9',
  compDivergentBg: '#351520',
  compDivergentBorder: '#fb7185',
  compDivergentText: '#ffe4e6',
  netDivergentBg: '#a31d3a',
  netDivergentBorder: '#fbbf24',
  netDivergentText: '#fff7ed',
  edgeDivergent: '#fb7185',
  edgeDivergentLabel: '#fecdd3',
  compContextBg: '#14212d',
  compContextBorder: '#5a748a',
  compContextText: '#a8bccd',
  netContextBg: '#1d2d3c',
  netContextBorder: '#6a859a',
  netContextText: '#c0d1df',
  edgeContext: '#5f7a90',
  edgeContextLabel: '#9ab0c2',
  edgeBase: '#335066',
  inspected: '#38bdf8',
  counterpart: '#fbbf24',
  shadow: '#000000',
};

const LIGHT: GraphPalette = {
  labelBg: '#ffffff',
  compVerifiedBg: '#edfdf5',
  compVerifiedBorder: '#0f8a5f',
  compVerifiedText: '#064e3b',
  netVerifiedBg: '#0f8a6a',
  netVerifiedBorder: '#065f46',
  netVerifiedText: '#ffffff',
  compNearBg: '#eff6ff',
  compNearText: '#1e3a8a',
  netNearBg: '#0e7490',
  netNearText: '#ffffff',
  compDiffBg: '#fffbeb',
  compDiffText: '#78350f',
  netDiffBg: '#b45309',
  netDiffText: '#ffffff',
  fixHint: '#7c3aed',
  edgeVerified: '#0f8a6a',
  edgeVerifiedLabel: '#0b6b58',
  compDivergentBg: '#fff1f2',
  compDivergentBorder: '#e11d48',
  compDivergentText: '#881337',
  netDivergentBg: '#e11d48',
  netDivergentBorder: '#d97706',
  netDivergentText: '#fff7ed',
  edgeDivergent: '#e11d48',
  edgeDivergentLabel: '#9f1239',
  compContextBg: '#f1f5f9',
  compContextBorder: '#94a3b8',
  compContextText: '#475569',
  netContextBg: '#e2e8f0',
  netContextBorder: '#63788c',
  netContextText: '#475569',
  edgeContext: '#94a3b8',
  edgeContextLabel: '#64748b',
  edgeBase: '#94a3b8',
  inspected: '#0284c7',
  counterpart: '#d97706',
  shadow: '#334155',
};

// Cytoscape only accepts word characters, spaces, double quotes and commas in
// font-family values, so single-quoted font names are intentionally avoided.
const MONO = '"JetBrains Mono", "Cascadia Code", Consolas, "Liberation Mono", monospace';

export function graphStyles(theme: Theme): StylesheetJson {
  const p = theme === 'dark' ? DARK : LIGHT;
  const styles: Array<Record<string, unknown>> = [
    {
      selector: 'node',
      style: {
        'font-family': MONO,
        'font-size': 10,
        'font-weight': 600,
        'text-wrap': 'wrap',
        'text-max-width': '112px',
        'text-valign': 'center',
        'text-halign': 'center',
        'line-height': 1.15,
        'background-opacity': 1,
        'border-width': 2.8,
        'border-style': 'solid',
        'underlay-color': p.shadow,
        'underlay-opacity': 0,
        'underlay-padding': 5,
        label: 'data(label)',
        color: p.compContextText,
        'background-color': p.compContextBg,
        'border-color': 'data(accent)',
        'background-image': 'data(pip)',
        'background-fit': 'none',
        'background-width': 18,
        'background-height': 18,
        'background-position-x': '100%',
        'background-position-y': '0%',
        'background-offset-x': -3,
        'background-offset-y': 3,
        'background-clip': 'none',
        'background-image-containment': 'over',
        'background-image-opacity': 1,
      },
    },
    {
      selector: 'node.component',
      style: {
        shape: 'round-rectangle',
        width: 132,
        height: 54,
        padding: '6px',
      },
    },
    {
      selector: 'node.net',
      style: {
        shape: 'ellipse',
        width: 48,
        height: 48,
        'font-size': 8.5,
        'font-weight': 600,
        'text-max-width': '40px',
        'text-wrap': 'ellipsis',
      },
    },
    {
      selector: 'node.status-verified',
      style: {
        'background-color': p.compVerifiedBg,
        color: p.compVerifiedText,
        'underlay-color': 'data(accent)',
        'underlay-opacity': 0.18,
      },
    },
    {
      selector: 'node.net.status-verified',
      style: {
        'background-color': p.netVerifiedBg,
        color: p.netVerifiedText,
        'underlay-color': 'data(accent)',
        'underlay-opacity': 0.26,
      },
    },
    {
      selector: 'node.status-near',
      style: {
        'background-color': p.compNearBg,
        color: p.compNearText,
        'underlay-color': 'data(accent)',
        'underlay-opacity': 0.16,
      },
    },
    {
      selector: 'node.net.status-near',
      style: {
        'background-color': p.netNearBg,
        color: p.netNearText,
        'underlay-color': 'data(accent)',
        'underlay-opacity': 0.24,
      },
    },
    {
      selector: 'node.status-diff',
      style: {
        'background-color': p.compDiffBg,
        color: p.compDiffText,
        'underlay-color': p.counterpart,
        'underlay-opacity': 0.3,
      },
    },
    {
      selector: 'node.net.status-diff',
      style: {
        'background-color': p.netDiffBg,
        color: p.netDiffText,
        'underlay-color': p.counterpart,
        'underlay-opacity': 0.34,
      },
    },
    {
      selector: 'node.status-divergent',
      style: {
        'background-color': p.compDivergentBg,
        color: p.compDivergentText,
        'underlay-color': p.compDivergentBorder,
        'underlay-opacity': 0.18,
      },
    },
    {
      selector: 'node.net.status-divergent',
      style: {
        'background-color': p.netDivergentBg,
        color: p.netDivergentText,
        'underlay-color': p.netDivergentBorder,
        'underlay-opacity': 0.26,
      },
    },
    {
      selector: 'node.status-context',
      style: {
        'background-color': p.compContextBg,
        color: p.compContextText,
        'border-style': 'dashed',
        'underlay-opacity': 0.05,
      },
    },
    {
      selector: 'node.net.status-context',
      style: {
        'background-color': p.netContextBg,
        color: p.netContextText,
        'border-style': 'dashed',
      },
    },
    {
      selector: 'node.fix-hint',
      style: {
        'border-width': 4.2,
        'border-style': 'dashed',
        'border-color': p.fixHint,
        'underlay-color': p.fixHint,
        'underlay-opacity': 0.42,
        'underlay-padding': 7,
        'z-index': 25,
      },
    },
    {
      selector: 'edge',
      style: {
        width: 1.8,
        'line-color': 'data(accent)',
        'line-style': 'solid',
        'curve-style': 'straight',
        opacity: 0.9,
        label: '',
        'font-family': MONO,
        'font-size': 8.2,
        'font-weight': 600,
        color: 'data(accent)',
        'text-rotation': 'none',
        'text-margin-y': -6,
        'text-background-color': p.labelBg,
        'text-background-opacity': 0.92,
        'text-background-padding': '2px',
        'text-border-opacity': 0,
        'overlay-opacity': 0,
      },
    },
    {
      selector: 'edge.status-verified',
      style: {
        'text-background-color': p.labelBg,
        opacity: 0.95,
      },
    },
    {
      selector: 'edge.status-near',
      style: {
        width: 1.9,
        opacity: 0.78,
        'text-background-color': p.labelBg,
      },
    },
    {
      selector: 'edge.status-diff',
      style: {
        width: 3.2,
        'line-style': 'dashed',
        opacity: 1,
        'text-background-color': p.labelBg,
      },
    },
    {
      selector: 'edge.status-context',
      style: {
        'line-style': 'dashed',
        opacity: 0.64,
      },
    },
    // Interactive highlight classes come last so they win over status styles.
    {
      selector: 'node.label-hidden',
      style: {
        label: '',
      },
    },
    {
      selector: 'node.related',
      style: {
        label: 'data(label)',
        'underlay-color': 'data(accent)',
        'underlay-opacity': 0.3,
        'underlay-padding': 5,
      },
    },
    {
      selector: 'node.dim',
      style: {
        opacity: 0.58,
      },
    },
    {
      selector: 'edge.dim',
      style: {
        opacity: 0.25,
      },
    },
    {
      selector: 'node.inspected',
      style: {
        label: 'data(label)',
        'border-width': 4.4,
        'border-style': 'solid',
        'underlay-color': p.inspected,
        'underlay-opacity': 0.5,
        'underlay-padding': 7,
        'z-index': 30,
      },
    },
    {
      selector: 'node.counterpart',
      style: {
        label: 'data(label)',
        'border-width': 4.4,
        'border-style': 'solid',
        'underlay-color': p.counterpart,
        'underlay-opacity': 0.5,
        'underlay-padding': 7,
        'z-index': 30,
      },
    },
    {
      selector: 'edge.trace',
      style: {
        label: 'data(label)',
        width: 2.8,
        opacity: 1,
        'z-index': 20,
      },
    },
  ];
  return styles as unknown as StylesheetJson;
}
