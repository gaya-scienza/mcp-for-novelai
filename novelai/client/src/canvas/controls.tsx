import { createContext, useContext, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import clsx from 'clsx';
import { Icon, MenuButton, UiPortal, type IconName, type MenuEntry } from '../ui';
import { localizedDesktopOptionLabel } from '../i18n';

/**
 * Small controls of the manuscript: a section with a header, a slider with its number, a number
 * field that commits on blur or Enter (the old CommittedNumberInput rule: typing 1024 never commits 1 first), a select
 * built on the UI kit's menu, and an anchored popover. Text comes from the callers (src/ui/canvas.strings.ts).
 */

/** Only the five manuscript headings register jump targets. Inpaint and the drawer are independent. */
export type ParagraphId = 'cv-prompt' | 'cv-style' | 'cv-characters' | 'cv-neg' | 'cv-references';
export const ParagraphIndex = createContext<Map<string, () => void> | null>(null);

interface SectionProps {
  title?: ReactNode;
  /** Supply a summary for a foldable section; compact sections start folded only while empty. */
  summary?: string;
  compact?: boolean;
  badge?: ReactNode;
  headerControl?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
  className?: string;
  changed?: boolean;
  testId?: string;
}

export function Section({ title, badge, headerControl, actions, children, className, changed, testId, summary, compact }: SectionProps) {
  const node = useRef<HTMLElement>(null);
  const index = useContext(ParagraphIndex);
  const [fold, setFold] = useState<boolean>();
  const canFold = summary !== undefined;
  const folded = canFold && (fold ?? (!!compact && !summary.trim() && !changed));
  useLayoutEffect(() => {
    if (!index || !testId) return;
    index.set(testId, () => {
      if (canFold) setFold(false);
      requestAnimationFrame(() => {
        const behavior = document.documentElement.classList.contains('motion-reduced') ? 'instant' : 'smooth';
        node.current?.scrollIntoView({ behavior, block: 'start', inline: 'nearest' });
      });
    });
    return () => { index.delete(testId); };
  }, [index, testId, canFold]);
  const preview = folded && summary.trim();
  return <section ref={node} onFocusCapture={compact ? event => { if (event.target instanceof HTMLTextAreaElement) setFold(false); } : undefined} className={clsx('cv-sec', changed && 'cv-changed', folded && 'is-folded', className)} data-testid={testId}>
    {title !== undefined || badge || headerControl || actions ? <div className="cv-sh">
      {title !== undefined && <h2 className="cv-sh-t">{canFold
        ? <button className="cv-fold" type="button" aria-expanded={!folded} onClick={() => setFold(!folded)}>
          <Icon name={folded ? 'right' : 'down'} size={13} />{title}
        </button> : title}</h2>}
      {badge}
      {preview ? <button className="cv-summary" type="button" onClick={() => setFold(false)}>{summary.slice(0, 120)}</button> : <>
        {!folded && headerControl}
        {actions && <div className="cv-sh-a" onClickCapture={folded ? () => setFold(false) : undefined}>{actions}</div>}
      </>}
    </div> : null}
    {!folded && children}
  </section>;
}

/** A label with its value on the right, above a control. */
export function Labeled({ label, value, children }: { label: ReactNode; value?: ReactNode; children: ReactNode }) {
  return <div className="cv-pf">
    <div className="cv-pf-l"><span>{label}</span>{value !== undefined ? <b className="ui-num">{value}</b> : null}</div>
    {children}
  </div>;
}

/** The text a committed number field shows for a value. */
const show = (value: number) => Number.isFinite(value) ? String(value) : '';

/** A number input that keeps a draft while typing and commits normalize(draft) on blur or Enter; Escape reverts. */
export function NumberField({ value, onCommit, normalize = next => next, min, max, step = 1, label, className, disabled }: {
  value: number; onCommit(next: number): void; normalize?: (next: number) => number; min?: number; max?: number; step?: number; label: string; className?: string; disabled?: boolean;
}) {
  const [draft, setDraft] = useState(show(value));
  useEffect(() => { setDraft(show(value)); }, [value]);
  const commit = (draft: string) => {
    const parsed = Number(draft);
    const next = draft.trim() !== '' && Number.isFinite(parsed) ? normalize(parsed) : value;
    setDraft(show(next));
    if (next !== value) onCommit(next);
  };
  return <input className={clsx('ui-input cv-num ui-num', className)} type="number" inputMode="decimal" aria-label={label} value={draft} min={min} max={max} step={step} disabled={disabled}
    onChange={event => setDraft(event.target.value)} onBlur={event => commit(event.currentTarget.value)}
    onKeyDown={event => {
      if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); }
      else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); event.currentTarget.value = show(value); event.currentTarget.blur(); }
    }} />;
}

