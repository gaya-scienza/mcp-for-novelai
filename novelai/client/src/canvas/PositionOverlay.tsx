import { useEffect, useLayoutEffect, useRef, type PointerEvent } from 'react';
import { create } from 'zustand';
import { shortcutsBlocked } from '../library/model';
import { persistWorkspaceState, useAppStore } from '../store';
import { supportsNAICharacterPrompts, type CharCaption } from '../types';
import { Button } from '../ui';
import { useUiText } from '../ui/i18n';
import { useCanvasMode } from './ModeSwitch';
import { returnToCanvas, useProofData } from './proof-intent';
import { useCanvasSize } from './scope';
import { CHAR_COLOR_VARS } from './sections/characters';
import './position.css';

type Point = { x: number; y: number };
type PositionSession = { selected: string; before: CharCaption[]; after?: CharCaption[] };
const usePosition = create<PositionSession | null>(() => null);
const samePosition = (a: CharCaption, b: CharCaption) => a.x === b.x && a.y === b.y && a.useCoords === b.useCoords;

/** Cancel only changes made in this session. Prompt edits, additions and removals stay put. */
export function finishPosition(cancel = false) {
  const session = usePosition.getState();
  if (!session) return;
  usePosition.setState(null, true);
  if (!session.after) return;
  if (cancel) {
    const { charCaptions } = useAppStore.getState();
    useAppStore.setState({ charCaptions: charCaptions.map(c => {
      const before = session.before.find(item => item.id === c.id);
      const after = session.after!.find(item => item.id === c.id);
      if (!before || !after || samePosition(before, after) || !samePosition(c, after)) return c;
      return { ...c, x: before.x, y: before.y, useCoords: before.useCoords };
    }) });
  }
  persistWorkspaceState();
}

export function setCharacterPositioning(useCoords: boolean) {
  finishPosition();
  const { charCaptions } = useAppStore.getState();
  if (charCaptions.some(c => c.useCoords !== useCoords)) {
    useAppStore.setState({ charCaptions: charCaptions.map(c => ({ ...c, useCoords })) });
    persistWorkspaceState();
  }
}

export function openPosition(id?: string) {
  const session = usePosition.getState();
  const { charCaptions } = useAppStore.getState();
  const selected = id ?? session?.selected ?? charCaptions[0]?.id;
  if (!selected) return;
  if (!session) returnToCanvas();
  usePosition.setState({ ...(session ?? { before: charCaptions }), selected });
}

const clamp = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 100) / 100;
const directions = new Map([['ArrowLeft', [-1, 0]], ['ArrowRight', [1, 0]], ['ArrowUp', [0, -1]], ['ArrowDown', [0, 1]]]);
type Plate = { fileUrl: string; width: number; height: number } | null;

/** A drag displaces the initial center by the pointer delta, not by the radius of the marker. */
export function draggedPosition(start: Point & { clientX: number; clientY: number; width: number; height: number }, cursor: { clientX: number; clientY: number }) {
  return { x: clamp(start.x + (cursor.clientX - start.clientX) / start.width), y: clamp(start.y + (cursor.clientY - start.clientY) / start.height) };
}

export function moveCharacter(id: string, point: Point) {
  if (!usePosition.getState()) return;
  const { charCaptions } = useAppStore.getState();
  const target = charCaptions.find(c => c.id === id);
  const x = clamp(point.x), y = clamp(point.y);
  if (!target || (x === target.x && y === target.y)) return;
  const after = charCaptions.map(c => c.id === id ? { ...c, x, y, useCoords: true } : c.useCoords ? c : { ...c, useCoords: true });
  usePosition.setState({ after });
  useAppStore.setState({ charCaptions: after });
}

