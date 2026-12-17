import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import clsx from 'clsx';
import { Icon } from '../ui';
import { useUiText } from '../ui/i18n';
import { fmtCount } from '../text-utils';
import { localizedCategoryLabel, tagDescription } from '../prompt-data';
import { rememberTagSuggestions, useTagMetaMap } from '../tag-gloss';
import type { TagSuggestion } from '../types';
import type { PromptCaret } from './prompt-caret';
import {
  appendPromptEntry,
  compactWeightBadge,
  editPromptBlockText,
  isNeutral,
  movePromptBlock,
  parsePromptBlocks,
  removePromptBlock,
  setPromptBlockMultiplier,
  stepPromptBlockWeight,
  weightMultiplier,
  type PromptBlock,
} from './prompt-blocks';
import { usePromptView } from './prompt-view';

const CATEGORY_CLASS: Record<number, string | undefined> = {
  1: 'is-cat-artist',
  3: 'is-cat-work',
  4: 'is-cat-char',
  5: 'is-cat-meta',
};

export interface PromptBlockEditorProps {
  value: string;
  onChange: (next: string) => void;
  model: string;
  autoComplete: boolean;
  placeholder?: string;
  ariaLabel?: string;
  testId?: string;
  caret?: PromptCaret;
  /** Extract standalone `artist:...` blocks into dedicated sliders (used in StyleSection). */
  extractArtists?: boolean;
  /** Compact layout without separate `+ Sentence` pill (used in negative prompt). */
  allowProse?: boolean;
}

