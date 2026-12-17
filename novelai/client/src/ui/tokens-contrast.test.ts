import { describe, expect, it } from 'vitest';
import { contrast, imageContrast, palettes, styles, themes, token } from '../test-support/ui-tokens';

describe('Kado UI tokens (WCAG 2.x)', () => {
  it('resolves the paper, ink, jade and risk palette', () => {
    const paper = {
      'bg-0': '#ffffff', 'bg-1': '#ffffff', 'bg-2': '#f7f7f5', 'bg-3': '#eeeeec', line: '#e2e3df',
      'control-edge': '#78867e', mat: '#f1f1ef', lightbox: '#1c201e', scrim: 'rgba(28, 32, 30, 0.22)',
      'text-1': '#1c1c1a', copy: '#3b3b38', 'text-2': '#4f5b55', 'text-3': '#656e68',
      accent: '#087463', 'accent-hi': '#005948', 'accent-soft': '#e0f3ec', 'on-accent': '#ffffff',
      warn: '#80451c', danger: '#a13831',
    };
    const sumi = {
      'bg-0': '#1e2120', 'bg-1': '#1e2120', 'bg-2': '#252927', 'bg-3': '#2e3330', line: '#383e3b',
      'control-edge': '#88968f', mat: '#151817', lightbox: '#0f1211', scrim: 'rgba(8, 10, 9, 0.56)',
      'text-1': '#eceee9', copy: '#d8dcd5', 'text-2': '#b5beb8', 'text-3': '#9ba59f',
      accent: '#68cfae', 'accent-strong': '#0a7865', 'accent-hi': '#075f50', 'accent-soft': '#163029', 'on-accent': '#ffffff',
    };
    for (const [name, value] of Object.entries(paper)) expect(token(name, 'light'), name).toBe(value);
    for (const [name, value] of Object.entries(sumi)) expect(token(name, 'dark'), name).toBe(value);
    for (const alias of ['accent-strong', 'accent-text', 'agent', 'ok']) expect(token(alias), alias).toBe(token('accent'));
    expect(token('danger-strong')).toBe(token('danger'));
  });

  it('provides exactly the same complete role set in Paper and Sumi', () => {
    expect(palettes.light.size).toBeGreaterThan(30);
    expect(new Set(palettes.dark.keys())).toEqual(new Set(palettes.light.keys()));
    for (const theme of themes) for (const [name, values] of palettes[theme]) {
      expect(name).toMatch(/^--ui-/);
      expect(values, `${theme} ${name}`).toHaveLength(1);
      expect(token(name.slice('--ui-'.length), theme), name).not.toBe('');
    }
  });
});

describe.each(themes)('Kado %s contrast', theme => {
  it.each(['bg-0', 'bg-1', 'bg-2', 'bg-3', 'mat', 'accent-soft'])('keeps text and controls legible on %s', bg => {
    for (const fg of ['text-1', 'copy', 'text-2', 'text-3', 'accent', 'accent-text', 'agent', 'ok', 'warn', 'danger']) {
      expect(contrast(fg, bg, theme), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrast('control-edge', bg, theme)).toBeGreaterThanOrEqual(3);
  });

  it('keeps status tags, solid buttons and overlays at AA', () => {
    for (const status of ['agent', 'ok', 'warn', 'danger']) {
      expect(contrast(status, `${status}-soft`, theme), status).toBeGreaterThanOrEqual(4.5);
    }
    for (const bg of ['accent-strong', 'accent-hi', 'accent-pressed', 'danger-strong', 'danger-hi', 'danger-pressed']) {
      expect(contrast('on-accent', bg, theme), bg).toBeGreaterThanOrEqual(4.5);
    }
    expect(token('ring-paper', theme)).toBe(token('bg-0', theme));
    expect(token('on-image', theme)).toBe('#ffffff');
    expect(contrast('on-image', 'lightbox', theme)).toBeGreaterThanOrEqual(4.5);
    expect(imageContrast(theme)).toBeGreaterThanOrEqual(4.5);
  });
});

describe('components.css hygiene', () => {
  const components = styles.filter(rule => rule.file === 'src/ui/components.css');
  it('only defines ui- classes and never styles legacy icons or native disclosures', () => {
    const selectors = components.flatMap(rule => rule.selectors).join(', ');
    expect(selectors).not.toMatch(/\.ui-icon\b|details > summary/);
    for (const [, name] of selectors.matchAll(/\.([\w-]+)/g)) expect(name).toMatch(/^ui-/);
  });

  it('keeps ghost buttons invisible when off, errors red on focus, and overlays light on artwork', () => {
    const paint = (selector: string) => Object.fromEntries(components
      .filter(rule => rule.selectors.includes(selector))
      .flatMap(rule => rule.declarations.map(({ property, value }) => [property, value])));
    for (const variant of ['ghost', 'danger-ghost']) {
      expect(paint(`.ui-btn--${variant}:is(:disabled, .ui-btn--off)`)).toMatchObject({ background: 'transparent', 'border-color': 'transparent' });
    }
    expect(paint('.ui-input--invalid:focus')['box-shadow']).toBe('var(--ui-danger-ring)');
    expect(paint('.ui-iconbtn--overlay')).toMatchObject({ color: 'var(--ui-on-image)', background: 'var(--ui-image-scrim)' });
  });

  it('uses only variables from the UI palette', () => {
    for (const { value } of components.flatMap(rule => rule.declarations)) {
      for (const [, name] of value.matchAll(/var\(\s*(--[\w-]+)/g)) expect(palettes.light.has(name), name).toBe(true);
    }
  });
});
