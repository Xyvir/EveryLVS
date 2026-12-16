import { describe, expect, it } from 'vitest';
import { compareNetlists } from '../compare';
import { normalizeValueKey } from '../model';
import { parseNetlist } from '../parser';
import { PRESETS } from '../presets';
import { buildDiffReport, statusHeadline } from '../report';
import { DEFAULT_OPTIONS, type CanonicalNetlist, type ParseResult } from '../types';

const VALUE_STYLE_DIYLC = `C4    N001  N002  1nF ; Ceramic Capacitor (Radial) [Passive]
C5    N003  N004  1nF ; Ceramic Capacitor (Radial) [Passive]
C6    N005  N006  1nF ; Ceramic Capacitor (Radial) [Passive]
C7    N007  N008  1nF ; Ceramic Capacitor (Radial) [Passive]
C8    N009  N005  1nF ; Ceramic Capacitor (Radial) [Passive]
C9    N010  N011  1nF ; Ceramic Capacitor (Radial) [Passive]
R10   N012  N013  18K ; Resistor [Passive]
R11   N009  N014  3.9K ; Resistor [Passive]
R12   N014  N015  1K ; Resistor [Passive]
R13   N016  N011  15K ; Resistor [Passive]
R14   N007  N014  3.9K ; Resistor [Passive]
R15   N014  N017  1K ; Resistor [Passive]
R16   N017  N018  1.8K ; Resistor [Passive]
R3    N019  N001  6.8K ; Resistor [Passive]
R4    N004  N019  15K ; Resistor [Passive]
R5    N020  N010  6.8K ; Resistor [Passive]
R6    N020  N002  15K ; Resistor [Passive]
R7    N016  N006  6.8K ; Resistor [Passive]
R8    N015  N008  15K ; Resistor [Passive]
R9    N013  N003  6.8K ; Resistor [Passive]
U1A   N011  N016  N014  N022  N014  N020  N002  N004  N019  N014  N023  N014  N021  N024  LF347 ; DIP IC [Semiconductors]
U2B   N012  N013  N014  N022  N009  N015  N008  N025  N025  N014  N023  N007  N017  N018  LF347 ; DIP IC [Semiconductors]
`;

const BRACKET_STYLE_DIYLC = `  [C4.1, R3.2]
  [C4.2, R6.2, U1A.3OUT]
  [C5.1, R9.2]
  [C5.2, R4.1, U1A.4OUT]
  [C6.1, C8.2]
  [C6.2, R7.2]
  [C7.1, R14.1, U2B.3IN+]
  [C7.2, R8.2, U2B.2OUT]
  [C8.1, R11.1, U2B.2IN+]
  [C9.1, R5.2]
  [C9.2, R13.2, U1A.2OUT]
  [R10.1, U2B.1OUT]
  [R10.2, R9.1, U2B.1IN-]
  [R11.2, R12.1, R14.2, R15.1, U1A.1IN+, U1A.2IN+, U1A.3IN+, U1A.4IN+, U2B.1IN+, U2B.4IN+]
  [R12.2, R8.1, U2B.2IN-]
  [R13.1, R7.1, U1A.2IN-]
  [R15.2, R16.1, U2B.3IN-]
  [R16.2, U2B.3OUT]
  [R3.1, R4.2, U1A.4IN-]
  [R5.1, R6.1, U1A.3IN-]
  [U1A.1IN-, U1A.1OUT]
  [U1A.VCC+, U2B.VCC+]
  [U1A.VCC-, U2B.VCC-]
  [U2B.4IN-, U2B.4OUT]
`;

function getPreset(id: string) {
  const preset = PRESETS.find((item) => item.id === id);
  if (!preset) throw new Error(`Missing preset: ${id}`);
  return preset;
}

function parse(text: string): ParseResult {
  return parseNetlist(text);
}

function compare(source: CanonicalNetlist, target: CanonicalNetlist) {
  return compareNetlists(source, target, DEFAULT_OPTIONS);
}