/** The position plane is the next output, not the last image or a proof. */
export function PositionOverlay({ image }: { image: Plate }) {
  const selected = usePosition(session => session?.selected);
  const { active } = useProofData();
  const mode = useCanvasMode();
  const enabled = useAppStore(s => supportsNAICharacterPrompts(s.params.model) && s.charCaptions.length > 0 && !s.manualPreparing && !s.isGenerating);
  const visible = !!selected && active && enabled && (mode === 't2i' || mode === 'i2i');
  useEffect(() => {
    if (!visible) { finishPosition(); return; }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing && !shortcutsBlocked(document)) {
        event.preventDefault(); finishPosition(true);
      }
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [visible, selected]);
  return visible ? <PositionPlate mode={mode} image={image} selected={selected} /> : null;
}

function PositionPlate({ mode, image, selected }: { mode: 't2i' | 'i2i'; image: Plate; selected: string }) {
  const { t } = useUiText();
  const captions = useAppStore(s => s.charCaptions);
  const { size } = useCanvasSize(mode, useAppStore(s => s.params));
  const { width, height } = size!;
  const active = captions.find(c => c.id === selected) ?? captions[0];
  const marker = useRef<HTMLButtonElement>(null);
  const drag = useRef<Parameters<typeof draggedPosition>[0] | null>(null);
  useLayoutEffect(() => { marker.current?.focus({ preventScroll: true }); }, [active.id]);
  const place = (id: string, e: PointerEvent<HTMLButtonElement>) => {
    if (!drag.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
    if (e.clientX !== drag.current.clientX || e.clientY !== drag.current.clientY || e.type === 'pointermove') {
      moveCharacter(id, draggedPosition(drag.current, e));
    }
  };
  return <section className="cv-position" aria-label={t('cv.chars.position')} data-testid="cv-position">
    <div className="cv-position-space">
      <div className="cv-pad" style={{ width: `min(100cqw, ${100 * width / height}cqh)`, aspectRatio: width / height }}>
        {image && image.width * height === image.height * width && <img alt="" draggable={false} src={image.fileUrl} />}
        {captions.map(({ id, x, y }, i) => <button type="button" className="cv-pad-marker" key={id} ref={active.id === id ? marker : undefined}
          data-selected={active.id === id || undefined} data-testid={`cv-char-marker-${i + 1}`}
          style={{ left: `${x * 100}%`, top: `${y * 100}%`, ['--cv-char-ink' as string]: CHAR_COLOR_VARS[i % CHAR_COLOR_VARS.length] }}
          aria-label={`${t('cv.chars.marker', { n: i + 1 })} · ${t('cv.char.at', { x: x.toFixed(2), y: y.toFixed(2) })}`}
          onFocus={() => { if (active.id !== id) openPosition(id); }}
          onPointerDown={e => {
            if (e.button !== 0) return;
            const { width, height } = e.currentTarget.parentElement!.getBoundingClientRect();
            drag.current = { x, y, width, height, clientX: e.clientX, clientY: e.clientY };
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerUp={e => place(id, e)} onLostPointerCapture={() => { drag.current = null; }}
          onPointerMove={e => place(id, e)}
          onKeyDown={e => {
            const dir = directions.get(e.key);
            if (!dir) return;
            e.preventDefault();
            const step = e.shiftKey ? 0.05 : 0.01;
            moveCharacter(id, { x: x + dir[0] * step, y: y + dir[1] * step });
          }}>{i + 1}</button>)}
      </div>
    </div>
    <footer>
      <div className="cv-position-guide"><b>{t('cv.chars.position')}</b><span className="ui-num">{width} × {height}</span><span className="ui-muted">{t('cv.chars.customHint')}</span></div>
      <div className="cv-position-pick" role="group" aria-label={t('cv.chars')}>
        {captions.map(({ id, prompt }, i) => <button type="button" className="cv-hact ui-num" key={id} title={prompt} aria-pressed={id === active.id} onClick={() => openPosition(id)}>{i + 1}</button>)}
      </div>
      <span className="ui-num">{active.x.toFixed(2)}, {active.y.toFixed(2)}</span>
      <Button onClick={() => finishPosition(true)} variant="ghost">{t('c.cancel')}</Button>
      <Button onClick={() => finishPosition()} icon="check" data-testid="cv-position-done">{t('sel.done')}</Button>
    </footer>
  </section>;
}
