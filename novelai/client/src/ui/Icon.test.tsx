import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { BrandMark, Icon, ICON_NAMES } from './Icon';

describe('Icon', () => {
  it('renders every icon name as a decorative ui-glyph svg', () => {
    expect(ICON_NAMES.length).toBeGreaterThanOrEqual(70);
    for (const name of ICON_NAMES) {
      const html = renderToStaticMarkup(<Icon name={name} />);
      expect(html).toMatch(/^<svg class="ui-glyph"/);
      expect(html).toContain('viewBox="0 0 24 24"');
      expect(html).toContain('stroke-width="1.6"');
      expect(html).toContain('stroke-linecap="round"');
      expect(html).toContain('aria-hidden="true"');
      expect(html).toContain('focusable="false"');
      expect(html).not.toContain('role="img"');
      expect(html).toMatch(/<(path|rect|circle)/);
    }
  });

  it('includes the prototype set plus edit and expand', () => {
    for (const name of ['library', 'agent', 'plug', 'trash', 'starFill', 'gridS', 'terminal', 'maximize', 'edit', 'expand'] as const) {
      expect(ICON_NAMES).toContain(name);
    }
    expect(new Set(ICON_NAMES).size).toBe(ICON_NAMES.length);
  });

  it('separates the closed gear with a hub from the sun rays and crescent', () => {
    const gear = renderToStaticMarkup(<Icon name="settings" />);
    expect(gear).toMatch(/<path d="M[^M"]+[zZ]"\/><circle/);
    expect(renderToStaticMarkup(<Icon name="sun" />).match(/M/g)).toHaveLength(8);
    expect(renderToStaticMarkup(<Icon name="moon" />)).toMatch(/<path d="M[^"]+A[^"]+a[^"]+Z"/);
  });

  it('applies size and className and exposes a label when titled', () => {
    const html = renderToStaticMarkup(<Icon name="info" size={20} className="extra" title="Information" />);
    expect(html).toContain('class="ui-glyph extra"');
    expect(html).toContain('width="20"');
    expect(html).toContain('height="20"');
    expect(html).toContain('role="img"');
    expect(html).toContain('aria-label="Information"');
    expect(html).not.toContain('aria-hidden');
  });
});

describe('BrandMark', () => {
  it('renders independent monochrome silhouettes without shared paint servers', () => {
    const html = renderToStaticMarkup(<><BrandMark size={18} /><BrandMark size={64} full /></>);
    expect(html.match(/<svg /g)).toHaveLength(2);
    expect(html).not.toMatch(/Gradient|url\(|\bid=|#[a-f0-9]{6}/i);
    expect(html.match(/aria-hidden="true"/g)).toHaveLength(2);
    expect(html.match(/focusable="false"/g)).toHaveLength(2);
  });

  it('only the full variant reverses the folded plates out of a solid tile', () => {
    const mark = renderToStaticMarkup(<BrandMark size={18} />);
    const full = renderToStaticMarkup(<BrandMark size={96} full />);
    expect(mark).toContain('fill="currentColor"');
    expect(mark).not.toMatch(/<rect|<circle/);
    expect(full).toMatch(/<rect [^>]*fill="currentColor"/);
    expect(full).toContain('fill="var(--ui-on-accent)"');
    expect(full).toContain('stroke="var(--ui-on-accent)"');
    expect(full.match(/<path /g)).toHaveLength(2);
    expect(full).toContain('width="96"');
  });
});