function comparePreset(id: string, targetOverride?: string) {
  const preset = getPreset(id);
  const sourceParse = parse(preset.source);
  const targetParse = parse(targetOverride ?? preset.target);
  return {
    sourceParse,
    targetParse,
    comparison: compare(sourceParse.netlist, targetParse.netlist),
  };
}

function ambiguousDiagnostics(parseResult: ParseResult) {
  return parseResult.diagnostics.filter((diagnostic) =>
    /Ambiguous|could not infer syntax/i.test(diagnostic.message),
  );
}

describe('preset definitions', () => {
  it('starts with Blank and keeps the expected preset order', () => {
    expect(PRESETS.map((preset) => preset.id)).toEqual([
      'blank',
      'passing',
      'failing',
      'panel',
      'tina-diy',
    ]);
    expect(PRESETS[0]).toMatchObject({
      id: 'blank',
      name: 'Blank',
      source: '',
      target: '',
    });
  });

  it('keeps the real TINA and DIYLC exports in the TINA/DIYLC preset', () => {
    const preset = getPreset('tina-diy');
    expect(preset.source).toContain('VG1         20 22 DC 0 AC 1 0');
    expect(preset.source).toContain('+ SIN( 0 1 50 0 0 0 )');
    expect(preset.source).toContain('XOP7         5 4 +5v -5v 3 LF347');
    expect(preset.target).toContain('R8    N015  N014  15K');
    expect(preset.target).toContain('U2B   N012  N013  N014  N022  N009  N015  N008  N025  N025  N014  N023  N007  N017  N018  LF347');
  });
});

describe('built-in presets', () => {
  it('keeps Blank empty', () => {
    const { sourceParse, targetParse, comparison } = comparePreset('blank');
    expect(sourceParse.netlist.components).toHaveLength(0);
    expect(sourceParse.netlist.nets).toHaveLength(0);
    expect(targetParse.netlist.components).toHaveLength(0);
    expect(targetParse.netlist.nets).toHaveLength(0);
    expect(comparison.status).toBe('empty');
  });

  it('keeps the passing preset as an exact match', () => {
    const { sourceParse, targetParse, comparison } = comparePreset('passing');
    expect(sourceParse.stats.errors).toBe(0);
    expect(targetParse.stats.errors).toBe(0);
    expect(ambiguousDiagnostics(sourceParse)).toEqual([]);
    expect(ambiguousDiagnostics(targetParse)).toEqual([]);
    expect(comparison.status).toBe('match');
    expect(comparison.source).toMatchObject({ componentCount: 10, netCount: 6, nodeCount: 16, edgeCount: 23 });
    expect(comparison.target).toMatchObject({ componentCount: 10, netCount: 6, nodeCount: 16, edgeCount: 23 });
  });

  it('keeps the failing preset as the expected mismatch', () => {
    const { sourceParse, targetParse, comparison } = comparePreset('failing');
    expect(sourceParse.stats.errors).toBe(0);
    expect(targetParse.stats.errors).toBe(0);
    expect(ambiguousDiagnostics(sourceParse)).toEqual([]);
    expect(ambiguousDiagnostics(targetParse)).toEqual([]);
    expect(comparison.status).toBe('mismatch');
    expect(comparison.source).toMatchObject({ componentCount: 9, netCount: 8 });
    expect(comparison.target).toMatchObject({ componentCount: 8, netCount: 8 });
    expect(comparison).toMatchObject({
      alignedPairs: 16,
      verifiedPairs: 6,
      nearPairs: 5,
      diffPairs: 5,
      divergentSource: 1,
      divergentTarget: 0,
      divergentTotal: 1,
    });
    expect(comparison.edgeDiffs).toHaveLength(6);
    expect(comparison.source.nodes.filter((node) => node.status === 'divergent').map((node) => node.rawRef)).toEqual(['C1']);
    expect(statusHeadline(comparison)).toBe('TOPOLOGY MISMATCH — 1 UNMATCHED NODE');
    expect(comparison.singleFix).toBeUndefined();
  });

  it('keeps the panel preset as an exact match', () => {
    const { sourceParse, targetParse, comparison } = comparePreset('panel');
    expect(sourceParse.stats.errors).toBe(0);
    expect(targetParse.stats.errors).toBe(0);
    expect(comparison.status).toBe('match');
    expect(comparison.source).toMatchObject({ componentCount: 8, netCount: 6, nodeCount: 14, edgeCount: 22 });
    expect(comparison.target).toMatchObject({ componentCount: 8, netCount: 6, nodeCount: 14, edgeCount: 22 });
  });
});

