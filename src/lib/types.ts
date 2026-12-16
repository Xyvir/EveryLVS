export const CANONICAL_SCHEMA = 'everylvs.canonical/1' as const;

export type CanonicalSchema = typeof CANONICAL_SCHEMA;

export interface PinAttachment {
  componentId: string;
  pin: string;
  pinGroup: string;
}

export interface ComponentNode {
  id: string;
  rawRef: string;
  type: string;
  value?: string;
  pinGroups: Record<string, string>;
  lineRefs: number[];
}

export interface NetNode {
  id: string;
  rawLabel?: string;
  attachments: PinAttachment[];
  lineRefs: number[];
}

/**
 * The canonical intermediate representation (CIR).
 * Components and anonymous nets form the two sides of a bipartite multigraph.
 */
export interface CanonicalNetlist {
  schema: CanonicalSchema;
  components: ComponentNode[];
  nets: NetNode[];
}

export type Severity = 'error' | 'warning' | 'info';

export interface Diagnostic {
  severity: Severity;
  line?: number;
  message: string;
}

export interface ParseStats {
  totalLines: number;
  parsedLines: number;
  skippedLines: number;
  warnings: number;
  errors: number;
}

export interface ParseResult {
  netlist: CanonicalNetlist;
  diagnostics: Diagnostic[];
  stats: ParseStats;
}

export interface MatchOptions {
  /** Strip raw net labels before matching. Identity comes from connectivity only. */
  ignoreNetNames: boolean;
  /** Ignore raw reference designators (e.g. R1 may match R7). */
  ignoreRefDesignators: boolean;
  /** Treat pins of R, C, L, FB and FUSE as one interchangeable class. */
  passiveSymmetry: boolean;
  /** Check whether the Target embeds in the Source instead of a 1:1 bijection. */
  subgraphMode: boolean;
}

export const DEFAULT_OPTIONS: MatchOptions = {
  ignoreNetNames: true,
  ignoreRefDesignators: true,
  passiveSymmetry: true,
  subgraphMode: false,
};

/** Two-terminal non-polarized families with interchangeable pins. */
export const PASSIVE_TYPES: ReadonlySet<string> = new Set([
  'resistor',
  'capacitor',
  'inductor',
  'ferrite_bead',
  'fuse',
]);
