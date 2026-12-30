/**
 * WCAG 2.1 contrast helpers ensuring custom white-label brand_color values
 * maintain at least 4.5:1 foreground contrast in direct sunlight.
 */

const HEX_RE = /^#([0-9a-fA-F]{6})$/;

export function normalizeHexColor(input: string | undefined, fallback = "#D97706"): string {
  const trimmed = (input ?? "").trim();
  return HEX_RE.test(trimmed) ? trimmed.toUpperCase() : fallback;
}

function channelLuminance(c8: number): number {
  const c = c8 / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

export function getRelativeLuminance(hex: string): number {
  const normalized = normalizeHexColor(hex);
  const r = parseInt(normalized.slice(1, 3), 16);
  const g = parseInt(normalized.slice(3, 5), 16);
  const b = parseInt(normalized.slice(5, 7), 16);
  return 0.2126 * channelLuminance(r) + 0.7152 * channelLuminance(g) + 0.0722 * channelLuminance(b);
}

export function getContrastRatio(fgHex: string, bgHex: string): number {
  const l1 = getRelativeLuminance(fgHex);
  const l2 = getRelativeLuminance(bgHex);
  const bright = Math.max(l1, l2);
  const dark = Math.min(l1, l2);
  return (bright + 0.05) / (dark + 0.05);
}

export function getContrastForeground(bgHex: string): "#181512" | "#FFFFFF" {
  const whiteRatio = getContrastRatio("#FFFFFF", bgHex);
  const darkRatio = getContrastRatio("#181512", bgHex);
  return darkRatio >= whiteRatio ? "#181512" : "#FFFFFF";
}

/**
 * Computes a bright-enough brand link/text color against dark obsidian surfaces
 * if the configured accent is too dark for WCAG AA text contrast.
 */
export function getAccessibleBrandTextColor(brandHex: string): string {
  const ratioOnObsidian = getContrastRatio(brandHex, "#161412");
  if (ratioOnObsidian >= 4.5) return normalizeHexColor(brandHex);
  return "#F59E0B";
}
