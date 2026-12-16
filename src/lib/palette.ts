export const PALETTE_SIZE = 256;

/**
 * Stark EGA/VGA-inspired colours. The first sixteen entries are the classic
 * high-contrast hardware colours, ordered bright-first for dark graphs. The
 * remaining entries come from the VGA 6x6x6 colour cube and its grey ramp.
 */
const EGA_BRIGHT: readonly string[] = [
  '#FFFFFF',
  '#FFFF55',
  '#55FFFF',
  '#55FF55',
  '#FF55FF',
  '#FF5555',
  '#5555FF',
  '#00AAAA',
  '#00AA00',
  '#AA00AA',
  '#AA0000',
  '#0088FF',
  '#AA5500',
  '#AAAAAA',
  '#FF8800',
  '#FF88FF',
];

const EGA_DARK: readonly string[] = [
  '#000000',
  '#555500',
  '#005555',
  '#005500',
  '#550055',
  '#550000',
  '#000055',
  '#006666',
  '#007700',
  '#770077',
  '#770000',
  '#0000AA',
  '#664400',
  '#555555',
  '#AA4400',
  '#AA44AA',
];

const CUBE_LEVELS = [0, 51, 102, 153, 204, 255] as const;

const EXTRA_DARK: readonly string[] = ['#FF00AA', '#00FFAA', '#AAFF00', '#FFAA00', '#00AAFF', '#AA00FF'];
const EXTRA_LIGHT: readonly string[] = ['#AA0066', '#006666', '#667700', '#885500', '#005588', '#550088'];

function channel(value: number): string {
  return value.toString(16).padStart(2, '0');
}

function rgbToHex(r: number, g: number, b: number): string {
  return `#${channel(r)}${channel(g)}${channel(b)}`;
}

function luminance(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function buildCube(theme: 'dark' | 'light', reserved: readonly string[]): string[] {
  const entries: Array<{ hex: string; score: number }> = [];
  for (const r of CUBE_LEVELS) {
    for (const g of CUBE_LEVELS) {
      for (const b of CUBE_LEVELS) {
        const hex = rgbToHex(r, g, b);
        if (reserved.includes(hex)) continue;
        const light = luminance(r, g, b);
        if (theme === 'dark' && light < 55) continue;
        if (theme === 'light' && light > 225) continue;
        const max = Math.max(r, g, b);
        const min = Math.min(r, g, b);
        const saturation = max === 0 ? 0 : (max - min) / max;
        entries.push({ hex, score: light + saturation * 120 });
      }
    }
  }
  entries.sort((a, b) => b.score - a.score);
  return entries.map((entry) => entry.hex);
}

const paletteCache = new Map<'dark' | 'light', string[]>();

export function buildPalette(theme: 'dark' | 'light'): string[] {
  const cached = paletteCache.get(theme);
  if (cached) return cached;
  const base = theme === 'dark' ? EGA_BRIGHT : EGA_DARK;
  const cube = buildCube(theme, base);
  const palette = [...base, ...cube];

  for (let i = 0; i < 24; i += 1) {
    const value = Math.round(8 + (i * 247) / 23);
    const hex = rgbToHex(value, value, value);
    if (!palette.includes(hex)) palette.push(hex);
  }

  // The filtered cube can be shorter than 256 entries. Fill the tail with the
  // remaining VGA cube colours, then a few stark extras, so the palette always
  // has exactly 256 distinct values.
  if (palette.length < PALETTE_SIZE) {
    for (const r of CUBE_LEVELS) {
      for (const g of CUBE_LEVELS) {
        for (const b of CUBE_LEVELS) {
          const hex = rgbToHex(r, g, b);
          if (!palette.includes(hex)) palette.push(hex);
          if (palette.length >= PALETTE_SIZE) break;
        }
        if (palette.length >= PALETTE_SIZE) break;
      }
      if (palette.length >= PALETTE_SIZE) break;
    }
  }
  for (const hex of theme === 'dark' ? EXTRA_DARK : EXTRA_LIGHT) {
    if (palette.length >= PALETTE_SIZE) break;
    if (!palette.includes(hex)) palette.push(hex);
  }

  const result = palette.slice(0, PALETTE_SIZE);
  paletteCache.set(theme, result);
  return result;
}