export function PromptBlockEditor({
  value,
  onChange,
  model,
  autoComplete,
  placeholder,
  ariaLabel,
  testId,
  caret,
  extractArtists = false,
  allowProse = true,
}: PromptBlockEditorProps) {
  const { t, lang, language } = useUiText();
  const glossOn = usePromptView((state) => state.gloss) && lang === 'zh';
  const blocks = useMemo(() => parsePromptBlocks(value, { extractArtists }), [value, extractArtists]);
  const artists = useMemo(
    () => blocks.map((block, index) => ({ block, index })).filter((entry) => entry.block.kind === 'artist'),
    [blocks],
  );
  const flowBlocks = useMemo(
    () => blocks.map((block, index) => ({ block, index })).filter((entry) => entry.block.kind !== 'artist'),
    [blocks],
  );
  // Split trailing prose blocks so the inline `+ Tag…` slot sits naturally right at the end of the tag chips!
  const splitTailProseAt = useMemo(() => {
    let cut = flowBlocks.length;
    while (cut > 0 && flowBlocks[cut - 1].block.kind === 'prose') cut--;
    return cut;
  }, [flowBlocks]);
  const headFlow = useMemo(() => flowBlocks.slice(0, splitTailProseAt), [flowBlocks, splitTailProseAt]);
  const tailProse = useMemo(() => flowBlocks.slice(splitTailProseAt), [flowBlocks, splitTailProseAt]);

  const tagCores = useMemo(
    () => blocks.filter((b) => b.kind !== 'prose' && !b.isGroup).map((b) => b.core),
    [blocks],
  );
  const metaMap = useTagMetaMap(tagCores, true);

  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [addingProse, setAddingProse] = useState(false);
  const [proseDraft, setProseDraft] = useState('');
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dropTarget, setDropTarget] = useState<number | null>(null);

  const chipRefs = useRef<Map<number, HTMLElement>>(new Map());
  const addInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (selectedIndex !== null && selectedIndex >= blocks.length) {
      setSelectedIndex(blocks.length ? blocks.length - 1 : null);
    }
    if (editingIndex !== null && editingIndex >= blocks.length) {
      setEditingIndex(null);
    }
  }, [blocks.length, selectedIndex, editingIndex]);

  function selectBlock(index: number | null) {
    setSelectedIndex(index);
    if (index !== null && blocks[index] && caret) {
      caret.track(value, blocks[index].start, blocks[index].end);
    }
  }

  function startEditing(index: number) {
    const target = blocks[index];
    if (!target) return;
    setSelectedIndex(index);
    setEditingIndex(index);
    setEditDraft(target.kind === 'artist' ? (target.artistName ?? target.core) : target.core);
  }

  function commitEdit(index: number, nextText: string) {
    setEditingIndex(null);
    const next = editPromptBlockText(value, blocks, index, nextText);
    if (next !== value) onChange(next);
  }

  function handleStepWeight(index: number, delta: -1 | 0 | 1) {
    const target = blocks[index];
    if (!target) return;
    const next = stepPromptBlockWeight(value, target, delta);
    if (next !== null && next !== value) onChange(next);
  }

  function handleRemove(index: number, focusNeighbor = false) {
    const next = removePromptBlock(value, blocks, index);
    const nextIdx = blocks.length <= 1 ? null : Math.min(index, blocks.length - 2);
    setSelectedIndex(focusNeighbor ? nextIdx : null);
    onChange(next);
    if (focusNeighbor) {
      requestAnimationFrame(() => {
        if (nextIdx !== null) chipRefs.current.get(nextIdx)?.focus();
        else addInputRef.current?.focus();
      });
    }
  }

  function handleChipKeyDown(index: number, e: KeyboardEvent<HTMLElement>) {
    if (editingIndex === index) return;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      e.stopPropagation();
      const prev = Math.max(0, index - 1);
      selectBlock(prev);
      chipRefs.current.get(prev)?.focus();
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      e.stopPropagation();
      if (index + 1 < blocks.length) {
        selectBlock(index + 1);
        chipRefs.current.get(index + 1)?.focus();
      } else {
        selectBlock(null);
        addInputRef.current?.focus();
      }
    } else if (e.key === 'ArrowUp' || e.key === '+' || e.key === '=') {
      e.preventDefault();
      handleStepWeight(index, 1);
    } else if (e.key === 'ArrowDown' || e.key === '-') {
      e.preventDefault();
      handleStepWeight(index, -1);
    } else if (e.key === '0') {
      e.preventDefault();
      handleStepWeight(index, 0);
    } else if (e.key === 'Backspace' || e.key === 'Delete') {
      e.preventDefault();
      handleRemove(index, true);
    } else if (e.key === 'Enter' || e.key === 'F2') {
      e.preventDefault();
      startEditing(index);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      selectBlock(null);
    }
  }

  function handleDragStart(index: number, e: DragEvent<HTMLElement>) {
    setDragIndex(index);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', blocks[index]?.raw ?? '');
  }

  function handleDrop(targetIdx: number, e: DragEvent<HTMLElement>) {
    e.preventDefault();
    const from = dragIndex;
    setDragIndex(null);
    setDropTarget(null);
    if (from === null || from === targetIdx) return;
    const next = movePromptBlock(value, blocks, from, targetIdx);
    if (next !== value) {
      onChange(next);
      setSelectedIndex(targetIdx);
    }
  }

  return (
    <div
      className={clsx('cv-beditor', glossOn && 'has-gloss')}
      data-testid={testId ? `${testId}-blocks` : undefined}
      aria-label={ariaLabel}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          selectBlock(null);
          addInputRef.current?.focus();
        }
      }}
    >
      {artists.length > 0 && (
        <div className="cv-amixer" data-testid="cv-artist-mixer">
          {artists.map(({ block, index }) => (
            <ArtistSliderRow
              key={`${index}-${block.core}`}
              block={block}
              onMultiplier={(mult) => onChange(setPromptBlockMultiplier(value, block, mult))}
              onRename={(name) => commitEdit(index, name)}
              onRemove={() => handleRemove(index)}
            />
          ))}
        </div>
      )}

      <div className="cv-bflow">
        {headFlow.map(({ block, index }) => {
          if (block.kind === 'prose') {
            return (
              <ProseBlockRow
                key={`prose-${index}-${block.start}`}
                block={block}
                placeholder={t('cv.block.prosePlaceholder')}
                onCommit={(nextText) => commitEdit(index, nextText)}
                onRemove={() => handleRemove(index)}
              />
            );
          }

          if (editingIndex === index) {
            return (
              <InlineTagEdit
                key={`edit-${index}`}
                initial={editDraft}
                onCommit={(next) => commitEdit(index, next)}
                onCancel={() => setEditingIndex(null)}
              />
            );
          }

          const meta = metaMap.get(block.core);
          const catClass = block.artistName ? 'is-cat-artist' : meta ? CATEGORY_CLASS[meta.category] : undefined;
          const badge = compactWeightBadge(block.weight);
          const mult = weightMultiplier(block.weight);
          const selected = selectedIndex === index;
          const zh = glossOn && !block.isGroup ? meta?.zh : undefined;

          return (
            <div
              key={`tag-${index}-${block.core}-${block.start}`}
              ref={(node) => {
                if (node) chipRefs.current.set(index, node);
                else chipRefs.current.delete(index);
              }}
              role="button"
              tabIndex={0}
              draggable
              data-block-chip="true"
              data-testid="cv-tag-chip"
              data-tag={block.core}
              className={clsx(
                'cv-btag',
                catClass,
                selected && 'is-selected',
                !isNeutral(block.weight) && (mult > 1 ? 'is-up' : 'is-down'),
                dropTarget === index && 'is-drop-target',
                zh && 'has-zh',
              )}
              title={meta?.zh && !glossOn ? `${block.core} · ${meta.zh}` : block.raw}
              onClick={(e) => {
                e.stopPropagation();
                selectBlock(selected ? null : index);
              }}
              onDoubleClick={(e) => {
                e.stopPropagation();
                startEditing(index);
              }}
              onKeyDown={(e) => handleChipKeyDown(index, e)}
              onDragStart={(e) => handleDragStart(index, e)}
              onDragOver={(e) => {
                if (dragIndex === null || dragIndex === index) return;
                e.preventDefault();
                setDropTarget(index);
              }}
              onDragLeave={() => {
                if (dropTarget === index) setDropTarget(null);
              }}
              onDrop={(e) => handleDrop(index, e)}
              onDragEnd={() => {
                setDragIndex(null);
                setDropTarget(null);
              }}
            >
              <span className="cv-btag-body">
                <span className="cv-btag-en">
                  {block.isGroup && <i className="cv-btag-grp" aria-hidden="true">⧉</i>}
                  {block.core}
                </span>
                {zh && <small className="cv-btag-zh">{zh}</small>}
              </span>

              {selected ? (
                <WeightScrubber
                  badge={badge || '1.00×'}
                  hasWeight={!isNeutral(block.weight)}
                  tag={block.core}
                  onStep={(delta) => handleStepWeight(index, delta)}
                  onRemove={() => handleRemove(index, true)}
                />
              ) : (
                <>
                  {badge && <em className="cv-btag-w ui-num">{badge}</em>}
                  <button
                    type="button"
                    className="cv-btag-x"
                    tabIndex={-1}
                    aria-label={t('cv.block.remove', { tag: block.core })}
                    onClick={(e) => {
                      e.stopPropagation();
                      handleRemove(index);
                    }}
                  >
                    <Icon name="x" size={11} />
                  </button>
                </>
              )}
            </div>
          );
        })}

        <InlineTagAdder
          inputRef={addInputRef}
          model={model}
          language={language}
          autoComplete={autoComplete}
          placeholder={placeholder ?? t('cv.block.add')}
          hasBlocks={blocks.length > 0}
          onAdd={(entry, asProse) => onChange(appendPromptEntry(value, entry, { asProse }))}
          onBackspaceEmpty={() => {
            if (headFlow.length > 0) {
              const lastIdx = headFlow[headFlow.length - 1].index;
              selectBlock(lastIdx);
              chipRefs.current.get(lastIdx)?.focus();
            }
          }}
        />

        {allowProse && !addingProse && (
          <button
            type="button"
            className="cv-bprose-btn"
            onClick={() => {
              setProseDraft('');
              setAddingProse(true);
            }}
          >
            <Icon name="plus" size={11} />
            {t('cv.block.addProse')}
          </button>
        )}

        {tailProse.map(({ block, index }) => (
          <ProseBlockRow
            key={`prose-${index}-${block.start}`}
            block={block}
            placeholder={t('cv.block.prosePlaceholder')}
            onCommit={(nextText) => commitEdit(index, nextText)}
            onRemove={() => handleRemove(index)}
          />
        ))}

        {addingProse && (
          <div className="cv-bprose is-new">
            <textarea
              autoFocus
              rows={2}
              value={proseDraft}
              placeholder={t('cv.block.prosePlaceholder')}
              onChange={(e) => setProseDraft(e.target.value)}
              onBlur={() => {
                const clean = proseDraft.trim();
                setAddingProse(false);
                setProseDraft('');
                if (clean) onChange(appendPromptEntry(value, clean, { asProse: true }));
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  setAddingProse(false);
                  setProseDraft('');
                } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  e.currentTarget.blur();
                }
              }}
            />
          </div>
        )}
      </div>
    </div>
  );
}

