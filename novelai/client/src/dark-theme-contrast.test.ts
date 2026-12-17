import { describe, expect, it } from "vitest";
import { contrast, luminance, styles } from "./test-support/ui-tokens";

describe("Kado paper and ink contrast", () => {
  it("keeps the window bright and the primary ink dark", () => {
    expect(luminance("bg-0")).toBeGreaterThan(0.95);
    expect(luminance("text-1")).toBeLessThan(0.02);
  });

  it.each(["bg-0", "bg-1", "bg-2", "bg-3", "mat", "accent-soft"])("preserves the text hierarchy on %s", background => {
    expect(luminance(background)).toBeGreaterThan(0.85);
    expect(contrast("text-1", background)).toBeGreaterThanOrEqual(10);
    expect(contrast("text-2", background)).toBeGreaterThanOrEqual(6);
    expect(contrast("text-3", background)).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps white primary button text at AA at rest and on hover", () => {
    const paint = (selector: RegExp) => Object.fromEntries(styles
      .filter(rule => rule.file === "src/ui/components.css" && rule.selectors.some(s => selector.test(s)))
      .flatMap(rule => rule.declarations.map(({ property, value }) => [property, value])));
    const primary = paint(/^\.ui-btn--primary$/);
    const hover = paint(/^\.ui-btn--primary:hover\b/);
    for (const [button, bg] of [[primary, "accent-strong"], [{ ...primary, ...hover }, "accent-hi"]] as const) {
      expect(button.color).toBe("var(--ui-on-accent)");
      expect(button.background).toBe(`var(--ui-${bg})`);
      expect(contrast("on-accent", bg)).toBeGreaterThanOrEqual(4.5);
    }
  });
});
