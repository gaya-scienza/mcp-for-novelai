import { customPropertyValues, expandVariables, readClientRules, styleRulesOf } from "./css-source";

export const styles = styleRulesOf(readClientRules());
export const tokens = customPropertyValues(styles.filter(rule =>
  rule.file === "src/ui/tokens.css" && rule.selectors.includes(":root")));

export function token(name: string): string {
  const { value, unresolved } = expandVariables(`var(--ui-${name})`, tokens);
  if (unresolved.length || value.includes("var(")) throw new Error(`Unresolved --ui-${name}: ${unresolved.join(", ") || value}`);
  return value;
}

// WCAG 2.x relative luminance. Text and its backing surface must both be opaque.
export function luminance(name: string): number {
  const hex = token(name);
  if (!/^#[0-9a-f]{6}$/i.test(hex)) throw new Error(`Expected opaque hex --ui-${name}, got ${hex}`);
  const channel = (offset: number) => {
    const value = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