describe('TINA SPICE vs DIYLC normalization', () => {
  it('normalizes both sides to the same component and net counts', () => {
    const { sourceParse, targetParse, comparison } = comparePreset('tina-diy');
    expect(sourceParse.stats.errors).toBe(0);
    expect(targetParse.stats.errors).toBe(0);
    expect(ambiguousDiagnostics(sourceParse)).toEqual([]);
    expect(ambiguousDiagnostics(targetParse)).toEqual([]);

    expect(comparison.source).toMatchObject({ componentCount: 26, netCount: 22, nodeCount: 48, edgeCount: 70 });
    expect(comparison.target).toMatchObject({ componentCount: 26, netCount: 22, nodeCount: 48, edgeCount: 70 });
    expect(comparison.status).toBe('mismatch');
    expect(comparison).toMatchObject({
      alignedPairs: 48,
      verifiedPairs: 7,
      nearPairs: 38,
      diffPairs: 3,
      divergentSource: 0,
      divergentTarget: 0,
      divergentTotal: 0,
    });
    expect(comparison.edgeDiffs).toHaveLength(2);
    expect(statusHeadline(comparison)).toBe('TOPOLOGY MISMATCH — 1 PIN DIFFERENCE');
    expect(comparison.source.nodes.filter((node) => node.status === 'diff').map((node) => node.rawRef ?? node.rawLabel).sort()).toEqual(['0', '6', 'R11']);
    expect(comparison.target.nodes.filter((node) => node.status === 'diff').map((node) => node.rawRef ?? node.rawLabel).sort()).toEqual(['N008', 'N014', 'R8']);
    expect(comparison.singleFix).toMatchObject({
      side: 'target',
      componentRawRef: 'R8',
      pin: '2',
      fromNetLabel: 'N014',
      toNetLabel: 'N008',
    });
    const report = buildDiffReport(comparison);
    expect(report).toContain('Suggested single-pin fix');
    expect(report).toContain('Move Target R8 pin 2 from N014 to N008.');
    expect(report).toContain('## Differing connections');

    const sourceComponents = comparison.source.netlist.components;
    const targetComponents = comparison.target.netlist.components;
    expect(sourceComponents.some((component) => component.type === 'voltage_source' || component.type === 'current_source')).toBe(false);
    expect(targetComponents.some((component) => component.type === 'voltage_source' || component.type === 'current_source')).toBe(false);

    const sourceGates = sourceComponents.filter((component) => component.type === 'opamp').map((component) => component.rawRef).sort();
    const targetGates = targetComponents.filter((component) => component.type === 'opamp').map((component) => component.rawRef).sort();
    expect(sourceGates).toEqual(['XOP2', 'XOP3', 'XOP4', 'XOP5', 'XOP6', 'XOP7']);
    expect(targetGates).toEqual(['U1A.1', 'U1A.2', 'U1A.3', 'U2B.1', 'U2B.2', 'U2B.4']);
  });

  it('matches exactly when the one known R8 connection is corrected', () => {
    const preset = getPreset('tina-diy');
    const fixedTarget = preset.target.replace(
      'R8    N015  N014  15K',
      'R8    N015  N008  15K',
    );
    expect(fixedTarget).not.toBe(preset.target);
    const { comparison } = comparePreset('tina-diy', fixedTarget);
    expect(comparison.status).toBe('match');
    expect(comparison.singleFix).toBeUndefined();
    expect(comparison).toMatchObject({ alignedPairs: 48, verifiedPairs: 48, nearPairs: 0, diffPairs: 0, divergentTotal: 0 });
    expect(comparison.edgeDiffs).toEqual([]);
    expect(comparison.source).toMatchObject({ componentCount: 26, netCount: 22, nodeCount: 48, edgeCount: 70 });
    expect(comparison.target).toMatchObject({ componentCount: 26, netCount: 22, nodeCount: 48, edgeCount: 70 });
  });
});

