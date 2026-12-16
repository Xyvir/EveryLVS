import { normalizePin } from './model';
import type { CanonicalNetlist, ComponentNode, NetNode, PinAttachment } from './types';

const GATE_PINS = ['+IN', '-IN', 'VCC+', 'VCC-', 'OUT'] as const;
type GatePin = (typeof GATE_PINS)[number];

/** 14-pin quad op-amps with the standard pinout (LF347 and common relatives). */
const QUAD_OPAMP_MODELS = ['LF347', 'TL074', 'TL084', 'LM324', 'LM348', 'MC33079', 'OPA4134'];

const NUMERIC_QUAD_UNITS: string[][] = [
  ['3', '2', '4', '11', '1'],
  ['5', '6', '4', '11', '7'],
  ['10', '9', '4', '11', '8'],
  ['12', '13', '4', '11', '14'],
];

const NAMED_QUAD_UNITS: string[][] = [
  ['1IN+', '1IN-', 'VCC+', 'VCC-', '1OUT'],
  ['2IN+', '2IN-', 'VCC+', 'VCC-', '2OUT'],
  ['3IN+', '3IN-', 'VCC+', 'VCC-', '3OUT'],
  ['4IN+', '4IN-', 'VCC+', 'VCC-', '4OUT'],
];

const NAMED_QUAD_PINS = [
  '1IN+', '1IN-', '1OUT', '2IN+', '2IN-', '2OUT',
  '3IN+', '3IN-', '3OUT', '4IN+', '4IN-', '4OUT', 'VCC+', 'VCC-',
];

interface NormalizeOptions {
  stripSources: boolean;
  normalizeGates: boolean;
}

interface NewComponentSpec {
  tempId: string;
  component: ComponentNode;
}

interface PinTarget {
  tempId: string;
  pin: string;
}

export interface NormalizationPair {
  source: CanonicalNetlist;
  target: CanonicalNetlist;
  mixed: boolean;
}

function gatePinGroups(): Record<string, string> {
  const groups: Record<string, string> = {};
  for (const pin of GATE_PINS) groups[pin] = pin;
  return groups;
}

function findPin(comp: ComponentNode, wanted: string): string | undefined {
  const target = wanted.toUpperCase();
  return Object.keys(comp.pinGroups).find((pin) => pin.toUpperCase() === target);
}

function packageUnits(comp: ComponentNode): string[][] | null {
  const pins = new Set(Object.keys(comp.pinGroups).map((pin) => pin.toUpperCase()));
  if (NAMED_QUAD_PINS.every((pin) => pins.has(pin))) return NAMED_QUAD_UNITS;

  const value = (comp.value ?? '').trim().toUpperCase();
  const model = value.split(/\s+/)[0] ?? '';
  if (!QUAD_OPAMP_MODELS.some((known) => model === known || model.startsWith(known))) return null;
  const numeric = Array.from({ length: 14 }, (_, i) => String(i + 1));
  if (!numeric.every((pin) => pins.has(pin))) return null;
  return NUMERIC_QUAD_UNITS;
}

export function isSharedPackagePin(comp: ComponentNode, pin: string): boolean {
  const units = packageUnits(comp);
  if (!units) return false;
  const wanted = pin.toUpperCase();
  let count = 0;
  for (const unit of units) {
    for (const unitPin of unit) {
      if (unitPin.toUpperCase() === wanted) count += 1;
    }
  }
  return count > 1;
}

function isSimulationSource(comp: ComponentNode): boolean {
  if (comp.type !== 'voltage_source' && comp.type !== 'current_source') return false;
  return Object.keys(comp.pinGroups).length === 2;
}

function gatePinAlias(pin: string, index: number): GatePin {
  const upper = pin.toUpperCase();
  if (['+IN', 'IN+', 'INP', 'NONINV', 'PLUS'].includes(upper)) return '+IN';
  if (['-IN', 'IN-', 'INN', 'INV', 'MINUS'].includes(upper)) return '-IN';
  if (['VCC+', 'V+', 'VDD', 'VCC', 'VS+', 'VDD+'].includes(upper)) return 'VCC+';
  if (['VCC-', 'V-', 'VEE', 'VSS', 'VS-', 'VDD-', 'VEE-', 'VSS-'].includes(upper)) return 'VCC-';
  if (['OUT', 'OUTPUT'].includes(upper)) return 'OUT';
  return GATE_PINS[index] ?? 'OUT';
}

