import { describe, expect, it } from "vitest";
import { contrast, luminance, styles, themes } from "./test-support/ui-tokens";

const paint = (selector: string) => Object.fromEntries(styles
  .filter(rule => rule.file === "src/ui/components.css" && rule.selectors.some(s => s === selector || s.startsWith(`${selector}:not(`)))
  .flatMap(rule => rule.declarations.map(({ property, value }) => [property, value])));

describe.each(themes)("Kado %s paper and ink contrast", theme => {
  it("keeps the window and ink on opposite ends of the scale", () => {
    const [light, dark] = theme === "light" ? ["bg-0", "text-1"] : ["text-1", "bg-0"];
    expect(luminance(light, theme)).toBeGreaterThan(theme === "light" ? 0.95 : 0.8);
    expect(luminance(dark, theme)).toBeLessThan(0.02);
  });

  it.each(["bg-0", "bg-1", "bg-2", "bg-3", "mat", "accent-soft"])("preserves the text hierarchy on %s", background => {
    if (theme === "light") expect(luminance(background, theme)).toBeGreaterThan(0.85);
    else expect(luminance(background, theme)).toBeLessThan(0.04);
    expect(contrast("text-1", background, theme)).toBeGreaterThanOrEqual(10);
    expect(contrast("text-2", background, theme)).toBeGreaterThanOrEqual(6);
    expect(contrast("text-3", background, theme)).toBeGreaterThanOrEqual(4.5);
  });

  it.each(["primary", "danger"])("keeps %s button text at AA at rest, on hover and while pressed", variant => {
    const selector = `.ui-btn--${variant}`;
    const role = variant === "primary" ? "accent" : "danger";
    const base = paint(selector);
    for (const [state, fill] of [["", "strong"], [":hover", "hi"], [":active", "pressed"]]) {
      const button = { ...base, ...paint(selector + state) };
      expect(button.color).toBe("var(--ui-on-accent)");
      expect(button.background).toBe(`var(--ui-${role}-${fill})`);
      expect(contrast("on-accent", `${role}-${fill}`, theme)).toBeGreaterThanOrEqual(4.5);
    }
  });
});
