import { customPropertyValues, expandVariables, readClientRules, styleRulesOf } from "./css-source";

export const styles = styleRulesOf(readClientRules());
export const themes = ["light", "dark"] as const;
export type Theme = typeof themes[number];
export const themeSelectors = { light: ":root", dark: ':root[data-theme="dark"]' };

// Parse each selector independently. Shared rules name both, so a missing Sumi role
// fails the inventory check rather than silently falling back to Paper's value.
function readTokens(theme: Theme) {
  return customPropertyValues(styles.filter(rule =>
    rule.file === "src/ui/tokens.css" && rule.selectors.includes(themeSelectors[theme])));
}
export const palettes = { light: readTokens("light"), dark: readTokens("dark") };

export function token(name: string, theme: Theme = "light"): string {
  const { value, unresolved } = expandVariables(`var(--ui-${name})`, palettes[theme]);
  if (unresolved.length || value.includes("var(")) throw new Error(`Unresolved ${theme} --ui-${name}: ${unresolved.join(", ") || value}`);
  return value;
}

// WCAG 2.x relative luminance. Text and its backing surface must both be opaque.
function rgbLuminance(channels: number[]): number {
  const [r, g, b] = channels.map(channel => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function luminance(name: string, theme: Theme): number {
  const hex = token(name, theme);
  if (!/^#[0-9a-f]{6}(?:ff)?$/i.test(hex)) throw new Error(`Expected opaque hex --ui-${name}, got ${hex}`);
  return rgbLuminance([1, 3, 5].map(offset => parseInt(hex.slice(offset, offset + 2), 16)));
}

export function contrast(a: string, b: string, theme: Theme): number {
  const [hi, lo] = [luminance(a, theme), luminance(b, theme)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// White artwork is the worst case for a light caption above the translucent image scrim.
export function imageContrast(theme: Theme): number {
  const scrim = token('image-scrim', theme);
  const match = /^rgba\((\d+),\s*(\d+),\s*(\d+),\s*(0?\.\d+)\)$/.exec(scrim);
  if (!match) throw new Error(`Expected rgba image scrim, got ${scrim}`);
  const alpha = Number(match[4]);
  const bg = rgbLuminance(match.slice(1, 4).map(c => Number(c) * alpha + 255 * (1 - alpha)));
  return (luminance('on-image', theme) + 0.05) / (bg + 0.05);
}
