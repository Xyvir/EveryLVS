import {
  CANONICAL_SCHEMA,
  type CanonicalNetlist,
  type ComponentNode,
  type Diagnostic,
  type NetNode,
  type ParseResult,
  type Severity,
} from './types';
import {
  canonicalPinGroup,
  getPrefixType,
  inferType,
  inferTypeFromValue,
  isValidPin,
  normalizePin,
  normalizeRefKey,
  normalizeTypeToken,
  normalizeValueKey,
} from './model';
import { isSharedPackagePin } from './normalize';

/* ------------------------------------------------------------------ */
/* Internal parser types                                               */
/* ------------------------------------------------------------------ */

interface Endpoint {
  ref: string;
  pin: string;
  value?: string;
  explicitType?: string;
}

interface ComponentBuilder {
  key: string;
  rawRef: string;
  order: number;
  value?: string;
  valueLine?: number;
  explicitType?: string;
  explicitTypeLine?: number;
  pins: Map<string, { pin: string; order: number }>;
  lineRefs: Set<number>;
}

interface TerminalRecord {
  key: string;
  compKey: string;
  pin: string;
  order: number;
  lines: Set<number>;
}

interface LabelAnchor {
  itemKey: string;
  display: string;
  norm: string;
  line: number;
  order: number;
}

type Delimiter = ',' | '\t' | '|';

interface TableColumns {
  kind: 'compPin' | 'endpoints';
  fromIndex: number;
  toIndex: number;
  fromPin: number | null;
  toPin: number | null;
  fromValue: number | null;
  toValue: number | null;
  fromType: number | null;
  toType: number | null;
  netHint: number | null;
}

interface ActiveTable {
  delimiter: Delimiter;
  columns: TableColumns;
  rawHeader: string[];
}

type HeaderField =
  | 'fromComp'
  | 'fromPin'
  | 'toComp'
  | 'toPin'
  | 'fromEndpoint'
  | 'toEndpoint'
  | 'fromValue'
  | 'toValue'
  | 'fromType'
  | 'toType'
  | 'netHint'
  | 'ignore';

/* ------------------------------------------------------------------ */
/* Small text helpers                                                  */
/* ------------------------------------------------------------------ */

function stripOuterQuotes(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return trimmed.slice(1, -1).trim();
    }
  }
  return trimmed;
}

function truncate(value: string, max = 64): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

/* ------------------------------------------------------------------ */
/* Endpoint splitter                                                   */
/* ------------------------------------------------------------------ */

function makeEndpoint(ref: string, pinRaw: string, value?: string): Endpoint | null {
  const pin = normalizePin(pinRaw);
  if (!ref || !isValidPin(pin)) return null;
  const trimmedValue = value?.trim();
  return {
    ref: ref.trim(),
    pin,
    ...(trimmedValue ? { value: trimmedValue } : {}),
  };
}

/**
 * Parse one component-pin token.
 * Accepted: U1.3, U1:3, U1-3, J2[5], J2[5] with a value annotation
 * R7(10k)-2, R7(10k).2, R7(10k):2, R7-2(10k), U2(OPAMP):IN+.
 */
export function parseEndpointToken(raw: string): Endpoint | null {
  let s = raw.trim();
  if (!s) return null;
  // Strip trailing punctuation common in comma/pipe-separated prose.
  s = s.replace(/[;,]+$/, '').trim();
  s = stripOuterQuotes(s);
  if (!s || /\s/.test(s)) return null;

  // Bracket pin forms: REF[5], REF(value)[5].
  let match = s.match(/^([A-Za-z][A-Za-z0-9_]*)\(([^()]*)\)\[([^[\]]+)\]$/);
  if (match) return makeEndpoint(match[1], match[3], match[2]);

  match = s.match(/^([A-Za-z][A-Za-z0-9_]*)\[([^[\]]+)\]$/);
  if (match) return makeEndpoint(match[1], match[2]);

  // General forms with a delimiter and optional value annotation before/after.
  match = s.match(/^([A-Za-z][A-Za-z0-9_]*)(?:\(([^()]*)\))?([.:-])([^\s()]+?)(?:\(([^()]*)\))?$/);
  if (match) {
    const value = match[2] ?? match[5];
    return makeEndpoint(match[1], match[4], value);
  }

  // Delimiter form with a value annotation only and a named pin containing
  // nothing special: already covered above. A ref with no pin is not an endpoint.
  return null;
}

/** Parse either a compact endpoint or a prose endpoint such as "U1 pin 3". */
export function parseFlexibleEndpoint(raw: string): Endpoint | null {
  const s = raw.trim();
  if (!s) return null;
  const direct = parseEndpointToken(s);
  if (direct) return direct;
  const match = s.match(
    /^([A-Za-z][A-Za-z0-9_]*)\s+(?:pin|terminal|term|port|contact)\s+([A-Za-z0-9][A-Za-z0-9+\-_/]*)$/i,
  );
  if (match) return makeEndpoint(match[1], match[2]);
  return null;
}

/** Parse a reference cell that may carry a value annotation: R7 or R7(10k). */
interface RefCellInfo {
  ref: string;
  value?: string;
  embeddedPin?: string;
}

function parseRefCell(raw: string): RefCellInfo | null {
  const s = stripOuterQuotes(raw);
  if (!s || /\s/.test(s)) return null;
  const embedded = parseEndpointToken(s);
  if (embedded) {
    return {
      ref: embedded.ref,
      ...(embedded.value ? { value: embedded.value } : {}),
      embeddedPin: embedded.pin,
    };
  }
  const match = s.match(/^([A-Za-z][A-Za-z0-9_]*)(?:\(([^()]*)\))?$/);
  if (!match) return null;
  const value = match[2]?.trim();
  return { ref: match[1], ...(value ? { value } : {}) };
}

