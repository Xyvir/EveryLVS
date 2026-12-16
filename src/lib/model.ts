import { PASSIVE_TYPES, type ComponentNode } from './types';

export const PASSIVE_PIN_GROUP = 'TERM';

/** Canonical pin spelling: numeric pins lose leading zeros, named pins are uppercase. */
export function normalizePin(pin: string): string {
  const compact = pin.trim().replace(/\s+/g, '');
  if (/^\d+$/.test(compact)) return compact.replace(/^0+(?=\d)/, '');
  return compact.toUpperCase();
}

export function isValidPin(pin: string): boolean {
  const p = normalizePin(pin);
  return p.length > 0 && p.length <= 20 && /^[A-Z0-9+\-_/]+$/.test(p);
}

export function normalizeRefKey(ref: string): string {
  return ref.trim().toUpperCase();
}

export function normalizeLabelKey(label: string): string {
  return label.trim().toUpperCase();
}

export function normalizeValueKey(value?: string, type?: string): string {
  const raw = (value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
    .replace(/[µμ]/g, 'U')
    .replace(/Ω/g, 'OHM');
  if (!raw) return raw;

  const kind = normalizeTypeToken(type ?? '');
  if (kind === 'capacitor' || kind === 'inductor') {
    const unit = kind === 'capacitor' ? 'F' : 'H';
    const compact = raw.replace(/\s+/g, '');
    const match = compact.match(/^([+-]?\d+(?:[.,]\d+)?)([PNUMK]?)(?:F|H|OHM)?$/);
    if (match) {
      const number = match[1].replace(',', '.');
      return `${number}${match[2] ?? ''}${unit}`;
    }
  }
  if (kind === 'resistor') {
    return raw.replace(/\s+/g, '').replace(/OHMS?$/, '');
  }
  return raw;
}

export function normalizeTypeToken(type: string): string {
  return type.trim().toLowerCase().replace(/[\s-]+/g, '_');
}

/**
 * Reference-prefix table. Longest, most specific prefixes must be matched as a
 * whole: the prefix of "TB1" is "TB", never "T".
 */
const PREFIX_TYPES: Readonly<Record<string, string>> = {
  FUSE: 'fuse',
  CONN: 'connector',
  TERM: 'terminal_block',
  SWITCH: 'switch',
  LED: 'led',
  TEST: 'test_point',
  RELAY: 'relay',
  TB: 'terminal_block',
  FB: 'ferrite_bead',
  RN: 'resistor_network',
  CN: 'connector',
  SW: 'switch',
  PS: 'power_supply',
  BT: 'battery',
  TP: 'test_point',
  IC: 'ic',
  VR: 'voltage_regulator',
  R: 'resistor',
  C: 'capacitor',
  L: 'inductor',
  F: 'fuse',
  D: 'diode',
  Q: 'transistor',
  U: 'ic',
  X: 'ic',
  J: 'connector',
  P: 'connector',
  K: 'relay',
  S: 'switch',
  H: 'lamp',
  M: 'motor',
  V: 'voltage_source',
  I: 'current_source',
  B: 'battery',
  T: 'transformer',
  Y: 'crystal',
  G: 'generator',
};

export function getPrefixType(rawRef: string): string | undefined {
  const match = rawRef.trim().match(/^([A-Za-z]+)/);
  if (!match) return undefined;
  const prefix = match[1].toUpperCase();
  const exact = PREFIX_TYPES[prefix];
  if (exact) return exact;
  // TINA-style source names such as VS1, VG1 and VG1_DC, and op-amp
  // subcircuit instances such as XOP2.
  if (prefix.startsWith('XOP') || prefix.startsWith('XU')) return 'ic';
  if (prefix.startsWith('V')) return 'voltage_source';
  if (prefix.startsWith('I')) return 'current_source';
  return undefined;
}

/**
 * Infer a functional family from an inline value when the reference prefix is
 * unknown (e.g. "10k" -> resistor, "100nF" -> capacitor, "12V" -> voltage_source).
 */
export function inferTypeFromValue(value?: string): string | undefined {
  const compact = (value ?? '').trim().toUpperCase().replace(/\s+/g, '');
  if (!compact) return undefined;
  if (/^\d+(?:[.,]\d+)?(?:PF|NF|UF|µF|MF|F)$/.test(compact)) return 'capacitor';
  if (/^\d+(?:[.,]\d+)?(?:NH|UH|µH|MH|H)$/.test(compact)) return 'inductor';
  if (/^[+-]?\d+(?:[.,]\d+)?(?:V\d*|VDC|VAC|KV|MV)$/.test(compact)) return 'voltage_source';
  if (/^\d+(?:[.,]\d+)?(?:NA|UA|µA|MA|A)$/.test(compact)) return 'current_source';
  if (/^\d+(?:[.,]\d+)?(?:[KMRG]\d*)?(?:Ω|OHMS?)?$/.test(compact)) return 'resistor';
  if (compact.includes('LED')) return 'led';
  if (/(OPAMP|OP_AMP|COMPARATOR|REGULATOR|ADC|DAC|MCU|MICROCONTROLLER)/.test(compact)) return 'ic';
  return undefined;
}

export function inferType(rawRef: string, value?: string, explicitType?: string): string {
  if (explicitType && explicitType.trim()) return normalizeTypeToken(explicitType);
  const fromPrefix = getPrefixType(rawRef);
  if (fromPrefix) return fromPrefix;
  return inferTypeFromValue(value) ?? 'unknown';
}

/** Pin equivalence class written into the canonical netlist. */
export function canonicalPinGroup(type: string, pin: string): string {
  return PASSIVE_TYPES.has(type) ? PASSIVE_PIN_GROUP : normalizePin(pin);
}

/**
 * Effective pin class used by the comparison engine. With symmetry disabled,
 * a passive component's pins 1 and 2 become distinct classes.
 */
export function effectivePinGroup(comp: ComponentNode, pin: string, passiveSymmetry: boolean): string {
  if (passiveSymmetry) {
    return comp.pinGroups[pin] ?? canonicalPinGroup(comp.type, pin);
  }
  return normalizePin(pin);
}
