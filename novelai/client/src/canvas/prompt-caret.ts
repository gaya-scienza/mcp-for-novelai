import { useState } from 'react';
import { appendPromptChunk } from '../prompt-chunks';

/** A selection [start, end) seen in a prompt field, with the text it was seen in. */
export interface CaretMark { value: string; start: number; end: number }

/** Browsers expose CRLFs in a textarea as a single LF, even for an untouched imported prompt. */
const fieldValue = (text: string) => text.replace(/\r\n?/g, '\n');
export function sourceOffset(text: string, offset: number) {
  let at = text.indexOf('\r\n');
  while (at >= 0 && at < offset) { offset++; at = text.indexOf('\r\n', at + 2); }
  return offset;
}

/**
 * The caret of one prompt field, shared by its textarea (which reports it), its weight control and its library picker
 * (which act at it). A mark only counts while the field still holds the text it was taken from: after any outside
 * change (undo, tidy, a preset) the tools fall back to their whole-field behaviour instead of guessing an offset.
 */
export interface PromptCaret {
  readonly mark: CaretMark | null;
  /** The textarea, set by PromptTextarea. */
  field: HTMLTextAreaElement | null;
  subscribe(listener: () => void): () => void;
  /** Records the selection the field shows now. */
  track(value: string, start: number, end: number): void;
  /** After a programmatic edit: records the selection and puts it into the field once it shows `value`. */
  place(value: string, start: number, end: number): void;
  /** Called by PromptTextarea after it rendered `value`: applies a pending place(). */
  flush(): void;
  /** The marked selection if `value` is still the text it was taken in. */
  span(value: string): readonly [number, number] | null;
}

export function createPromptCaret(): PromptCaret {
  const listeners = new Set<() => void>();
  let mark: CaretMark | null = null, pending: CaretMark | null = null;
  const caret: PromptCaret = {
    get mark() { return mark; },
    field: null,
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    track(value, start, end) {
      if (mark && mark.value === value && mark.start === start && mark.end === end) return;
      mark = { value, start, end };
      listeners.forEach(listener => listener());
    },
    place(value, start, end) {
      caret.track(value, start, end);
      pending = mark;
      caret.flush();
    },
    flush() {
      const field = caret.field;
      if (!pending || !field || field.value !== fieldValue(pending.value)) return;
      const { value, start, end } = pending;
      const offset = (at: number) => fieldValue(value.slice(0, at)).length;
      field.setSelectionRange(offset(start), offset(end));
      pending = null;
    },
    span(value) { return mark && mark.value === value ? [mark.start, mark.end] : null; },
  };
  return caret;
}

/** One caret per field, kept for the life of the component. */
export function usePromptCaret(): PromptCaret {
  const [caret] = useState(createPromptCaret);
  return caret;
}

/**
 * Inserts a chunk at a selection, replacing it, as one comma-separated part: it adds a separator only where the
 * neighbouring text lacks one and never touches a line break, so the field's lines and blank lines stay as written.
 * Without a selection it appends (appendPromptChunk). Returns the text and the caret after the insertion.
 */
export function insertPromptChunk(value: string, chunk: string, at: readonly [number, number] | null): { text: string; caret: number } {
  const addition = chunk.trim().replace(/^,+\s*/, '').replace(/\s*,+$/, '');
  if (!addition) return { text: value, caret: at ? at[1] : value.length };
  if (!at) { const text = appendPromptChunk(value, addition); return { text, caret: text.length }; }
  let start = Math.max(0, Math.min(at[0], value.length)), end = Math.max(start, Math.min(at[1], value.length));
  // Before: right after a separator (or at a line start) nothing is added; after a word ", " (eating loose blanks).
  const head = value.slice(0, start);
  const open = /(^|[,\n{[(])[ \t]*$/.test(head);
  if (!open) start -= /[ \t]*$/.exec(head)![0].length;
  const lead = open ? (/,$/.test(head) ? ' ' : '') : ', ';
  // After: before a separator or a closing bracket nothing; at a line end a comma when the line ended with one;
  // at the end of the text ", " to keep writing; before a word ", ".
  const blanks = /^[ \t]*/.exec(value.slice(end))![0];
  const rest = value.slice(end + blanks.length);
  let tail: string;
  if (/^[,)\]}]/.test(rest)) tail = '';
  else if (/^\r?\n/.test(rest)) tail = /,[ \t]*$/.test(head) ? ',' : '';
  else { tail = ', '; end += blanks.length; }
  const inserted = lead + addition + tail;
  return { text: value.slice(0, start) + inserted + value.slice(end), caret: start + inserted.length };
}