describe('parser edge cases', () => {
  it('joins SPICE continuation lines and keeps multi-token source values', () => {
    const result = parse(`VG1 20 22 DC 0 AC 1 0
+ SIN( 0 1 50 0 0 0 )
VG1_DC 22 0 1
`);
    expect(result.stats.errors).toBe(0);
    expect(result.netlist.components).toHaveLength(2);
    expect(result.netlist.components.map((component) => ({
      ref: component.rawRef,
      type: component.type,
      value: component.value,
    }))).toEqual([
      { ref: 'VG1', type: 'voltage_source', value: 'DC 0 AC 1 0 SIN( 0 1 50 0 0 0 )' },
      { ref: 'VG1_DC', type: 'voltage_source', value: '1' },
    ]);
    expect(result.netlist.nets).toHaveLength(3);
    expect(ambiguousDiagnostics(result)).toEqual([]);
    expect(result.diagnostics.filter((diagnostic) => diagnostic.severity === 'warning')).toEqual([]);
  });

  it('skips SPICE dot directives and subcircuit bodies', () => {
    const result = parse(`R1 1 2 1k
R2 2 0 1k
R3 0 1 1k
.SUBCKT OPAMP 1 2 3 4 5
RINT 1 5 1meg
.ENDS
.TRAN 0 1m
.END
`);
    expect(result.netlist.components.map((component) => component.rawRef)).toEqual(['R1', 'R2', 'R3']);
    expect(result.netlist.nets).toHaveLength(3);
    expect(result.stats.errors).toBe(0);
    expect(result.diagnostics.filter((diagnostic) => diagnostic.severity === 'warning')).toEqual([]);
  });

  it('normalizes common value spellings like 1N and 1nF', () => {
    expect(normalizeValueKey('1N', 'capacitor')).toBe('1NF');
    expect(normalizeValueKey('1nF', 'capacitor')).toBe('1NF');
    expect(normalizeValueKey('1uF', 'capacitor')).toBe('1UF');
    expect(normalizeValueKey('3.9K', 'resistor')).toBe('3.9K');
    expect(normalizeValueKey('3.9kΩ', 'resistor')).toBe('3.9K');
    expect(normalizeValueKey('1.8K', 'resistor')).toBe('1.8K');
  });
});

describe('earlier DIYLC formats', () => {
  it('keeps the value-style DIYLC export parseable and self-consistent', () => {
    const parsed = parse(VALUE_STYLE_DIYLC);
    expect(parsed.stats.errors).toBe(0);
    expect(ambiguousDiagnostics(parsed)).toEqual([]);
    expect(parsed.netlist.components).toHaveLength(22);
    expect(parsed.netlist.nets).toHaveLength(25);

    const comparison = compare(parsed.netlist, parse(VALUE_STYLE_DIYLC).netlist);
    expect(comparison.status).toBe('match');
    expect(comparison.source).toMatchObject({ componentCount: 28, netCount: 25, nodeCount: 53, edgeCount: 80 });
  });

  it('keeps the bracket-style DIYLC export parseable and self-consistent', () => {
    const parsed = parse(BRACKET_STYLE_DIYLC);
    expect(parsed.stats.errors).toBe(0);
    expect(ambiguousDiagnostics(parsed)).toEqual([]);
    expect(parsed.netlist.components).toHaveLength(22);
    expect(parsed.netlist.nets).toHaveLength(24);

    const comparison = compare(parsed.netlist, parse(BRACKET_STYLE_DIYLC).netlist);
    expect(comparison.status).toBe('match');
    expect(comparison.source).toMatchObject({ componentCount: 28, netCount: 24, nodeCount: 52, edgeCount: 80 });
  });
});