function WeightScrubber({
  badge,
  hasWeight,
  tag,
  onStep,
  onRemove,
}: {
  badge: string;
  hasWeight: boolean;
  tag: string;
  onStep: (delta: -1 | 0 | 1) => void;
  onRemove: () => void;
}) {
  const { t } = useUiText();
  const dragX = useRef<number | null>(null);
  const moved = useRef(false);

  function onPointerDown(e: PointerEvent<HTMLSpanElement>) {
    if (e.button !== 0) return;
    e.stopPropagation();
    dragX.current = e.clientX;
    moved.current = false;
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function onPointerMove(e: PointerEvent<HTMLSpanElement>) {
    if (dragX.current === null || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const dx = e.clientX - dragX.current;
    if (Math.abs(dx) >= 12) {
      const steps = Math.trunc(dx / 12);
      dragX.current += steps * 12;
      moved.current = true;
      onStep(steps > 0 ? 1 : -1);
    }
  }
  function onPointerUp(e: PointerEvent<HTMLSpanElement>) {
    if (dragX.current !== null && !moved.current && hasWeight) {
      e.stopPropagation();
      onStep(0);
    }
    dragX.current = null;
  }

  return (
    <span className="cv-btag-tools" onClick={(e) => e.stopPropagation()}>
      <button type="button" aria-label={t('cv.weightDown', { tag })} onClick={() => onStep(-1)}>−</button>
      <span
        className="cv-btag-scrub ui-num"
        title={hasWeight ? t('cv.weightReset', { tag }) : undefined}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
      >
        {badge}
      </span>
      <button type="button" aria-label={t('cv.weightUp', { tag })} onClick={() => onStep(1)}>+</button>
      <button type="button" className="cv-btag-del" aria-label={t('cv.block.remove', { tag })} onClick={onRemove}>
        <Icon name="x" size={11} />
      </button>
    </span>
  );
}

function InlineTagEdit({
  initial,
  onCommit,
  onCancel,
}: {
  initial: string;
  onCommit: (next: string) => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState(initial);
  return (
    <input
      autoFocus
      className="cv-btag-edit"
      value={text}
      size={Math.max(6, text.length + 2)}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => onCommit(text)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          onCommit(text);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          onCancel();
        }
      }}
    />
  );
}

