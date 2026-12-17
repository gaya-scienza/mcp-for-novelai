import { useEffect, type PointerEvent } from 'react';
import { create } from 'zustand';
import { shortcutsBlocked } from '../library/model';
import { persistWorkspaceState, useAppStore } from '../store';
import { supportsNAICharacterPrompts } from '../types';
import { Button } from '../ui';
import { useUiText } from '../ui/i18n';
import { useCanvasMode } from './ModeSwitch';
import { useProofData } from './proof-intent';
import { useCanvasSize } from './scope';
import './position.css';

const usePosition = create(() => false);
const close = () => usePosition.setState(false);
export function setCharacterPositioning(useCoords: boolean) {
  const { charCaptions } = useAppStore.getState();
  if (charCaptions.some(c => c.useCoords !== useCoords)) {
    useAppStore.setState({ charCaptions: charCaptions.map(c => ({ ...c, useCoords })) });
    persistWorkspaceState();
  }
}
export function openPosition() {
  setCharacterPositioning(true);
  usePosition.setState(true);
}

const clamp = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 100) / 100;
const directions = new Map([['ArrowLeft', [-1, 0]], ['ArrowRight', [1, 0]], ['ArrowUp', [0, -1]], ['ArrowDown', [0, 1]]]);
type Plate = { fileUrl: string; width: number; height: number } | null;

/** The position plane is the *next output*, not the last image or a proof. */
export function PositionOverlay({ image }: { image: Plate }) {
  const open = usePosition();
  const { active } = useProofData();
  const mode = useCanvasMode();
  const enabled = useAppStore(s => supportsNAICharacterPrompts(s.params.model) && s.charCaptions.some(c => c.useCoords));
  const visible = open && active && enabled && (mode === 't2i' || mode === 'i2i');
  useEffect(() => {
    if (!visible) { close(); return; }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing && !shortcutsBlocked(document)) close();
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [visible]);
  return visible ? <PositionPlate mode={mode} image={image} /> : null;
}

function PositionPlate({ mode, image }: { mode: 't2i' | 'i2i'; image: Plate }) {
  const { t } = useUiText();
  const captions = useAppStore(s => s.charCaptions);
  const update = useAppStore(s => s.updateCharCaption);
  const { size } = useCanvasSize(mode, useAppStore(s => s.params));
  const { width, height } = size!;
  const place = (id: string, e: PointerEvent<HTMLButtonElement>) => {
    const box = e.currentTarget.parentElement!.getBoundingClientRect();
    update(id, { x: clamp((e.clientX - box.left) / box.width), y: clamp((e.clientY - box.top) / box.height) });
  };
  return <section className="cv-position" aria-label={t('cv.chars.position')} data-testid="cv-position">
    <div className="cv-position-space">
      <div className="cv-pad" style={{ width: `min(100cqw, ${100 * width / height}cqh)`, aspectRatio: width / height }}>
        {image && image.width * height === image.height * width && <img alt="" draggable={false} src={image.fileUrl} />}
        {captions.map(({ id, x, y }, i) => <button type="button" className="cv-pad-marker" key={id} autoFocus={!i}
          data-testid={`cv-char-marker-${i + 1}`} style={{ left: `${x * 100}%`, top: `${y * 100}%` }}
          aria-label={`${t('cv.chars.marker', { n: i + 1 })} · ${t('cv.char.at', { x: x.toFixed(2), y: y.toFixed(2) })}`}
          onPointerDown={e => e.currentTarget.setPointerCapture(e.pointerId)}
          onPointerUp={e => place(id, e)}
          onPointerMove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) place(id, e); }}
          onKeyDown={e => {
            const dir = directions.get(e.key);
            if (!dir) return;
            e.preventDefault();
            const step = e.shiftKey ? 0.05 : 0.01;
            update(id, { x: clamp(x + dir[0] * step), y: clamp(y + dir[1] * step) });
          }}>{i + 1}</button>)}
      </div>
    </div>
    <footer><b>{t('cv.chars.position')}</b><span className="ui-num">{width} × {height}</span><span className="ui-muted">{t('cv.chars.customHint')}</span>
      <Button onClick={close} icon="check" data-testid="cv-position-done">{t('sel.done')}</Button></footer>
  </section>;
}
