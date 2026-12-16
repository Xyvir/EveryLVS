export interface Preset {
  id: 'blank' | 'passing' | 'failing' | 'panel' | 'tina-diy';
  name: string;
  description: string;
  source: string;
  target: string;
}

const PASSING_SOURCE = `* EveryLVS preset 1 — SOURCE: schematic SPICE netlist
* RC-conditioned buffer + LED indicator (golden schematic)
V1  VIN  GND  12V
R1  VIN  N1   10k
C1  N1   GND  100nF
R2  N1   N2   4k7
C2  N2   GND  10uF
X1  N1   N2   VCC GND OUTA OPAMP
R3  VCC  OUTA 330
D1  OUTA GND  RED_LED
R4  VCC  GND  100k
C3  VCC  GND  1uF
`;

const PASSING_TARGET = `* EveryLVS preset 1 — TARGET: stripboard rev B (hand-written wire list)
* Refs renamed. R7, R8, R11, R12 and C5 are fitted 180° rotated.
* Net names are gone: only point-to-point strips remain.
# strip 1 — incoming +12V rail
V9(12V)-1 -> R7(10k)-2
# strip 2 — ground bus
V9(12V)-2 -> C4(100nF)-2 -> C5(10uF)-1 -> U2(OPAMP)-4 -> D4(RED_LED)-2 -> R12(100k)-1 -> C6(1uF)-2
# strip 3 — first RC node
R7(10k)-1 -> C4(100nF)-1 -> R8(4k7)-2 -> U2(OPAMP)-1
# strip 4 — second RC node
R8(4k7)-1 -> C5(10uF)-2 -> U2(OPAMP)-2
# strip 5 — +VCC rail
U2(OPAMP)-3 -> R11(330)-2 -> R12(100k)-2 -> C6(1uF)-1
# strip 6 — buffered output
U2(OPAMP)-5 -> R11(330)-1 -> D4(RED_LED)-1
`;

const FAILING_SOURCE = `* EveryLVS preset 2 — SOURCE: sensor front-end schematic (golden)
* Main channel: divider -> op-amp buffer -> RC filter
V1  VCC   GND   5V
C1  VCC   GND   100nF
R1  VCC   INP   10k
R2  INP   GND   10k
X1  INP   FB    OUT  VCC GND OPAMP
R3  OUT   FB    100k
* Isolated service loop (healthy context)
J1  SVC_A SVC_B
R6  SVC_A SVC_C 1k
C3  SVC_C SVC_B 1uF
`;

const FAILING_TARGET = `* EveryLVS preset 2 — TARGET: layout extract rev C (failing)
* Faults: X3 input pins 1/2 are swapped and the VDD bypass cap is missing.
V9  VDD   GND   5V
R11 VDD   SIG   10k
R12 SIG   GND   10k
X3  FB    SIG   OUT  VDD GND OPAMP
R13 OUT   FB    100k
* Isolated service loop (healthy context)
J7  SVC_A SVC_B
R16 SVC_A SVC_C 1k
C13 SVC_C SVC_B 1uF
`;

const PANEL_SOURCE = `# EveryLVS preset 3 — SOURCE: control panel wire schedule (CSV)
WireID,FromComp,FromPin,ToComp,ToPin,Signal
W01,PS1,1,TB1,1,L_IN
W02,PS1,1,F1,1,L_IN
W03,PS1,2,TB1,2,N_IN
W04,PS1,2,K1,A2,N_IN
W05,PS1,2,H1,X2,N_IN
W06,PS1,2,J1,B,N_IN
W07,PS1,2,TB2,3,N_IN
W08,PS1,3,TB1,3,PE
W09,PS1,3,J1,C,PE
W10,F1,2,S1,1,L_FUSED
W11,F1,2,K1,11,L_FUSED
W12,S1,2,K1,A1,SW
W13,S1,2,TB2,2,SW
W14,K1,14,H1,X1,LOAD_L
W15,K1,14,J1,A,LOAD_L
W16,K1,14,TB2,1,LOAD_L
`;

