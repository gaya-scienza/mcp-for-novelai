import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ChangeEvent } from "react";
import clsx from "clsx";
import { useAppStore } from "../store";
import { fmtCount, wordAtCursor } from "../text-utils";
import { localizedCategoryLabel, tagDescription } from "../prompt-data";
import { rememberTagSuggestions } from "../tag-gloss";
import type { TagSuggestion } from "../types";
import { sourceOffset, usePromptCaret, type PromptCaret } from "./prompt-caret";

// Pixel position of the caret inside a textarea (relative to the textarea's own
// top-left), via a hidden mirror element — used to anchor the autocomplete
// dropdown right under the character being typed instead of at the box bottom.
function caretCoordinates(el: HTMLTextAreaElement, position: number): { top: number; left: number; height: number } {
  const computed = window.getComputedStyle(el);
  const div = document.createElement("div");
  const copyProps = [
    "boxSizing", "width", "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth",
    "paddingTop", "paddingRight", "paddingBottom", "paddingLeft",
    "fontStyle", "fontVariant", "fontWeight", "fontStretch", "fontSize", "fontSizeAdjust",
    "lineHeight", "fontFamily", "textAlign", "textTransform", "textIndent", "letterSpacing", "wordSpacing", "tabSize",
  ] as const;
  div.style.position = "absolute";
  div.style.visibility = "hidden";
  div.style.whiteSpace = "pre-wrap";
  div.style.wordWrap = "break-word";
  div.style.overflow = "hidden";
  for (const prop of copyProps) {
    (div.style as unknown as Record<string, string>)[prop] = computed.getPropertyValue(
      prop.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase()),
    );
  }
  div.textContent = el.value.slice(0, position);
  const span = document.createElement("span");
  span.textContent = el.value.slice(position) || ".";
  div.appendChild(span);
  document.body.appendChild(div);
  const lineHeight = parseFloat(computed.lineHeight) || parseFloat(computed.fontSize) * 1.3;
  const result = {
    top: span.offsetTop + parseFloat(computed.borderTopWidth || "0"),
    left: span.offsetLeft + parseFloat(computed.borderLeftWidth || "0"),
    height: lineHeight,
  };
  document.body.removeChild(div);
  return result;
}

// The editing rail scrolls. At the bottom of a short window, open towards the
// free side of the caret and scroll the suggestions, never the manuscript.
function completionPlacement(ta: HTMLTextAreaElement, cursor: number): CSSProperties {
  const caret = caretCoordinates(ta, cursor);
  const top = caret.top - ta.scrollTop;
  const field = ta.getBoundingClientRect();
  const rail = ta.closest(".cv-scroll")!.getBoundingClientRect();
  const above = field.top + top - rail.top - 8;
  const below = rail.bottom - field.top - top - caret.height - 8;
  if (below < 260 && above > below) {
    return { top: "auto", bottom: field.height - top + 4, maxHeight: Math.min(260, above) };
  }
  return { top: top + caret.height, maxHeight: Math.min(260, below) };
}

/** Where a completion was asked for: the text and the collapsed caret. */
export interface CompletionAnchor { text: string; cursor: number }

/**
 * Whether completions asked at `anchor` still belong to the field: same text and the caret still collapsed at the same
 * place. A late answer (160 ms debounce plus the lookup) or a caret moved since must not take Enter or Tab.
 */
export function completionFresh(anchor: CompletionAnchor | null, field: Pick<HTMLTextAreaElement, 'value' | 'selectionStart' | 'selectionEnd'>) {
  return !!anchor && field.value === anchor.text && field.selectionStart === anchor.cursor && field.selectionEnd === anchor.cursor;
}