function opAmpGatePins(comp: ComponentNode): Map<string, GatePin> | null {
  if (comp.type !== 'ic' && comp.type !== 'opamp') return null;
  const pins = Object.keys(comp.pinGroups);
  if (pins.length !== 5) return null;
  const ref = comp.rawRef.toUpperCase();
  const value = (comp.value ?? '').toUpperCase();
  const isGate =
    comp.type === 'opamp' ||
    ref.startsWith('XOP') ||
    ref.startsWith('OP') ||
    /OPAMP|OP_AMP/.test(value) ||
    /^(?:LM|TL|LF|NE|OPA|ADA|LT|MC|CA|MCP|TS|TLC)\d/.test(value);
  if (!isGate) return null;

  const map = new Map<string, GatePin>();
  pins.forEach((pin, index) => {
    map.set(pin, gatePinAlias(pin, index));
  });
  return map;
}

function rebuildNetlist(
  netlist: CanonicalNetlist,
  specs: NewComponentSpec[],
  pinTargets: Map<string, PinTarget[]>,
): CanonicalNetlist {
  const idByTemp = new Map<string, string>();
  specs.forEach((spec, index) => idByTemp.set(spec.tempId, `C${index + 1}`));
  const specByTemp = new Map(specs.map((spec) => [spec.tempId, spec]));

  const components: ComponentNode[] = specs.map((spec) => ({
    ...spec.component,
    id: idByTemp.get(spec.tempId) as string,
  }));

  const nets: NetNode[] = [];
  for (const net of netlist.nets) {
    const attachments: PinAttachment[] = [];
    const seen = new Set<string>();
    for (const attachment of net.attachments) {
      const targets = pinTargets.get(`${attachment.componentId}|${attachment.pin}`) ?? [];
      for (const target of targets) {
        const componentId = idByTemp.get(target.tempId);
        if (!componentId) continue;
        const key = `${componentId}|${target.pin}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const component = specByTemp.get(target.tempId)?.component;
        attachments.push({
          componentId,
          pin: target.pin,
          pinGroup: component?.pinGroups[target.pin] ?? normalizePin(target.pin),
        });
      }
    }
    if (attachments.length === 0) continue;
    nets.push({
      id: `N${nets.length + 1}`,
      ...(net.rawLabel !== undefined ? { rawLabel: net.rawLabel } : {}),
      attachments,
      lineRefs: [...net.lineRefs],
    });
  }

  return { schema: netlist.schema, components, nets };
}

function normalizeSingle(netlist: CanonicalNetlist, options: NormalizeOptions): CanonicalNetlist {
  const specs: NewComponentSpec[] = [];
  const pinTargets = new Map<string, PinTarget[]>();
  const addTarget = (oldCompId: string, oldPin: string, tempId: string, newPin: string): void => {
    const key = `${oldCompId}|${oldPin}`;
    const list = pinTargets.get(key);
    if (list) list.push({ tempId, pin: newPin });
    else pinTargets.set(key, [{ tempId, pin: newPin }]);
  };

  for (const comp of netlist.components) {
    if (options.stripSources && isSimulationSource(comp)) continue;

    const units = packageUnits(comp);
    if (units) {
      units.forEach((unitPins, unitIndex) => {
        const tempId = `${comp.id}#${unitIndex + 1}`;
        const gate: ComponentNode = {
          id: comp.id,
          rawRef: `${comp.rawRef}.${unitIndex + 1}`,
          type: 'opamp',
          pinGroups: gatePinGroups(),
          lineRefs: [...comp.lineRefs],
        };
        specs.push({ tempId, component: gate });
        unitPins.forEach((wantedOldPin, gateIndex) => {
          const oldPin = findPin(comp, wantedOldPin);
          if (oldPin) addTarget(comp.id, oldPin, tempId, GATE_PINS[gateIndex]);
        });
      });
      continue;
    }

    const gatePins = options.normalizeGates ? opAmpGatePins(comp) : null;
    if (gatePins) {
      const tempId = comp.id;
      const { value: _value, ...rest } = comp;
      const normalized: ComponentNode = {
        ...rest,
        id: comp.id,
        type: 'opamp',
        pinGroups: gatePinGroups(),
        lineRefs: [...comp.lineRefs],
      };
      specs.push({ tempId, component: normalized });
      for (const [oldPin, newPin] of gatePins) {
        addTarget(comp.id, oldPin, tempId, newPin);
      }
      continue;
    }

    specs.push({ tempId: comp.id, component: comp });
    for (const pin of Object.keys(comp.pinGroups)) {
      addTarget(comp.id, pin, comp.id, pin);
    }
  }

  return rebuildNetlist(netlist, specs, pinTargets);
}

function pinNetMap(netlist: CanonicalNetlist): Map<string, string> {
  const map = new Map<string, string>();
  for (const net of netlist.nets) {
    for (const attachment of net.attachments) {
      map.set(`${attachment.componentId}|${attachment.pin}`, net.id);
    }
  }
  return map;
}