/** A range slider whose value is shown on the right of its label (and can be typed into the small field). */
export function SliderField({ label, value, min, max, step, onChange, format, testId, normalize, disabled, title, inline }: {
  label: string; value: number; min: number; max: number; step: number; onChange(next: number): void; format?: (value: number) => string; testId?: string; normalize?: (next: number) => number;
  /** Shown but fixed (for example by Medium effort); title says why. */
  disabled?: boolean; title?: string; inline?: boolean;
}) {
  const percent = max > min ? Math.min(100, Math.max(0, ((value - min) / (max - min)) * 100)) : 0;
  const clamp = normalize ?? ((next: number) => Math.min(max, Math.max(min, next)));
  return <div className={clsx('cv-pf cv-slider-field', inline && 'cv-slider-field--inline')} data-testid={testId} title={title} data-disabled={disabled ? 'true' : undefined}>
    <div className="cv-pf-l"><span>{label}</span>
      <NumberField className="cv-slider-num" label={label} value={value} min={min} max={max} step={step} normalize={clamp} onCommit={onChange} disabled={disabled} />
    </div>
    <input className="cv-range" type="range" aria-label={label} aria-valuetext={format ? format(value) : undefined} min={min} max={max} step={step} value={value} disabled={disabled}
      style={{ ['--cv-fill' as string]: `${percent}%` }} onChange={event => onChange(Number(event.target.value))} />
  </div>;
}

/** "NAI Diffusion V5 Full（最新完整模型）" → name and hint, so the trigger shows the short name. */
export function splitOptionLabel(label: string): { name: string; hint: string } {
  const match = /^(.+?)\s*[\uff08(]([^\uff09)]+)[\uff09)]$/.exec(label);
  return match ? { name: match[1].trim(), hint: match[2].trim() } : { name: label, hint: '' };
}
/** A model / sampler / preset option in the interface language (the old option labels of src/i18n.ts). */
export function optionLabel(language: unknown, value: string | number, fallback: string) {
  return splitOptionLabel(localizedDesktopOptionLabel(language, value, fallback));
}

export interface SelectOption<T extends string | number> { value: T; label: string; triggerLabel?: string; hint?: string; disabled?: boolean }

/** A select: a button showing the chosen label, opening a menu of the options (checked one marked). */
export function Select<T extends string | number>({ value, options, onChange, label, className, disabled, testId, placement = 'bottom-start' }: {
  value: T; options: Array<SelectOption<T>>; onChange(next: T): void; label: string; className?: string; disabled?: boolean; testId?: string; placement?: 'bottom-start' | 'bottom-end' | 'top-start' | 'top-end';
}) {
  const current = options.find(option => option.value === value);
  const entries: MenuEntry[] = options.map(option => ({ id: String(option.value), label: option.label, hint: option.hint, disabled: option.disabled, checked: option.value === value, onSelect: () => onChange(option.value) }));
  return <MenuButton entries={entries} label={label} placement={placement} minWidth={220}>
    {trigger => <button {...trigger} type="button" className={clsx('ui-input cv-select', className)} aria-label={label} title={current?.label} disabled={disabled} data-testid={testId} data-value={String(value)}>
      <span>{current?.triggerLabel ?? current?.label ?? String(value)}</span><Icon name="down" size={14} />
    </button>}
  </MenuButton>;
}

/** A small ghost action in a section header. */
export function HeadAction({ icon, children, onClick, title, disabled, testId, pressed, buttonRef }: { icon?: IconName; children: ReactNode; onClick(): void; title?: string; disabled?: boolean; testId?: string; pressed?: boolean; buttonRef?: RefObject<HTMLButtonElement | null> }) {
  return <button ref={buttonRef} type="button" className={clsx('cv-hact', pressed && 'is-on')} onClick={onClick} title={title} disabled={disabled} data-testid={testId} aria-pressed={pressed}>
    {icon ? <Icon name={icon} size={13} /> : null}{children}
  </button>;
}