function parseEndpointFromCells(
  compCell: string,
  pinCell: string,
  valueCell: string,
  typeCell: string,
): Endpoint | null {
  const compInfo = parseRefCell(compCell);
  if (!compInfo) return null;
  const pinRaw = stripOuterQuotes(pinCell) || compInfo.embeddedPin || '';
  if (!pinRaw) return null;
  const pin = normalizePin(pinRaw);
  if (!isValidPin(pin)) return null;
  const value = stripOuterQuotes(valueCell) || compInfo.value;
  const explicitType = stripOuterQuotes(typeCell) || undefined;
  return {
    ref: compInfo.ref,
    pin,
    ...(value ? { value } : {}),
    ...(explicitType ? { explicitType } : {}),
  };
}

/* ------------------------------------------------------------------ */
/* Table headers and delimited rows                                    */
/* ------------------------------------------------------------------ */

const HEADER_ALIASES: Record<Exclude<HeaderField, 'ignore'>, string[]> = {
  fromComp: [
    'fromcomp', 'fromcomponent', 'fromref', 'fromreference', 'fromdesignator', 'fromdevice', 'frompart',
    'fromsymbol', 'fromdes', 'sourcecomp', 'sourcecomponent', 'sourceref', 'sourcedevice', 'srccomp',
    'srcref', 'compfrom', 'reffrom', 'comp1', 'ref1', 'component1', 'reference1', 'device1', 'part1',
    'startcomp', 'startref', 'fromcomponentref',
  ],
  fromPin: [
    'frompin', 'fromterminal', 'fromterm', 'fromport', 'frompinno', 'frompinnum', 'frompinnumber',
    'frompinid', 'fromterminalno', 'fromterminalnumber', 'fromterminalid', 'fromcontact', 'fromcontactpin',
    'frompole', 'pinfrom', 'pin1', 'term1', 'terminal1', 'contact1',
  ],
  toComp: [
    'tocomp', 'tocomponent', 'toref', 'toreference', 'todesignator', 'todevice', 'topart', 'tosymbol',
    'todes', 'destcomp', 'destinationcomp', 'destref', 'destinationref', 'destdevice', 'destinationdevice',
    'targetcomp', 'targetref', 'targetcomponent', 'comp2', 'ref2', 'component2', 'reference2', 'device2',
    'part2', 'endcomp', 'endref', 'tocomponentref',
  ],
  toPin: [
    'topin', 'toterminal', 'toterm', 'toport', 'topinno', 'topinnum', 'topinnumber', 'topinid',
    'toterminalno', 'toterminalnumber', 'toterminalid', 'tocontact', 'tocontactpin', 'topole', 'pinto',
    'pin2', 'term2', 'terminal2', 'contact2',
  ],
  fromEndpoint: [
    'from', 'fromendpoint', 'fromnode', 'fromconnection', 'frompoint', 'source', 'src', 'sourceendpoint',
    'sourcepoint', 'fromwire', 'fromsignal', 'start', 'fromside',
  ],
  toEndpoint: [
    'to', 'toendpoint', 'tonode', 'toconnection', 'topoint', 'target', 'dest', 'destination',
    'targetendpoint', 'destinationendpoint', 'towire', 'tosignal', 'end', 'toside',
  ],
  fromValue: ['fromvalue', 'fromval', 'valuefrom', 'valfrom', 'value1', 'val1', 'fromrating', 'fromspec'],
  toValue: ['tovalue', 'toval', 'valueto', 'valto', 'value2', 'val2', 'torating', 'tospec'],
  fromType: ['fromtype', 'typefrom', 'type1', 'fromkind', 'kind1', 'fromcategory'],
  toType: ['totype', 'typeto', 'type2', 'tokind', 'kind2', 'tocategory'],
  netHint: [
    'signal', 'signalname', 'net', 'netname', 'netlabel', 'wirename', 'wirelabel', 'label', 'circuit',
    'function', 'wirefunction', 'connectionname',
  ],
};

const IGNORED_HEADER_WORDS = new Set([
  'wireid', 'wire', 'wireno', 'wirenumber', 'cable', 'core', 'coreid', 'id', 'no', 'row', 'line', 'item',
  'checked', 'check', 'note', 'notes', 'remark', 'remarks', 'comment', 'comments', 'torque', 'color',
  'colour', 'length', 'size', 'area', 'qty', 'quantity', 'ok', 'status', 'test', 'result',
]);

const HEADER_LOOKUP = new Map<string, HeaderField>();
for (const [field, aliases] of Object.entries(HEADER_ALIASES) as Array<[Exclude<HeaderField, 'ignore'>, string[]]>) {
  for (const alias of aliases) HEADER_LOOKUP.set(alias, field);
}

