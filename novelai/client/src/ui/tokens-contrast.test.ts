import { describe, expect, it } from 'vitest';
import { contrast, styles, token, tokens } from '../test-support/ui-tokens';

describe('Kado UI tokens (WCAG 2.x)', () => {
  it('resolves the paper, ink, jade and risk palette', () => {
    const palette = {
      'bg-0': '#ffffff', 'bg-1': '#ffffff', 'bg-2': '#f7f7f5', 'bg-3': '#eeeeec', line: '#e2e3df',
      'control-edge': '#78867e', mat: '#f1f1ef', lightbox: '#1c201e', scrim: 'rgba(28, 32, 30, 0.22)',
      'text-1': '#1c1c1a', copy: '#3b3b38', 'text-2': '#4f5b55', 'text-3': '#656e68',
      accent: '#087463', 'accent-hi': '#005948', 'accent-soft': '#e0f3ec', 'on-accent': '#ffffff',
      warn: '#80451c', danger: '#a13831',
    };
    for (const [name, value] of Object.entries(palette)) expect(token(name), name).toBe(value);
    for (const alias of ['accent-strong', 'accent-text', 'agent', 'ok']) expect(token(alias), alias).toBe(token('accent'));
    expect(token('danger-strong')).toBe(token('danger'));
  });

  it.each(['bg-0', 'bg-1', 'bg-2', 'bg-3', 'mat', 'accent-soft'])('keeps text and controls legible on %s', bg => {
    for (const fg of ['text-1', 'copy', 'text-2', 'text-3', 'accent-text', 'agent', 'warn', 'danger']) {
      expect(contrast(fg, bg), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrast('control-edge', bg)).toBeGreaterThanOrEqual(3);
  });

  it('keeps status tags, solid buttons and lightbox controls at AA', () => {
    for (const status of ['agent', 'ok', 'warn', 'danger']) {
      expect(contrast(status, `${status}-soft`), status).toBeGreaterThanOrEqual(4.5);
    }
    for (const bg of ['accent-strong', 'accent-hi', 'text-1', 'danger-strong', 'danger-hi', 'lightbox']) {
      expect(contrast('on-accent', bg), bg).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('prefixes every token with --ui-', () => {
    expect(tokens.size).toBeGreaterThan(30);
    for (const rule of styles.filter(rule => rule.file === 'src/ui/tokens.css')) {
      for (const { property } of rule.declarations) {
        if (property.startsWith('--')) expect(property).toMatch(/^--ui-/);
      }
    }
  });
});

describe('components.css hygiene', () => {
  const components = styles.filter(rule => rule.file === 'src/ui/components.css');
  it('only defines ui- classes and never styles legacy icons or native disclosures', () => {
    const selectors = components.flatMap(rule => rule.selectors).join(', ');
    expect(selectors).not.toMatch(/\.ui-icon\b|details > summary/);
    for (const [, name] of selectors.matchAll(/\.([\w-]+)/g)) expect(name).toMatch(/^ui-/);
  });

  it('uses only variables from the UI palette', () => {
    for (const { value } of components.flatMap(rule => rule.declarations)) {
      for (const [, name] of value.matchAll(/var\(\s*(--[\w-]+)/g)) expect(tokens.has(name), name).toBe(true);
    }
  });
});
