import { tokenizePrompt, type PromptToken } from '../prompt-reading';

type Run = Pick<PromptToken, 'text' | 'kind'> & { op?: 'same' | 'del' | 'ins' | 'gap' };

/** Inline only: separators are real text, never CSS, chips, or a reconstructed comma list. */
export function PromptReadout(props: { raw: string } | { tokens: readonly Run[] }) {
  const tokens: readonly Run[] = 'raw' in props ? tokenizePrompt(props.raw) : props.tokens;
  return <span className="ui-prompt-readout">{tokens.map(({ text, kind, op }, index) =>
    <span key={index} className={`ui-prompt-readout__${kind}`} data-op={op}>{text}</span>
  )}</span>;
}
