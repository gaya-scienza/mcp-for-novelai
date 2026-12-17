import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createPromptCaret, insertPromptChunk, sourceOffset } from './prompt-caret';
import { completionFresh } from './PromptTextarea';
import { PromptWeight } from './PromptWeight';

/** Inserts at | (caret) or ‹..› (selection), or at no mark (appends); returns the result with the caret as |. */
function insert(marked: string, chunk: string) {
  const text = marked.replace(/[|‹›]/g, '');
  const caret = marked.indexOf('|');
  const at = caret >= 0 ? [caret, caret] as const : marked.includes('‹') ? [marked.indexOf('‹'), marked.indexOf('›') - 1] as const : null;
  const next = insertPromptChunk(text, chunk, at);
  return `${next.text.slice(0, next.caret)}|${next.text.slice(next.caret)}`;
}

describe('insertPromptChunk: the library picker inserts at the caret', () => {
  it('adds separators only where the neighbours lack them', () => {
    expect(insert('a, |b', 'x')).toBe('a, x, |b');
    expect(insert('a|, b', 'x')).toBe('a, x|, b');
    expect(insert('a,|b', 'x')).toBe('a, x, |b');
    expect(insert('a |', 'x')).toBe('a, x, |');
    expect(insert('|', ', x, ')).toBe('x, |');
    expect(insert('{|}', 'x')).toBe('{x|}');
  });

  it('replaces a selection', () => {
    expect(insert('a, ‹smile›, b', 'grin')).toBe('a, grin|, b');
  });

  it('never touches a line break, and keeps a line-ending comma', () => {
    expect(insert('a, b, |\n\nc', 'x')).toBe('a, b, x,|\n\nc');
    expect(insert('a|\r\nc', 'x')).toBe('a, x|\r\nc');
    expect(insert('a\n|\nc', 'x')).toBe('a\nx|\nc');
  });

  it('appends without a caret, as before', () => {
    expect(insert('a, b ', 'x')).toBe('a, b, x, |');
  });
});

describe('createPromptCaret', () => {
  it('counts a mark only for the text it was taken in, and notifies once per change', () => {
    const caret = createPromptCaret();
    const listener = vi.fn();
    caret.subscribe(listener);
    caret.track('abc', 1, 2);
    caret.track('abc', 1, 2);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(caret.span('abc')).toEqual([1, 2]);
    expect(caret.span('abcd')).toBeNull();
  });

  it('maps textarea offsets through imported CRLFs and restores the DOM selection after a weight edit', () => {
    const caret = createPromptCaret();
    const original = 'a,\r\n\r\nb';
    expect(sourceOffset(original, 4)).toBe(6);
    const field = { value: 'a,\n\n{b}', setSelectionRange: vi.fn() };
    caret.field = field as unknown as HTMLTextAreaElement;
    caret.place('a,\r\n\r\n{b}', 7, 8);
    expect(field.setSelectionRange).toHaveBeenCalledWith(5, 6);
  });

  it('places a selection once the field shows the new text', () => {
    const caret = createPromptCaret();
    const field = { value: 'old', setSelectionRange: vi.fn() };
    caret.field = field as unknown as HTMLTextAreaElement;
    caret.place('new text', 3, 3);
    expect(field.setSelectionRange).not.toHaveBeenCalled();
    field.value = 'new text';
    caret.flush();
    caret.flush();
    expect(field.setSelectionRange).toHaveBeenCalledTimes(1);
    expect(field.setSelectionRange).toHaveBeenCalledWith(3, 3);
    expect(caret.span('new text')).toEqual([3, 3]);
  });
});

describe('completionFresh: a late or moved completion never takes Enter or Tab', () => {
  const field = (value: string, selectionStart: number, selectionEnd = selectionStart) => ({ value, selectionStart, selectionEnd });
  it('holds only for the same text and the same collapsed caret', () => {
    expect(completionFresh({ text: 'smi', cursor: 3 }, field('smi', 3))).toBe(true);
    expect(completionFresh({ text: 'smi', cursor: 3 }, field('smi\n', 4))).toBe(false);
    expect(completionFresh({ text: 'smi', cursor: 3 }, field('smi', 1))).toBe(false);
    expect(completionFresh({ text: 'smi', cursor: 3 }, field('smi', 0, 3))).toBe(false);
    expect(completionFresh(null, field('smi', 3))).toBe(false);
  });
});

describe('PromptWeight', () => {
  const render = (value: string, start: number, end = start) => {
    const caret = createPromptCaret();
    caret.track(value, start, end);
    return renderToStaticMarkup(<PromptWeight value={value} caret={caret} onChange={() => {}} />);
  };
  it('shows the word at the caret with its multiplier and the three steps', () => {
    const html = render('1girl, {{smile}}', 11);
    expect(html).toContain('cv-weight is-up');
    expect(html).toContain('>smile</span>');
    expect(html).toContain('×1.10');
    expect(html.match(/<button/g)).toHaveLength(3);
  });
  it('asks for a selection in prose and when the field changed since', () => {
    expect(render('a girl stands in the rain at night', 3)).toContain('cv-weight is-idle');
    const caret = createPromptCaret();
    caret.track('smile', 2, 2);
    expect(renderToStaticMarkup(<PromptWeight value="smile, b" caret={caret} onChange={() => {}} />)).toContain('is-idle');
  });
});