function isRailNet(net: NetNode | undefined): boolean {
  if (!net) return false;
  const label = (net.rawLabel ?? '').trim().toUpperCase();
  if (!label) return false;
  if (label === '0' || label === '0V') return true;
  if (/^(?:GND|AGND|DGND|PGND|GNDA|GNDD|VSS|VEE|VCC|VDD|VREF|VBIAS|BIAS|VMID|MID|COM|COMMON|NEG|POS)[A-Z0-9_]*$/.test(label)) return true;
  return /^(?:V|VCC|VDD|VEE|VSS)[+-][A-Z0-9_]*$/.test(label);
}

function unusedGateIds(netlist: CanonicalNetlist): string[] {
  const pinNet = pinNetMap(netlist);
  const netById = new Map(netlist.nets.map((net) => [net.id, net]));
  const attachmentCount = new Map<string, number>();
  for (const net of netlist.nets) attachmentCount.set(net.id, net.attachments.length);
  const plusFanout = new Map<string, number>();
  for (const comp of netlist.components) {
    if (comp.type !== 'opamp') continue;
    const netId = pinNet.get(`${comp.id}|+IN`);
    if (netId) plusFanout.set(netId, (plusFanout.get(netId) ?? 0) + 1);
  }

  const ids: string[] = [];
  for (const comp of netlist.components) {
    if (comp.type !== 'opamp') continue;
    const out = pinNet.get(`${comp.id}|OUT`);
    const minus = pinNet.get(`${comp.id}|-IN`);
    const plus = pinNet.get(`${comp.id}|+IN`);
    if (!plus) continue;
    const rail = isRailNet(netById.get(plus)) || (plusFanout.get(plus) ?? 0) >= 2;
    if (!rail) continue;

    // An unused gate is either a unity-gain buffer (OUT tied to -IN) or a
    // gate whose -IN and OUT are both left floating.
    const tiedBuffer = out !== undefined && minus !== undefined && out === minus;
    const outFloating = out === undefined || (attachmentCount.get(out) ?? 0) <= 1;
    const minusFloating = minus === undefined || (attachmentCount.get(minus) ?? 0) <= 1;
    if (tiedBuffer || (outFloating && minusFloating)) ids.push(comp.id);
  }
  return ids;
}

function removeComponents(netlist: CanonicalNetlist, removeIds: Set<string>): CanonicalNetlist {
  if (removeIds.size === 0) return netlist;
  const specs: NewComponentSpec[] = [];
  const pinTargets = new Map<string, PinTarget[]>();
  for (const comp of netlist.components) {
    if (removeIds.has(comp.id)) continue;
    const tempId = comp.id;
    specs.push({ tempId, component: comp });
    for (const pin of Object.keys(comp.pinGroups)) {
      pinTargets.set(`${comp.id}|${pin}`, [{ tempId, pin }]);
    }
  }
  return rebuildNetlist(netlist, specs, pinTargets);
}

function countGates(netlist: CanonicalNetlist): number {
  return netlist.components.filter((comp) => comp.type === 'opamp').length;
}

/**
 * Normalize a mixed SPICE-vs-layout pair so both sides describe the same
 * topology. Existing comparisons without a multi-unit package stay unchanged.
 */
export function normalizePair(source: CanonicalNetlist, target: CanonicalNetlist): NormalizationPair {
  if (source.components.length === 0 || target.components.length === 0) {
    return { source, target, mixed: false };
  }

  const mixed =
    source.components.some((comp) => packageUnits(comp) !== null) ||
    target.components.some((comp) => packageUnits(comp) !== null);
  if (!mixed) return { source, target, mixed: false };

  const sourceCount = source.components.filter(isSimulationSource).length;
  const targetCount = target.components.filter(isSimulationSource).length;
  const stripSources = sourceCount !== targetCount;

  let normalizedSource = normalizeSingle(source, { stripSources, normalizeGates: true });
  let normalizedTarget = normalizeSingle(target, { stripSources, normalizeGates: true });

  const sourceGates = countGates(normalizedSource);
  const targetGates = countGates(normalizedTarget);
  if (sourceGates > targetGates) {
    const remove = new Set(unusedGateIds(normalizedSource).slice(0, sourceGates - targetGates));
    normalizedSource = removeComponents(normalizedSource, remove);
  } else if (targetGates > sourceGates) {
    const remove = new Set(unusedGateIds(normalizedTarget).slice(0, targetGates - sourceGates));
    normalizedTarget = removeComponents(normalizedTarget, remove);
  }

  return { source: normalizedSource, target: normalizedTarget, mixed: true };
}