// ── PromptTextarea: textarea with Danbooru tag autocomplete ───────────────────
export function PromptTextarea({
  value,
  onChange,
  model,
  enabled,
  placeholder,
  ariaLabel,
  rows,
  testId,
  caret: shared,
}: {
  value: string;
  onChange: (v: string) => void;
  model: string;
  enabled: boolean;
  placeholder?: string;
  ariaLabel?: string;
  rows?: number;
  testId?: string;
  /** The field's caret, shared with its weight control and library picker (usePromptCaret). */
  caret?: PromptCaret;
}) {
  const language = useAppStore((state) => state.settings?.language);
  const own = usePromptCaret();
  const caret = shared ?? own;
  const [suggestions, setSuggestions] = useState<TagSuggestion[]>([]);
  const [placement, setPlacement] = useState<CSSProperties>();
  const list = useRef<HTMLDivElement>(null);
  const [activeIdx, setActiveIdx] = useState(0);
  const composingRef = useRef(false);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const anchorRef = useRef<CompletionAnchor | null>(null);
  const seqRef = useRef(0);

  useEffect(() => () => cancelLookup(), []);
  // Hand the field to its caret and apply a selection placed for the text just rendered.
  useLayoutEffect(() => {
    const field = taRef.current;
    caret.field = field;
    caret.flush();
    return () => { if (caret.field === field) caret.field = null; };
  }, [caret, value]);

  useLayoutEffect(() => {
    const menu = list.current;
    const item = menu?.children[activeIdx] as HTMLElement | undefined;
    if (!item || !menu) return;
    if (item.offsetTop < menu.scrollTop) menu.scrollTop = item.offsetTop;
    else if (item.offsetTop + item.offsetHeight > menu.scrollTop + menu.clientHeight) {
      menu.scrollTop = item.offsetTop + item.offsetHeight - menu.clientHeight;
    }
  }, [activeIdx, suggestions]);

  /** Drops a scheduled or running lookup: its answer, if any, is ignored. */
  function cancelLookup() {
    seqRef.current++;
    if (timerRef.current) clearTimeout(timerRef.current);
  }
  function clearSuggestions() { anchorRef.current = null; setSuggestions([]); }

  function track(ta: HTMLTextAreaElement) {
    caret.track(value, sourceOffset(value, ta.selectionStart), sourceOffset(value, ta.selectionEnd));
    if (anchorRef.current && !completionFresh(anchorRef.current, ta)) { cancelLookup(); clearSuggestions(); }
  }

  function handleChange(e: ChangeEvent<HTMLTextAreaElement>) {
    const ta = e.target;
    const text = ta.value;
    const cursor = ta.selectionStart ?? text.length;
    caret.track(text, cursor, ta.selectionEnd ?? cursor);
    onChange(text);
    cancelLookup();
    clearSuggestions();
    setActiveIdx(0);
    const { word } = wordAtCursor(text, cursor);
    if (!enabled || composingRef.current || word.length < 1 || ta.selectionEnd !== cursor) return;

    const seq = seqRef.current;
    timerRef.current = setTimeout(async () => {
      try {
        const res = await window.naiDesktop.suggestTags(model, word);
        const field = taRef.current;
        const anchor = { text, cursor };
        if (seq !== seqRef.current || !field || document.activeElement !== field || !completionFresh(anchor, field) || !res.length) return;
        anchorRef.current = anchor;
        setPlacement(completionPlacement(field, cursor));
        setActiveIdx(0);
        rememberTagSuggestions(res);
        setSuggestions(res.slice(0, 8));
      } catch {
        if (seq === seqRef.current) clearSuggestions();
      }
    }, 160);
  }

  function applyTag(tag: string) {
    const ta = taRef.current;
    if (!ta || !completionFresh(anchorRef.current, ta)) { clearSuggestions(); return; }
    const cursor = ta.selectionStart;
    const { start } = wordAtCursor(value, cursor);
    // Extend forward to cover the rest of any partial word
    let end = cursor;
    while (end < value.length && /[\w-]/.test(value[end])) end++;
    const after = value.slice(end).replace(/^[ \t]*,?[ \t]*/, "");
    const before = value.slice(0, start);
    const newVal = before + tag + ", " + after;
    const pos = start + tag.length + 2;
    clearSuggestions();
    onChange(newVal);
    caret.place(newVal, pos, pos);
  }

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.nativeEvent.isComposing || composingRef.current) return;
    if (!suggestions.length) return;
    // A list for another caret place never takes a key; the key does what it does without completions.
    if (!completionFresh(anchorRef.current, e.currentTarget)) { clearSuggestions(); return; }
    if (e.key === "ArrowDown") { e.preventDefault(); setActiveIdx((i) => Math.min(i + 1, suggestions.length - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActiveIdx((i) => Math.max(i - 1, 0)); }
    else if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); applyTag(suggestions[activeIdx].tag); }
    else if (e.key === "Escape") { clearSuggestions(); }
  }

  return (
    <div className="prompt-ac-wrap">
      <textarea
        ref={taRef}
        className="cv-prompt-text"
        spellCheck={false}
        aria-label={ariaLabel}
        rows={rows}
        data-testid={testId}
        value={value}
        placeholder={placeholder}
        onChange={handleChange}
        onFocus={(event) => track(event.currentTarget)}
        onSelect={(event) => track(event.currentTarget)}
        onKeyDown={handleKeyDown}
        onCompositionStart={() => {
          composingRef.current = true;
          cancelLookup();
          clearSuggestions();
        }}
        onCompositionEnd={(event) => {
          composingRef.current = false;
          handleChange(event as unknown as ChangeEvent<HTMLTextAreaElement>);
        }}
        onBlur={() => { cancelLookup(); setTimeout(clearSuggestions, 180); }}
      />
      {suggestions.length > 0 && (
        <div ref={list} className="ac-dropdown" style={placement}>
          {suggestions.map((s, i) => (
            <button
              key={s.tag}
              className={clsx("ac-item", i === activeIdx && "ac-active")}
              onMouseDown={(e) => { e.preventDefault(); applyTag(s.tag); }}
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