/**
 * A panel anchored under (or above) a trigger, in the shared portal: closes on Escape, on a pointer press outside it
 * and its trigger. It repositions on resize. Used where a menu's plain items are not enough (preview images).
 */
export function Popover({ open, onClose, anchor, children, label, width = 320, className, placement = 'bottom-start' }: {
  open: boolean; onClose(): void; anchor: RefObject<HTMLElement | null>; children: ReactNode; label: string; width?: number; className?: string; placement?: 'bottom-start' | 'bottom-end';
}) {
  if (!open) return null;
  return <UiPortal><PopoverSurface onClose={onClose} anchor={anchor} label={label} width={width} className={className} placement={placement}>{children}</PopoverSurface></UiPortal>;
}

/** Place material pickers to the left of the binding, not over the words being edited. */
export function popoverPosition(rect: Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>, width: number, height: number,
  viewport: { width: number; height: number }, placement: 'bottom-start' | 'bottom-end', binding?: number) {
  const margin = 8;
  const available = Math.max(0, viewport.width - margin * 2);
  const clampLeft = (left: number, size: number) => Math.max(margin, Math.min(left, viewport.width - size - margin));
  if (binding !== undefined) {
    const size = Math.min(available, Math.max(280, binding - margin * 2), Math.min(380, width));
    const maxHeight = Math.min(560, viewport.height - margin * 2);
    const top = Math.max(margin, Math.min(rect.top - 12, viewport.height - margin - maxHeight));
    return { top, left: clampLeft(binding - size - margin, size), width: size, maxHeight };
  }
  const size = Math.min(width, available);
  const below = viewport.height - rect.bottom - margin - 4, above = rect.top - margin - 4;
  const up = height > below && above > below;
  const maxHeight = Math.max(0, up ? above : below);
  const top = up ? Math.max(margin, rect.top - 4 - Math.min(height, maxHeight)) : rect.bottom + 4;
  return { top, left: clampLeft(placement === 'bottom-end' ? rect.right - size : rect.left, size), width: size, maxHeight };
}

function PopoverSurface({ onClose, anchor, children, label, width, className, placement }: { onClose(): void; anchor: RefObject<HTMLElement | null>; children: ReactNode; label: string; width: number; className?: string; placement: 'bottom-start' | 'bottom-end' }) {
  const panel = useRef<HTMLDivElement | null>(null);
  const [position, setPosition] = useState<ReturnType<typeof popoverPosition> | null>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const place = useCallback(() => {
    const trigger = anchor.current;
    const node = panel.current;
    if (!trigger || !node) return;
    const binding = trigger.closest('.cv-right')?.getBoundingClientRect().left;
    const next = popoverPosition(trigger.getBoundingClientRect(), width, node.offsetHeight,
      { width: window.innerWidth, height: window.innerHeight }, placement, binding);
    setPosition(previous => previous && previous.top === next.top && previous.left === next.left && previous.maxHeight === next.maxHeight && previous.width === next.width ? previous : next);
  }, [anchor, placement, width]);
  useLayoutEffect(() => {
    place();
    const observer = new ResizeObserver(place);
    observer.observe(panel.current!);
    return () => observer.disconnect();
  }, [place]);
  useEffect(() => {
    const down = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element) || panel.current?.contains(target) || anchor.current?.contains(target)) return;
      if (target.closest('.ui-menu, [data-ui-portal]')) return;
      closeRef.current();
    };
    // MenuButton's React handler handles and stops Escape before this document bubble listener.
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || document.querySelector('.ui-menu, [data-ui-portal]')) return;
      event.preventDefault(); closeRef.current(); anchor.current?.focus({ preventScroll: true });
    };
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('keydown', key);
    window.addEventListener('resize', place);
    return () => {
      document.removeEventListener('pointerdown', down, true);
      document.removeEventListener('keydown', key);
      window.removeEventListener('resize', place);
    };
  }, [anchor, place]);
  return <div ref={panel} role="dialog" aria-label={label} className={clsx('cv-pop', className)}
    style={{ position: 'fixed', width, ...position, visibility: position ? undefined : 'hidden' }}>
    {children}
  </div>;
}