function normalizeHeaderCell(cell: string): string {
  return cell.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function classifyHeaderCell(cell: string): HeaderField | null {
  const norm = normalizeHeaderCell(cell);
  if (!norm) return null;
  const field = HEADER_LOOKUP.get(norm);
  if (field) return field;
  if (IGNORED_HEADER_WORDS.has(norm)) return 'ignore';
  return null;
}

function pickDelimiter(line: string): Delimiter | null {
  if (line.includes('\t')) return '\t';
  const pipes = (line.match(/\|/g) ?? []).length;
  const commas = (line.match(/,/g) ?? []).length;
  if (pipes === 0 && commas === 0) return null;
  return pipes >= commas ? '|' : ',';
}

function splitDelimited(line: string, delimiter: Delimiter): string[] {
  const out: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      out.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  out.push(current.trim());
  return out;
}

interface HeaderAnalysis {
  isHeader: boolean;
  columns: TableColumns | null;
  rawNames: string[];
}

function analyzeHeaderCells(cells: string[]): HeaderAnalysis {
  const nonEmpty = cells.filter((c) => c.trim() !== '');
  const fields = cells.map((c) => classifyHeaderCell(c));
  const known = fields.filter((f) => f !== null).length;
  if (nonEmpty.length < 2 || known < 2) {
    return { isHeader: false, columns: null, rawNames: cells };
  }
  const ratioOk = known >= Math.ceil(nonEmpty.length * 0.5);
  if (!ratioOk) return { isHeader: false, columns: null, rawNames: cells };

  const idx = (field: HeaderField): number => fields.indexOf(field);
  const fromComp = idx('fromComp');
  const fromPin = idx('fromPin');
  const toComp = idx('toComp');
  const toPin = idx('toPin');
  const fromEndpoint = idx('fromEndpoint');
  const toEndpoint = idx('toEndpoint');
  const fromValue = idx('fromValue');
  const toValue = idx('toValue');
  const fromType = idx('fromType');
  const toType = idx('toType');
  const netHint = idx('netHint');
  const opt = (value: number): number | null => (value >= 0 ? value : null);

  let columns: TableColumns | null = null;
  if (fromComp >= 0 && toComp >= 0) {
    columns = {
      kind: 'compPin',
      fromIndex: fromComp,
      toIndex: toComp,
      fromPin: opt(fromPin),
      toPin: opt(toPin),
      fromValue: opt(fromValue),
      toValue: opt(toValue),
      fromType: opt(fromType),
      toType: opt(toType),
      netHint: opt(netHint),
    };
  } else if (fromEndpoint >= 0 && toEndpoint >= 0) {
    columns = {
      kind: 'endpoints',
      fromIndex: fromEndpoint,
      toIndex: toEndpoint,
      fromPin: null,
      toPin: null,
      fromValue: null,
      toValue: null,
      fromType: null,
      toType: null,
      netHint: opt(netHint),
    };
  } else if (fromPin >= 0 && toPin >= 0) {
    // Headers such as "From Terminal | To Terminal" carry full endpoints.
    columns = {
      kind: 'endpoints',
      fromIndex: fromPin,
      toIndex: toPin,
      fromPin: null,
      toPin: null,
      fromValue: null,
      toValue: null,
      fromType: null,
      toType: null,
      netHint: opt(netHint),
    };
  }

  return { isHeader: columns !== null, columns, rawNames: cells };
}

function delimiterName(delimiter: Delimiter): string {
  if (delimiter === '\t') return 'TSV';
  if (delimiter === '|') return 'pipe';
  return 'CSV';
}

function describeColumns(columns: TableColumns, rawHeader: string[], delimiter: Delimiter): string {
  const name = (index: number | null): string => {
    if (index === null) return '—';
    const raw = rawHeader[index]?.trim();
    return raw ? truncate(raw, 22) : `col ${index + 1}`;
  };
  if (columns.kind === 'endpoints') {
    return `${name(columns.fromIndex)} → ${name(columns.toIndex)} (${delimiterName(delimiter)})`;
  }
  const from = columns.fromPin === null ? name(columns.fromIndex) : `${name(columns.fromIndex)}/${name(columns.fromPin)}`;
  const to = columns.toPin === null ? name(columns.toIndex) : `${name(columns.toIndex)}/${name(columns.toPin)}`;
  return `${from} → ${to} (${delimiterName(delimiter)})`;
}

interface ParsedRow {
  endpoints: Endpoint[];
  hint?: string;
}

function parseRowWithColumns(cells: string[], columns: TableColumns): ParsedRow | null {
  const cell = (index: number | null): string => {
    if (index === null || index < 0 || index >= cells.length) return '';
    return cells[index].trim();
  };
  let from: Endpoint | null;
  let to: Endpoint | null;
  if (columns.kind === 'endpoints') {
    from = parseFlexibleEndpoint(stripOuterQuotes(cell(columns.fromIndex)));
    to = parseFlexibleEndpoint(stripOuterQuotes(cell(columns.toIndex)));
  } else {
    from = parseEndpointFromCells(cell(columns.fromIndex), cell(columns.fromPin), cell(columns.fromValue), cell(columns.fromType));
    to = parseEndpointFromCells(cell(columns.toIndex), cell(columns.toPin), cell(columns.toValue), cell(columns.toType));
  }
  if (!from || !to) return null;
  const hint = stripOuterQuotes(cell(columns.netHint)) || undefined;
  return { endpoints: [from, to], ...(hint ? { hint } : {}) };
}

function inferRowFromCells(cells: string[]): ParsedRow | null {
  const nonEmpty = cells.filter((c) => c.trim() !== '');
  if (nonEmpty.length < 2) return null;

  // Case 1: every non-empty cell is a complete endpoint (From | To | ...).
  const parsedNonEmpty = nonEmpty.map((c) => parseEndpointToken(c));
  if (parsedNonEmpty.every((e): e is Endpoint => e !== null)) {
    return { endpoints: parsedNonEmpty };
  }

  // Case 2: some cells are complete endpoints (after an optional wire ID / note).
  const endpointCells = cells.map((c) => parseEndpointToken(c));
  const endpointIndices = endpointCells.map((e, i) => (e ? i : -1)).filter((i) => i >= 0);
  if (endpointIndices.length >= 2) {
    return { endpoints: endpointIndices.map((i) => endpointCells[i] as Endpoint) };
  }

  // Case 3: adjacent [Comp, Pin, Comp, Pin] groups, optionally preceded by a wire ID.
  for (let i = 0; i + 3 < cells.length; i += 1) {
    const compA = parseRefCell(cells[i]);
    const compB = parseRefCell(cells[i + 2]);
    if (!compA || !compB || !/\d/.test(compA.ref) || !/\d/.test(compB.ref)) continue;
    const pinA = stripOuterQuotes(cells[i + 1]);
    const pinB = stripOuterQuotes(cells[i + 3]);
    if (!pinA || !pinB || /\s/.test(pinA) || /\s/.test(pinB)) continue;
    const from = parseEndpointFromCells(cells[i], pinA, '', '');
    const to = parseEndpointFromCells(cells[i + 2], pinB, '', '');
    if (from && to) return { endpoints: [from, to] };
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Arrow and net-centric line detection                                */
/* ------------------------------------------------------------------ */

const ARROW_SPLIT = /\s*(?:->|=>|→|⟶)\s*|\s+\bto\b\s+/i;
const ARROW_TEST = /(?:->|=>|→|⟶)|\s+\bto\b\s+/i;

function hasArrow(line: string): boolean {
  return ARROW_TEST.test(line);
}

function splitArrowSegments(line: string): string[] {
  return line.split(ARROW_SPLIT).map((s) => s.trim()).filter(Boolean);
}

const ARROW_HEADER_WORDS = new Set([
  'from', 'to', 'source', 'src', 'target', 'dest', 'destination', 'pin', 'pins', 'comp', 'component',
  'node', 'net', 'frompin', 'topin', 'fromterminal', 'toterminal', 'fromcomp', 'tocomp', 'fromref', 'toref',
  'fromendpoint', 'toendpoint',
]);

function looksLikeArrowHeader(line: string): boolean {
  if (!hasArrow(line)) return false;
  const segments = splitArrowSegments(line);
  if (segments.length < 2) return false;
  return segments.every((segment) => {
    const norm = normalizeHeaderCell(segment);
    return ARROW_HEADER_WORDS.has(norm) || classifyHeaderCell(segment) !== null;
  });
}

interface ArrowLine {
  endpoints: Endpoint[];
  label?: string;
}

function tryParseArrowLine(line: string): ArrowLine | null {
  if (!hasArrow(line)) return null;
  const segments = splitArrowSegments(line);
  if (segments.length < 2) return null;
  const parsed: Array<Endpoint | null> = segments.map((segment) => parseFlexibleEndpoint(segment));
  let label: string | undefined;

  if (parsed.some((endpoint) => endpoint === null)) {
    // "VIN: TB1-04 -> R1-1": a net label may prefix the first endpoint.
    const prefix = segments[0].match(/^([A-Za-z0-9_$+\-./#]+)\s*:\s*(.+)$/);
    if (prefix) {
      const first = parseFlexibleEndpoint(prefix[2]);
      if (first) {
        parsed[0] = first;
        label = prefix[1];
      }
    }
  }
  if (parsed.some((endpoint) => endpoint === null)) return null;
  return {
    ...(label ? { label } : {}),
    endpoints: parsed as Endpoint[],
  };
}

interface NetCentricLine {
  label: string;
  endpoints: Endpoint[];
}

function tryParseNetCentric(line: string): NetCentricLine | null {
  const match = line.match(/^([A-Za-z0-9_$+\-./#]+)\s*([:=])\s*(.+)$/);
  if (!match) return null;
  const rest = match[3].trim();
  if (!rest) return null;
  const parts = rest.split(/[\s,;]+/).filter(Boolean);
  if (parts.length === 0) return null;
  const endpoints: Endpoint[] = [];
  for (const rawPart of parts) {
    const part = rawPart.replace(/^["'`]+|["'`]+$/g, '').replace(/[;,]+$/, '');
    const endpoint = parseEndpointToken(part);
    if (!endpoint) return null;
    endpoints.push(endpoint);
  }
  return { label: match[1], endpoints };
}

/* ------------------------------------------------------------------ */
/* Bracketed net rows: [C4.1, R3.2, U1A.3OUT]                         */
/* ------------------------------------------------------------------ */

/**
 * DIY Circuit Creator can export one net per bracket row. Every listed
 * endpoint belongs to that net, so the row is unioned like a net-centric
 * line. This runs before table inference so commas inside brackets are not
 * mistaken for a CSV row.
 */
function tryParseBracketNetLine(line: string): Endpoint[] | null {
  const commentIndex = line.indexOf(';');
  const effective = (commentIndex >= 0 ? line.slice(0, commentIndex) : line).trim();
  const match = effective.match(/^\[\s*(.*?)\s*\]\s*,?$/);
  if (!match) return null;
  const body = match[1].trim();
  if (!body) return null;
  const parts = body.split(/[\s,]+/).filter(Boolean);
  if (parts.length === 0) return null;
  const endpoints: Endpoint[] = [];
  for (const part of parts) {
    const endpoint = parseEndpointToken(part);
    if (!endpoint) return null;
    endpoints.push(endpoint);
  }
  return endpoints;
}

/* ------------------------------------------------------------------ */
/* SPICE-style element lines                                           */
/* ------------------------------------------------------------------ */

const TWO_TERMINAL_SPICE_TYPES: ReadonlySet<string> = new Set([
  'resistor', 'capacitor', 'inductor', 'ferrite_bead', 'fuse', 'diode', 'led', 'voltage_source',
  'current_source', 'battery', 'lamp', 'crystal', 'motor', 'transformer', 'generator', 'switch',
]);

const IC_MODEL_TOKEN = /^(?:OPAMP|OP_AMP|COMPARATOR|REGULATOR|LDO|ADC|DAC|MCU|LOGIC|TIMER|VREF|EEPROM|FLASH|SRAM|DRIVER|GATE|BUFFER|INVERTER|MUX|SHIFTER|SENSOR|AMP|INAMP|PGA|PLL|DDS|CAN|RS485|UART|SPI|I2C|USB_HUB|ETHERNET|PHY|POWER_SWITCH|LOAD_SWITCH)$/i;
// Part-number models such as LF347, LM358, NE555 or 74HC00.
const IC_PART_TOKEN = /^(?:[A-Z]{2,}[0-9][A-Z0-9-]*|[0-9]+[A-Z]{2,}[0-9]*[A-Z0-9-]*)$/i;

interface SpiceLine {
  ref: string;
  nets: string[];
  value?: string;
}

function parseSpiceLine(line: string): SpiceLine | null {
  // SPICE inline comments start with a semicolon (DIY Circuit Creator adds
  // part descriptions this way). Keep the element tokens before it.
  const commentIndex = line.indexOf(';');
  const effective = (commentIndex >= 0 ? line.slice(0, commentIndex) : line).trim();
  const tokens = effective.split(/\s+/).filter(Boolean);
  if (tokens.length < 3) return null;
  const ref = tokens[0];
  // Requiring a digit keeps ordinary prose ("Layout notes ...") from looking
  // like a component. Real SPICE designators are almost always numbered.
  if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(ref) || !/\d/.test(ref)) return null;
  const rest = tokens.slice(1);
  const prefix = ref.match(/^([A-Za-z]+)/)?.[1]?.toUpperCase() ?? '';
  const prefixType = getPrefixType(ref);
  const isSubcircuit = prefix === 'X' || prefix.startsWith('XOP') || prefix.startsWith('XU');

  let nets: string[];
  let value: string | undefined;

  if (isSubcircuit) {
    // X1 net1 ... netN MODEL — pins are numbered 1..N in the order listed.
    if (rest.length < 2) return null;
    value = rest[rest.length - 1];
    nets = rest.slice(0, -1);
  } else if (prefixType === 'transistor') {
    if (rest.length >= 4) {
      value = rest[rest.length - 1];
      nets = rest.slice(0, -1);
    } else {
      nets = [...rest];
    }
  } else if (prefixType === 'voltage_source' || prefixType === 'current_source') {
    // Source values can be multi-token, e.g. SIN( 0 1 50 0 0 0 ) or DC 5.
    if (rest.length >= 2) {
      nets = rest.slice(0, 2);
      const valueTokens = rest.slice(2);
      if (valueTokens.length > 0) value = valueTokens.join(' ');
    } else {
      nets = [...rest];
    }
  } else if (prefixType && TWO_TERMINAL_SPICE_TYPES.has(prefixType)) {
    if (rest.length >= 3) {
      value = rest[rest.length - 1];
      nets = rest.slice(0, -1);
    } else {
      nets = [...rest];
    }
  } else if (prefixType === 'connector' || prefixType === 'terminal_block' || prefixType === 'relay' ||
             prefixType === 'power_supply' || prefixType === 'resistor_network' || prefixType === 'test_point') {
    // Multi-pin devices without a subcircuit wrapper: every trailing token is a net.
    nets = [...rest];
  } else if (prefixType === 'ic') {
    const last = rest[rest.length - 1];
    if (rest.length >= 3 && (inferTypeFromValue(last) || IC_MODEL_TOKEN.test(last) || IC_PART_TOKEN.test(last))) {
      value = last;
      nets = rest.slice(0, -1);
    } else {
      nets = [...rest];
    }
  } else {
    const last = rest[rest.length - 1];
    if (rest.length >= 3 && inferTypeFromValue(last)) {
      value = last;
      nets = rest.slice(0, -1);
    } else {
      nets = [...rest];
    }
  }

  if (nets.length === 0) return null;
  if (nets.some((net) => /[=;,]/.test(net))) return null;
  return { ref, nets, ...(value ? { value } : {}) };
}

/* ------------------------------------------------------------------ */
/* Comments, narrative lines and header text                           */
/* ------------------------------------------------------------------ */

function stripComments(rawLine: string): string | null {
  const trimmed = rawLine.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('*') || trimmed.startsWith('//') || trimmed.startsWith('#') || trimmed.startsWith(';')) {
    return null;
  }
  let line = rawLine;
  // Inline // or # comments only when preceded by whitespace, so NET#1 survives.
  line = line.replace(/\s+\/\/.*$/, '');
  line = line.replace(/\s+#.*$/, '');
  return line.trim() || null;
}

function looksLikeNarrative(line: string): boolean {
  if (/[—–]/.test(line) && !/(->|=>|→|=|:)/.test(line)) return true;
  const low = line.toLowerCase();
  if (/^(?:wire|wiring|connection|connections|netlist|layout|schematic|panel|field|board|stripboard|schedule|table|title|revision|rev\b|bill of materials|bom\b|checkout|as-built|as built|notes?\b|description\b|component\s+type)/.test(low) &&
      !/(->|=>|→|=|:)/.test(line)) {
    return true;
  }
  return false;
}

/* ------------------------------------------------------------------ */
/* Main parser                                                         */
/* ------------------------------------------------------------------ */

export function parseNetlist(input: string): ParseResult {
  const text = input.replace(/^\uFEFF/, '');
  const rawLines = text.split(/\r?\n/);
  // Join SPICE continuation lines that start with '+' onto the previous line.
  const logicalLines: Array<{ text: string; lineNo: number }> = [];
  for (let i = 0; i < rawLines.length; i += 1) {
    const raw = rawLines[i];
    const trimmed = raw.trim();
    if (trimmed.startsWith('+')) {
      let target = logicalLines.length - 1;
      while (target >= 0 && logicalLines[target].text.trim() === '') target -= 1;
      if (target >= 0) {
        logicalLines[target].text += ` ${trimmed.slice(1).trim()}`;
      } else {
        logicalLines.push({ text: raw, lineNo: i + 1 });
      }
    } else {
      logicalLines.push({ text: raw, lineNo: i + 1 });
    }
  }
  const diagnostics: Diagnostic[] = [];
  const addDiag = (severity: Severity, message: string, line?: number): void => {
    diagnostics.push({ severity, ...(line !== undefined ? { line } : {}), message });
  };

  const components = new Map<string, ComponentBuilder>();
  const terminals = new Map<string, TerminalRecord>();
  const labelAnchors = new Map<string, LabelAnchor>();
  const hintsByTerminal = new Map<string, string[]>();

  // Disjoint-set forest over terminal and label items. A net is a component
  // of this forest; label items let named-net syntaxes merge across lines.
  const parent = new Map<string, string>();
  const ensureSet = (item: string): void => {
    if (!parent.has(item)) parent.set(item, item);
  };
  const findSet = (item: string): string => {
    ensureSet(item);
    let root = item;
    while (parent.get(root) !== root) root = parent.get(root) as string;
    let current = item;
    while (parent.get(current) !== root) {
      const next = parent.get(current) as string;
      parent.set(current, root);
      current = next;
    }
    return root;
  };
  const unionSet = (a: string, b: string): void => {
    const rootA = findSet(a);
    const rootB = findSet(b);
    if (rootA !== rootB) parent.set(rootA, rootB);
  };

  let componentOrder = 0;
  let terminalOrder = 0;
  let labelOrder = 0;
  let parsedLines = 0;
  let activeTable: ActiveTable | null = null;
  let skipSubcircuit = false;

  const touchComponent = (
    rawRef: string,
    line: number,
    info?: { value?: string; explicitType?: string },
  ): ComponentBuilder => {
    const displayRef = rawRef.trim();
    const key = normalizeRefKey(displayRef);
    let comp = components.get(key);
    if (!comp) {
      comp = {
        key,
        rawRef: displayRef,
        order: componentOrder,
        pins: new Map(),
        lineRefs: new Set(),
      };
      componentOrder += 1;
      components.set(key, comp);
    }
    comp.lineRefs.add(line);

    const value = info?.value?.trim();
    if (value) {
      if (comp.value === undefined) {
        comp.value = value;
        comp.valueLine = line;
      } else if (normalizeValueKey(comp.value, getPrefixType(comp.rawRef) ?? comp.explicitType) !== normalizeValueKey(value, getPrefixType(comp.rawRef) ?? comp.explicitType)) {
        addDiag(
          'warning',
          `${comp.rawRef}: value "${value}" conflicts with "${comp.value}" (line ${comp.valueLine ?? '?'}); keeping "${comp.value}".`,
          line,
        );
      }
    }

    const explicitType = info?.explicitType ? normalizeTypeToken(info.explicitType) : '';
    if (explicitType) {
      if (comp.explicitType === undefined) {
        comp.explicitType = explicitType;
        comp.explicitTypeLine = line;
      } else if (comp.explicitType !== explicitType) {
        addDiag(
          'warning',
          `${comp.rawRef}: explicit type "${explicitType}" conflicts with "${comp.explicitType}" (line ${comp.explicitTypeLine ?? '?'}); keeping "${comp.explicitType}".`,
          line,
        );
      }
    }
    return comp;
  };

  const touchTerminal = (comp: ComponentBuilder, pin: string, line: number): string => {
    const item = `T|${comp.key}|${pin}`;
    let terminal = terminals.get(item);
    if (!terminal) {
      terminal = {
        key: item,
        compKey: comp.key,
        pin,
        order: terminalOrder,
        lines: new Set(),
      };
      terminalOrder += 1;
      terminals.set(item, terminal);
    }
    terminal.lines.add(line);
    if (!comp.pins.has(pin)) comp.pins.set(pin, { pin, order: comp.pins.size });
    ensureSet(item);
    return item;
  };

  const attachEndpoint = (endpoint: Endpoint, line: number): string => {
    const comp = touchComponent(endpoint.ref, line, {
      value: endpoint.value,
      explicitType: endpoint.explicitType,
    });
    return touchTerminal(comp, endpoint.pin, line);
  };

  const getLabelItem = (label: string, line: number): string => {
    const display = label.trim();
    const norm = normalizeRefKey(display);
    const item = `L|${norm}`;
    if (!labelAnchors.has(item)) {
      labelAnchors.set(item, {
        itemKey: item,
        display,
        norm,
        line,
        order: labelOrder,
      });
      labelOrder += 1;
      ensureSet(item);
    }
    return item;
  };

  const addHint = (terminalItem: string, hint: string | undefined): void => {
    const cleaned = hint?.trim();
    if (!cleaned) return;
    const list = hintsByTerminal.get(terminalItem);
    if (list) list.push(cleaned);
    else hintsByTerminal.set(terminalItem, [cleaned]);
  };

  const processEndpoints = (
    endpoints: Endpoint[],
    line: number,
    options?: { label?: string; hint?: string },
  ): boolean => {
    if (endpoints.length === 0) return false;
    const terminalItems = endpoints.map((endpoint) => attachEndpoint(endpoint, line));
    // Every endpoint in a From-To chain, net-centric row or multi-hop wire row
    // is unioned together. Chained rows collapse transitively through the DSU.
    for (let i = 1; i < terminalItems.length; i += 1) unionSet(terminalItems[0], terminalItems[i]);
    if (options?.label) {
      const labelItem = getLabelItem(options.label, line);
      for (const item of terminalItems) unionSet(item, labelItem);
    }
    if (options?.hint) {
      for (const item of terminalItems) addHint(item, options.hint);
    }
    return true;
  };

  for (let index = 0; index < logicalLines.length; index += 1) {
    const rawLine = logicalLines[index].text;
    const lineNo = logicalLines[index].lineNo;
    const cleaned = stripComments(rawLine);
    if (cleaned === null) continue;

    // SPICE directives and subcircuit definitions are not top-level parts.
    if (skipSubcircuit) {
      if (/^\.ENDS\b/i.test(cleaned)) skipSubcircuit = false;
      continue;
    }
    if (/^\.SUBCKT\b/i.test(cleaned)) {
      skipSubcircuit = true;
      continue;
    }
    if (cleaned.startsWith('.')) continue;

    const delimiter = pickDelimiter(cleaned);
    const cells = delimiter ? splitDelimited(cleaned, delimiter) : null;

    // 1. Table headers (header text is consumed; wire headers arm a row parser).
    if (delimiter && cells) {
      const analysis = analyzeHeaderCells(cells);
      if (analysis.isHeader) {
        if (analysis.columns) {
          activeTable = { delimiter, columns: analysis.columns, rawHeader: cells };
          addDiag(
            'info',
            `Table header recognized — ${describeColumns(analysis.columns, cells, delimiter)}.`,
            lineNo,
          );
        } else {
          activeTable = null;
          addDiag('info', `Skipped a table header on line ${lineNo}.`, lineNo);
        }
        continue;
      }
    }
    if (looksLikeArrowHeader(cleaned)) {
      activeTable = null;
      continue;
    }

    // 2. Arrow / prose From-To lines, including multi-hop chains.
    const arrowLine = tryParseArrowLine(cleaned);
    if (arrowLine) {
      processEndpoints(arrowLine.endpoints, lineNo, arrowLine.label ? { label: arrowLine.label } : undefined);
      parsedLines += 1;
      activeTable = null;
      continue;
    }

    // 3. Net-centric lines: NET: U1.3, R4.1 or VCC = U1:8 U2:8.
    const netCentric = tryParseNetCentric(cleaned);
    if (netCentric) {
      processEndpoints(netCentric.endpoints, lineNo, { label: netCentric.label });
      parsedLines += 1;
      activeTable = null;
      continue;
    }

    // 3b. Bracketed net rows: [C4.1, R3.2] — one row is one net.
    const bracketNet = tryParseBracketNetLine(cleaned);
    if (bracketNet) {
      processEndpoints(bracketNet, lineNo);
      parsedLines += 1;
      activeTable = null;
      continue;
    }

    // 4. Rows of an armed table (CSV / TSV / pipe).
    if (activeTable && cleaned.includes(activeTable.delimiter)) {
      const rowCells = splitDelimited(cleaned, activeTable.delimiter);
      const row = parseRowWithColumns(rowCells, activeTable.columns);
      if (row) {
        processEndpoints(row.endpoints, lineNo, row.hint ? { hint: row.hint } : undefined);
        parsedLines += 1;
      } else {
        addDiag(
          'warning',
          `Row does not match the ${activeTable.rawHeader.length}-column table header — expected From and To component-pin cells.`,
          lineNo,
        );
      }
      continue;
    }

    // 5. Delimited row without a header. Infer endpoints or [Comp, Pin, Comp, Pin].
    if (delimiter && cells) {
      activeTable = null;
      const row = inferRowFromCells(cells);
      if (row) {
        processEndpoints(row.endpoints, lineNo, row.hint ? { hint: row.hint } : undefined);
        parsedLines += 1;
      } else {
        addDiag(
          'warning',
          `Ambiguous delimited row — no From-To endpoint pair found in "${truncate(cleaned)}".`,
          lineNo,
        );
      }
      continue;
    }

    // 6. Whitespace-separated endpoint chain: U1.3 R4.1 [C2.2 ...].
    const whitespaceTokens = cleaned.split(/\s+/).filter(Boolean);
    if (whitespaceTokens.length >= 2) {
      const parsedTokens = whitespaceTokens.map((token) => parseEndpointToken(token));
      if (parsedTokens.every((endpoint): endpoint is Endpoint => endpoint !== null)) {
        processEndpoints(parsedTokens, lineNo);
        parsedLines += 1;
        activeTable = null;
        continue;
      }
    }

    // 7. Titles and headers that are not wire tables.
    if (looksLikeNarrative(cleaned)) {
      activeTable = null;
      continue;
    }

    // 8. SPICE-style element lines.
    const spice = parseSpiceLine(cleaned);
    if (spice) {
      const comp = touchComponent(spice.ref, lineNo, { value: spice.value });
      spice.nets.forEach((netLabel, netIndex) => {
        const terminalItem = touchTerminal(comp, String(netIndex + 1), lineNo);
        const labelItem = getLabelItem(netLabel, lineNo);
        unionSet(terminalItem, labelItem);
      });
      const inferred = getPrefixType(spice.ref) ?? inferType(spice.ref, spice.value);
      if (TWO_TERMINAL_SPICE_TYPES.has(inferred) && spice.nets.length !== 2) {
        addDiag(
          'warning',
          `${spice.ref} looks like a two-terminal ${inferred}, but ${spice.nets.length} nets were found; pins 1–${spice.nets.length} were assigned in order.`,
          lineNo,
        );
      }
      parsedLines += 1;
      activeTable = null;
      continue;
    }

    // 9. A lone endpoint becomes a floating one-pin net (warned after assembly).
    const single = parseFlexibleEndpoint(cleaned);
    if (single) {
      const comp = touchComponent(single.ref, lineNo, {
        value: single.value,
        explicitType: single.explicitType,
      });
      touchTerminal(comp, single.pin, lineNo);
      parsedLines += 1;
      activeTable = null;
      continue;
    }

    // 10. Nothing matched.
    addDiag('warning', `Ambiguous line — could not infer syntax from "${truncate(cleaned)}".`, lineNo);
    activeTable = null;
  }

  /* ---------------- Canonical assembly ---------------- */

  const sortedComponents = [...components.values()].sort((a, b) => a.order - b.order);
  const compIdByKey = new Map<string, string>();
  const typeByCompKey = new Map<string, string>();
  const pinGroupByCompKey = new Map<string, Record<string, string>>();
  const componentNodes: ComponentNode[] = sortedComponents.map((comp, i) => {
    const id = `C${i + 1}`;
    const type = inferType(comp.rawRef, comp.value, comp.explicitType);
    const pinGroups: Record<string, string> = {};
    for (const pin of comp.pins.values()) {
      pinGroups[pin.pin] = canonicalPinGroup(type, pin.pin);
    }
    compIdByKey.set(comp.key, id);
    typeByCompKey.set(comp.key, type);
    pinGroupByCompKey.set(comp.key, pinGroups);
    return {
      id,
      rawRef: comp.rawRef,
      type,
      ...(comp.value !== undefined ? { value: comp.value } : {}),
      pinGroups,
      lineRefs: [...comp.lineRefs].sort((a, b) => a - b),
    };
  });

  // Group terminals by DSU root.
  const terminalsByRoot = new Map<string, TerminalRecord[]>();
  for (const terminal of terminals.values()) {
    const root = findSet(terminal.key);
    const list = terminalsByRoot.get(root);
    if (list) list.push(terminal);
    else terminalsByRoot.set(root, [terminal]);
  }

  const labelsByRoot = new Map<string, LabelAnchor[]>();
  for (const anchor of labelAnchors.values()) {
    const root = findSet(anchor.itemKey);
    const list = labelsByRoot.get(root);
    if (list) list.push(anchor);
    else labelsByRoot.set(root, [anchor]);
  }

  const hintsByRoot = new Map<string, string[]>();
  const sortedTerminals = [...terminals.values()].sort((a, b) => a.order - b.order);
  for (const terminal of sortedTerminals) {
    const list = hintsByTerminal.get(terminal.key);
    if (!list || list.length === 0) continue;
    const root = findSet(terminal.key);
    const rootList = hintsByRoot.get(root);
    if (rootList) rootList.push(...list);
    else hintsByRoot.set(root, [...list]);
  }

  interface NetCandidate {
    root: string;
    terminals: TerminalRecord[];
    rawLabel?: string;
    lineRefs: number[];
    minOrder: number;
  }
  const netCandidates: NetCandidate[] = [];

  for (const [root, rootTerminals] of terminalsByRoot) {
    const sorted = [...rootTerminals].sort((a, b) => a.order - b.order);
    let rawLabel: string | undefined;

    const labels = labelsByRoot.get(root) ?? [];
    if (labels.length > 0) {
      const uniqueLabels: LabelAnchor[] = [];
      const seen = new Set<string>();
      for (const anchor of labels) {
        if (!seen.has(anchor.norm)) {
          seen.add(anchor.norm);
          uniqueLabels.push(anchor);
        }
      }
      rawLabel = labels[0].display;
      if (uniqueLabels.length > 1) {
        addDiag(
          'warning',
          `Connected pins merge differently named nets (${uniqueLabels.map((l) => l.display).join(', ')}); using "${rawLabel}".`,
          labels[0].line,
        );
      }
    } else {
      const rootHints = hintsByRoot.get(root) ?? [];
      const uniqueHints: string[] = [];
      const seen = new Set<string>();
      for (const hint of rootHints) {
        const trimmed = hint.trim();
        const norm = normalizeRefKey(trimmed);
        if (trimmed && !seen.has(norm)) {
          seen.add(norm);
          uniqueHints.push(trimmed);
        }
      }
      if (uniqueHints.length === 1) {
        rawLabel = uniqueHints[0];
      } else if (uniqueHints.length > 1) {
        const firstLine = sorted[0] ? Math.min(...sorted[0].lines) : undefined;
        addDiag(
          'warning',
          `Wire rows assign conflicting net labels (${uniqueHints.join(', ')}) to one connected net; leaving it anonymous.`,
          firstLine,
        );
      }
    }

    const lineRefs = [...new Set(sorted.flatMap((terminal) => [...terminal.lines]))].sort((a, b) => a - b);
    const minOrder = sorted.length > 0 ? Math.min(...sorted.map((terminal) => terminal.order)) : Number.MAX_SAFE_INTEGER;
    netCandidates.push({
      root,
      terminals: sorted,
      ...(rawLabel !== undefined ? { rawLabel } : {}),
      lineRefs,
      minOrder,
    });
  }

  netCandidates.sort((a, b) => a.minOrder - b.minOrder || (a.rawLabel ?? '').localeCompare(b.rawLabel ?? ''));

  const nets: NetNode[] = netCandidates.map((candidate, i) => {
    const id = `N${i + 1}`;
    const attachments = candidate.terminals.map((terminal) => {
      const compId = compIdByKey.get(terminal.compKey) as string;
      const pinGroups = pinGroupByCompKey.get(terminal.compKey) as Record<string, string>;
      return {
        componentId: compId,
        pin: terminal.pin,
        pinGroup: pinGroups[terminal.pin] ?? normalizePin(terminal.pin),
      };
    });
    return {
      id,
      ...(candidate.rawLabel !== undefined ? { rawLabel: candidate.rawLabel } : {}),
      attachments,
      lineRefs: candidate.lineRefs,
    };
  });

  // Floating-terminal diagnostics (single-attachment nets).
  const componentById = new Map(componentNodes.map((comp) => [comp.id, comp]));
  for (const net of nets) {
    if (net.attachments.length !== 1) continue;
    const attachment = net.attachments[0];
    const comp = componentById.get(attachment.componentId);
    // Simulation sources may be stripped in mixed SPICE/layout mode, and a
    // multi-unit package's shared power pin expands to one pin per gate.
    if (comp && (comp.type === 'voltage_source' || comp.type === 'current_source')) continue;
    if (comp && isSharedPackagePin(comp, attachment.pin)) continue;
    const ref = comp ? comp.rawRef : attachment.componentId;
    const netName = net.rawLabel !== undefined ? ` on net '${net.rawLabel}'` : ` on ${net.id}`;
    addDiag(
      'warning',
      `Floating pin ${ref}.${attachment.pin}${netName} — the net has only one attachment.`,
      net.lineRefs[0],
    );
  }

  const netlist: CanonicalNetlist = {
    schema: CANONICAL_SCHEMA,
    components: componentNodes,
    nets,
  };

  const warnings = diagnostics.filter((d) => d.severity === 'warning').length;
  const errors = diagnostics.filter((d) => d.severity === 'error').length;

  return {
    netlist,
    diagnostics,
    stats: {
      totalLines: rawLines.length,
      parsedLines,
      skippedLines: logicalLines.length - parsedLines,
      warnings,
      errors,
    },
  };
}