const PANEL_TARGET = [
  '# EveryLVS preset 3 — TARGET: field checkout list (TSV, as-built)',
  ['Cable', 'FromRef', 'FromTerm', 'ToRef', 'ToTerm', 'Checked'].join('\t'),
  ['C01', 'PS7', '1', 'TB4', '1', 'OK'].join('\t'),
  ['C02', 'PS7', '1', 'F3', '2', 'OK'].join('\t'),
  ['C03', 'PS7', '2', 'TB4', '2', 'OK'].join('\t'),
  ['C04', 'PS7', '2', 'K9', 'A2', 'OK'].join('\t'),
  ['C05', 'PS7', '2', 'H5', 'X2', 'OK'].join('\t'),
  ['C06', 'PS7', '2', 'J8', 'B', 'OK'].join('\t'),
  ['C07', 'PS7', '2', 'TB6', '3', 'OK'].join('\t'),
  ['C08', 'PS7', '3', 'TB4', '3', 'OK'].join('\t'),
  ['C09', 'PS7', '3', 'J8', 'C', 'OK'].join('\t'),
  ['C10', 'F3', '1', 'S2', '1', 'OK'].join('\t'),
  ['C11', 'F3', '1', 'K9', '11', 'OK'].join('\t'),
  ['C12', 'S2', '2', 'K9', 'A1', 'OK'].join('\t'),
  ['C13', 'S2', '2', 'TB6', '2', 'OK'].join('\t'),
  ['C14', 'K9', '14', 'H5', 'X1', 'OK'].join('\t'),
  ['C15', 'K9', '14', 'J8', 'A', 'OK'].join('\t'),
  ['C16', 'K9', '14', 'TB6', '1', 'OK'].join('\t'),
  '',
].join('\n');

const TINA_DIYLC_SOURCE = `VS2         0 -5v 5
VS1         +5v 0 5
VG1         20 22 DC 0 AC 1 0
+ SIN( 0 1 50 0 0 0 )
VG1_DC      22 0 1
R16         4 3 1.8K
R15         5 0 3.9K
R14         0 4 1K
C6          6 5  1N
XOP7         5 4 +5v -5v 3 LF347; use the appr. opamp model
R13         8 7 18K
R12         9 8 6.8K
C5          10 9  1N
XOP5         0 8 +5v -5v 7 LF347; use the appr. opamp model
R6          11 10 15K
R5          12 11 6.8K
C4          13 12  1N
XOP4         0 11 +5v -5v 10 LF347; use the appr. opamp model
R4          14 13 15K
R3          15 14 6.8K
C3          16 15  1N
XOP3         0 14 +5v -5v 13 LF347; use the appr. opamp model
R9          17 16 15K
R11         18 6 15K
R10         19 0 3.9K
R8          0 18 1K
C7          20 19  1N
R7          21 17 6.8K
C2          20 21  1N
XOP6         19 18 +5v -5v 6 LF347; use the appr. opamp model
XOP2         0 17 +5v -5v 16 LF347; use the appr. opamp model
`;

const TINA_DIYLC_TARGET = `C4    N001  N002  1nF ; Ceramic Capacitor (Radial) [Passive]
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
R8    N015  N014  15K ; Resistor [Passive]
R9    N013  N003  6.8K ; Resistor [Passive]
U1A   N011  N016  N014  N022  N014  N020  N002  N004  N019  N014  N023  N014  N021  N024  LF347 ; DIP IC [Semiconductors]
U2B   N012  N013  N014  N022  N009  N015  N008  N025  N025  N014  N023  N007  N017  N018  LF347 ; DIP IC [Semiconductors]
`;

export const PRESETS: Preset[] = [
  {
    id: 'blank',
    name: 'Blank',
    description: 'Empty editors — paste or type your own Source and Target netlists.',
    source: '',
    target: '',
  },
  {
    id: 'passing',
    name: 'Passing Circuit (Renamed Refs & Flipped Resistors)',
    description: 'SPICE/KiCad-style schematic against a renamed From-To stripboard wire list with rotated resistors and capacitors.',
    source: PASSING_SOURCE,
    target: PASSING_TARGET,
  },
  {
    id: 'failing',
    name: 'Failing Circuit (Swapped Op-Amp Input & Missing Bypass Cap)',
    description: 'A swapped op-amp input pair and a missing VDD bypass capacitor beside an isolated, healthy service loop.',
    source: FAILING_SOURCE,
    target: FAILING_TARGET,
  },
  {
    id: 'panel',
    name: 'Industrial Panel Wire Schedule',
    description: 'A CSV terminal-block wire schedule against a renamed, tab-separated field checkout list.',
    source: PANEL_SOURCE,
    target: PANEL_TARGET,
  },
  {
    id: 'tina-diy',
    name: 'TINA SPICE vs DIYLC (LF347 Real Exports)',
    description: 'Real TINA SPICE and DIYLC exports. Normalizes sources, LF347 quad op-amp gates and 1N/1nF values. R8 in the DIYLC export connects to N014 instead of N008, so one feedback connection differs.',
    source: TINA_DIYLC_SOURCE,
    target: TINA_DIYLC_TARGET,
  },
];
