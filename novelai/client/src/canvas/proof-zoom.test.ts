import { describe, expect, it } from 'vitest';
import { clampView, FIT, fitBox, maxZoom, panBy, pixelScale, toggleZoom, wheelScale, zoomAt, zoomLayout, type ZoomBox, type ZoomView } from './zoom';

const wheel = (deltaY: number, extra: Partial<WheelEvent> = {}) => wheelScale({ deltaX: 0, deltaY, deltaMode: 0, ctrlKey: false, ...extra });
// A portrait print fitted in a landscape shell: 600 × 900 inside 1000 × 900, 300 px of mat each side.
const box: ZoomBox = { shellW: 1000, shellH: 900, w: 600, h: 900 };
/** Where an image point (0..1) lands in shell coordinates. */
const project = (view: ZoomView, b: ZoomBox, u: number, v: number) => {
  const { zoom, x, y } = zoomLayout(view, b);
  return { x: (b.shellW - b.w) / 2 + x + u * b.w * zoom, y: (b.shellH - b.h) / 2 + y + v * b.h * zoom };
};

describe('continuous zoom', () => {
  it('scales by exp(-deltaY·k) in both directions, ignores a horizontal scroll and gives a pinch more travel', () => {
    expect(wheel(100)).toBeCloseTo(Math.exp(-0.15));
    expect(wheel(100)! * wheel(-100)!).toBeCloseTo(1);
    expect(wheel(-1)).toBeGreaterThan(1);
    expect(wheel(4)! * wheel(4)!).toBeCloseTo(wheel(8)!);
    expect(wheel(0, { deltaX: 40 })).toBeNull();
    expect(wheel(5, { deltaX: 40 })).toBeNull();
    expect(wheel(0)).toBeNull();
    expect(wheel(10, { ctrlKey: true })!).toBeLessThan(wheel(10)!);
    expect(wheel(3, { deltaMode: 1 })).toBeCloseTo(wheel(48)!);
  });

  it('keeps the image point under the pointer fixed, stops at fit and never shows the mat past an edge', () => {
    const point = { x: 520, y: 300 };
    const zoomed = zoomAt(FIT, 2.5, point, box, maxZoom(box, { width: 1200, height: 1800 }));
    expect(zoomed.zoom).toBe(2.5);
    // The image point that was under the pointer at fit: (520 - 200) / 600 across, 300 / 900 down.
    const under = project(zoomed, box, 320 / 600, 300 / 900);
    expect(under.x).toBeCloseTo(point.x);
    expect(under.y).toBeCloseTo(point.y);
    expect(zoomAt(zoomed, 0.5, point, box)).toBe(FIT);
    expect(zoomAt(FIT, 100, point, box, 8).zoom).toBe(8);
    // Zooming at a corner of the shell (beyond the print) pins the print's edge, not empty mat.
    const corner = zoomAt(FIT, 3, { x: 0, y: 0 }, box);
    const { x } = zoomLayout(corner, box);
    expect((box.shellW - box.w) / 2 + x).toBeLessThanOrEqual(0);
  });

  it('pans within the print and centres any axis that still fits', () => {
    const view = zoomAt(FIT, 1.5, { x: 500, y: 450 }, box);
    // 900 px wide at 1.5×, inside a 1000 px shell: x stays centred; y can travel.
    expect(panBy(view, -5000, 0, box).cx).toBe(.5);
    const top = panBy(view, 0, 5000, box), bottom = panBy(view, 0, -5000, box);
    expect(project(top, box, 0, 0).y).toBeCloseTo(0);
    expect(project(bottom, box, 0, 1).y).toBeCloseTo(box.shellH);
    expect(panBy(FIT, 100, 100, box)).toEqual(FIT);
    expect(clampView({ zoom: .2, cx: 0, cy: 1 }, box)).toEqual(FIT);
  });

  it('double click toggles fit against original pixels, or 2× for an original no larger than the print', () => {
    const at = { x: 500, y: 450 };
    expect(toggleZoom(FIT, at, box, { width: 1800, height: 2700 }).zoom).toBeCloseTo(3);
    expect(toggleZoom(FIT, at, box, { width: 640, height: 960 }).zoom).toBe(2);
    expect(toggleZoom({ zoom: 3, cx: .2, cy: .8 }, at, box, { width: 1800, height: 2700 })).toBe(FIT);
    expect(pixelScale(3, box, { width: 1800, height: 2700 })).toBeCloseTo(1);
  });

  it('one shared view stays valid on two leaves of different shapes', () => {
    const narrow = fitBox({ width: 400, height: 900 }, 400 / 900)!, wide = fitBox({ width: 1200, height: 900 }, 1200 / 900)!;
    const view = zoomAt(FIT, 4, { x: 390, y: 880 }, narrow);
    for (const leaf of [narrow, wide]) {
      const left = project(view, leaf, 0, 0), right = project(view, leaf, 1, 1);
      expect(left.x).toBeLessThanOrEqual(1e-6);
      expect(left.y).toBeLessThanOrEqual(1e-6);
      expect(right.x).toBeGreaterThanOrEqual(leaf.shellW - 1e-6);
      expect(right.y).toBeGreaterThanOrEqual(leaf.shellH - 1e-6);
    }
    expect(fitBox({ width: 0, height: 900 }, 1)).toBeUndefined();
    expect(fitBox({ width: 1000, height: 500 }, 1)).toMatchObject({ w: 500, h: 500 });
  });
});