function ProseBlockRow({
  block,
  placeholder,
  onCommit,
  onRemove,
}: {
  block: PromptBlock;
  placeholder: string;
  onCommit: (next: string) => void;
  onRemove: () => void;
}) {
  const { t } = useUiText();
  const [draft, setDraft] = useState(block.core);
  useEffect(() => {
    setDraft(block.core);
  }, [block.core]);

  return (
    <div className="cv-bprose" data-testid="cv-prose-block">
      <textarea
        rows={1}
        value={draft}
        placeholder={placeholder}
        aria-label={placeholder}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          if (draft.trim() !== block.core.trim()) onCommit(draft);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            setDraft(block.core);
            e.currentTarget.blur();
          }
        }}
      />
      <button
        type="button"
        className="cv-bprose-x"
        aria-label={t('cv.block.remove', { tag: block.core.slice(0, 24) })}
        onClick={onRemove}
      >
        <Icon name="x" size={12} />
      </button>
    </div>
  );
}

function ArtistSliderRow({
  block,
  onMultiplier,
  onRename,
  onRemove,
}: {
  block: PromptBlock;
  onMultiplier: (mult: number) => void;
  onRename: (name: string) => void;
  onRemove: () => void;
}) {
  const { t } = useUiText();
  const mult = Math.round(weightMultiplier(block.weight) * 100) / 100;
  const min = Math.min(0.1, Math.floor(mult * 10) / 10);
  const max = Math.max(2.2, Math.ceil(mult * 10) / 10);
  const pct = max > min ? Math.min(100, Math.max(0, ((mult - min) / (max - min)) * 100)) : 50;
  const neutralPct = max > min ? Math.min(100, Math.max(0, ((1 - min) / (max - min)) * 100)) : 50;
  const [editingName, setEditingName] = useState(false);
  const [editingNum, setEditingNum] = useState(false);
  const [numDraft, setNumDraft] = useState(mult.toFixed(2));
  useEffect(() => {
    setNumDraft(mult.toFixed(2));
  }, [mult]);

  const name = block.artistName ?? block.core;

  return (
    <div className="cv-arow" data-testid="cv-artist-row" data-artist={name}>
      {editingName ? (
        <input
          autoFocus
          className="cv-arow-edit"
          defaultValue={name}
          onBlur={(e) => {
            setEditingName(false);
            if (e.currentTarget.value.trim() && e.currentTarget.value.trim() !== name) {
              onRename(e.currentTarget.value.trim());
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
            else if (e.key === 'Escape') {
              e.preventDefault();
              setEditingName(false);
            }
          }}
        />
      ) : (
        <button
          type="button"
          className="cv-arow-name"
          title={block.raw}
          onDoubleClick={() => setEditingName(true)}
          onClick={() => setEditingName(true)}
        >
          {name}
        </button>
      )}

      <div className="cv-arow-track" style={{ ['--cv-neutral' as string]: `${neutralPct}%` }}>
        <i className="cv-arow-tick" aria-hidden="true" />
        <input
          type="range"
          className="cv-range cv-arow-range"
          min={min}
          max={max}
          step={0.05}
          value={mult}
          aria-label={name}
          style={{ ['--cv-fill' as string]: `${pct}%` }}
          onDoubleClick={() => onMultiplier(1)}
          onChange={(e) => onMultiplier(Number(e.target.value))}
        />
      </div>

      {editingNum ? (
        <input
          autoFocus
          className="cv-arow-num-in ui-num"
          value={numDraft}
          onChange={(e) => setNumDraft(e.target.value)}
          onBlur={() => {
            setEditingNum(false);
            const parsed = Number(numDraft);
            if (Number.isFinite(parsed) && Math.abs(parsed) <= 10) onMultiplier(parsed);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
            else if (e.key === 'Escape') {
              e.preventDefault();
              setEditingNum(false);
            }
          }}
        />
      ) : (
        <button
          type="button"
          className={clsx('cv-arow-num ui-num', mult > 1 && 'is-up', mult < 1 && 'is-down')}
          onClick={() => setEditingNum(true)}
          title={t('cv.weightReset', { tag: name })}
        >
          {mult.toFixed(2)}×
        </button>
      )}

      <button
        type="button"
        className="cv-arow-x"
        aria-label={t('cv.block.remove', { tag: name })}
        onClick={onRemove}
      >
        <Icon name="x" size={12} />
      </button>
    </div>
  );
}

function InlineTagAdder({
  inputRef,
  model,
  language,
  autoComplete,
  placeholder,
  hasBlocks,
  onAdd,
  onBackspaceEmpty,
}: {
  inputRef: React.RefObject<HTMLInputElement | null>;
  model: string;
  language?: string;
  autoComplete: boolean;
  placeholder: string;
  hasBlocks: boolean;
  onAdd: (entry: string, asProse?: boolean) => void;
  onBackspaceEmpty: () => void;
}) {
  const [draft, setDraft] = useState('');
  const [suggestions, setSuggestions] = useState<TagSuggestion[]>([]);
  const [activeIdx, setActiveIdx] = useState(0);
  const composingRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seqRef = useRef(0);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => () => {
    seqRef.current++;
    if (timerRef.current) clearTimeout(timerRef.current);
  }, []);

  useLayoutEffect(() => {
    const menu = listRef.current;
    const item = menu?.children[activeIdx] as HTMLElement | undefined;
    if (!item || !menu) return;
    if (item.offsetTop < menu.scrollTop) menu.scrollTop = item.offsetTop;
    else if (item.offsetTop + item.offsetHeight > menu.scrollTop + menu.clientHeight) {
      menu.scrollTop = item.offsetTop + item.offsetHeight - menu.clientHeight;
    }
  }, [activeIdx, suggestions]);

  function clearLookup() {
    seqRef.current++;
    if (timerRef.current) clearTimeout(timerRef.current);
    setSuggestions([]);
  }

  function commit(text: string) {
    const clean = text.trim().replace(/^,+|,+$/g, '').trim();
    clearLookup();
    setDraft('');
    if (!clean) return;
    const words = clean.split(/\s+/).length;
    const isSentence = !clean.includes(',') && !/::|[{}\[\]_]/.test(clean) && (words >= 6 || /[.!?\u3002\uff01\uff1f]$/.test(clean));
    onAdd(clean, isSentence);
  }

  function handleChange(e: ChangeEvent<HTMLInputElement>) {
    const val = e.target.value;
    // Committing immediately when user types a top-level ASCII comma (not inside brackets or w::...::) or pastes multiple tags.
    if (!composingRef.current && val.includes(',') && !/[{\[(]/.test(val) && !/::/.test(val)) {
      const parts = val.split(',');
      const last = parts.pop() ?? '';
      const completed = parts.map((p) => p.trim()).filter(Boolean);
      if (completed.length) {
        onAdd(completed.join(', '));
        setDraft(last.trimStart());
        clearLookup();
        return;
      }
    }

    setDraft(val);
    clearLookup();
    setActiveIdx(0);
    const query = val.trim();
    if (!autoComplete || composingRef.current || query.length < 1 || query.includes(' ') && query.split(/\s+/).length > 3) {
      return;
    }

    const seq = seqRef.current;
    timerRef.current = setTimeout(async () => {
      try {
        const res = await window.naiDesktop?.suggestTags?.(model, query);
        if (seq !== seqRef.current || !res?.length || document.activeElement !== inputRef.current) return;
        rememberTagSuggestions(res);
        setActiveIdx(0);
        setSuggestions(res.slice(0, 8));
      } catch {
        if (seq === seqRef.current) setSuggestions([]);
      }
    }, 150);
  }

  function handleKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing || composingRef.current) return;
    if (suggestions.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIdx((i) => Math.min(i + 1, suggestions.length - 1));
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIdx((i) => Math.max(i - 1, 0));
        return;
      }
      if (e.key === 'Tab' || e.key === 'Enter') {
        e.preventDefault();
        commit(suggestions[activeIdx].tag);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        clearLookup();
        return;
      }
    }

    if (e.key === 'Enter' && draft.trim()) {
      e.preventDefault();
      commit(draft);
    } else if (e.key === 'Backspace' && !draft) {
      e.preventDefault();
      onBackspaceEmpty();
    } else if (e.key === 'Escape' && draft) {
      e.preventDefault();
      setDraft('');
      clearLookup();
    }
  }

  return (
    <div className={clsx('cv-badd', !hasBlocks && 'is-empty')}>
      <span className="cv-badd-plus" aria-hidden="true">+</span>
      <input
        ref={inputRef}
        type="text"
        className="cv-badd-in"
        data-testid="cv-tag-adder"
        value={draft}
        placeholder={placeholder}
        spellCheck={false}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
        onCompositionStart={() => {
          composingRef.current = true;
          clearLookup();
        }}
        onCompositionEnd={(e) => {
          composingRef.current = false;
          handleChange(e as unknown as ChangeEvent<HTMLInputElement>);
        }}
        onPaste={(e) => {
          const pasted = e.clipboardData.getData('text');
          if (pasted && (pasted.includes(',') || pasted.includes('\n'))) {
            e.preventDefault();
            const combined = draft ? `${draft}${pasted}` : pasted;
            clearLookup();
            setDraft('');
            onAdd(combined.trim());
          }
        }}
        onBlur={() => {
          setTimeout(() => {
            if (draft.trim()) commit(draft);
            else clearLookup();
          }, 150);
        }}
      />
      {suggestions.length > 0 && (
        <div ref={listRef} className="ac-dropdown cv-badd-ac">
          {suggestions.map((s, i) => (
            <button
              key={s.tag}
              type="button"
              className={clsx('ac-item', i === activeIdx && 'ac-active')}
              onMouseDown={(e) => {
                e.preventDefault();
                commit(s.tag);
              }}
              onMouseEnter={() => setActiveIdx(i)}
            >
              <span className="ac-main">
                <span className="ac-tag">{s.tag}</span>
                <span className="ac-desc">{tagDescription(s, language)}</span>
              </span>
              <span className="ac-meta">
                <span>{localizedCategoryLabel(s.category, language)}</span>
                <span>{fmtCount(s.count)}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
