import { memo, type MouseEvent } from 'react';
import clsx from 'clsx';
import type { AssetItem } from '../asset-library/types';
import { Checkbox, IconButton, Tag } from '../ui';
import type { UiText } from '../ui/i18n';
import type { LibraryApi } from './api';
import { Thumb } from './Thumb';
import { itemKey } from './model';
import { cardExcerpt, hasCover, itemTitle, KIND_ICONS, tagTarget } from './present';

export interface CardHandlers {
  onOpen(item: AssetItem): void;
  onSelect(item: AssetItem, mode: 'toggle' | 'range'): void;
  /** Tags and combos: the ＋ that puts them on the combo tray. */
  onAddToTray?(item: AssetItem): void;
}

/**
 * One card of tags, combos, notes, presets and artist picks (prototype 09–11); VirtualGrid.tsx renders the rows.
 * - A card with a real preview image has its cover above the text; every other card is a paper text card (title row,
 *   excerpt, a meta foot), a tag without a cover a compact entry (its name, then its use, text and post count).
 * - Selecting shows the check box only; the corner mark (kado) is the open item's.
 * - The index column of an open drawer (.lib.is-index, library.css) folds each card to one ~74px row.
 */
export type CardProps = { api: LibraryApi; item: AssetItem; index: number; t: UiText; selected: boolean; selecting: boolean; active: boolean } & CardHandlers;
export const Card = memo(function Card({ api, item, index, t, selected, selecting, active, onOpen, onSelect, onAddToTray }: CardProps) {
  const title = itemTitle(item);
  const { text, meta } = cardExcerpt(item, t);
  const cover = hasCover(item);
  const tag = item.kind === 'tag';
  const kindTag = item.kind === 'style_preset' || item.kind === 'positive_preset' || item.kind === 'prompt_chunk' ? t(`pre.kind.${item.kind}`) : item.kind === 'reference_preset' ? t('side.references') : tag ? tagTarget(item, t) : '';
  const click = (event: MouseEvent) => {
    if (event.shiftKey) { event.preventDefault(); onSelect(item, 'range'); return; }
    if (selecting || event.metaKey || event.ctrlKey) { event.preventDefault(); onSelect(item, 'toggle'); return; }
    onOpen(item);
  };
  // A tag's meta: its use, its text when the name differs, its post count when known.
  const tagText = tag && text && text !== title ? text : '';
  const hasMeta = tag ? !!(kindTag || tagText || meta || item.archived) : !!(meta || item.archived);
  return <div className={clsx('lib-card', `lib-card--${item.kind}`, selected && 'is-sel', active && 'is-active', !cover && 'is-text', !cover && tag && 'is-entry')} data-testid={`card-${item.id}`} data-key={itemKey(item)} data-index={index}>
    <button type="button" className="lib-card-open" aria-label={t('tile.open', { name: title })} aria-pressed={selecting ? selected : undefined} onClick={click}>
      {cover && <span className="lib-card-cv"><Thumb api={api} item={item} icon={KIND_ICONS[item.kind]} /></span>}
      <span className="lib-card-body">
        <span className="lib-card-title"><b className={clsx(tag && 'ui-mono')}>{title}</b>{kindTag && !tag && <Tag>{kindTag}</Tag>}</span>
        {!tag && text && <span className={clsx('lib-card-text', item.kind !== 'note' && 'ui-mono')}>{text}</span>}
        {hasMeta && <span className="lib-card-meta">
          {tag && kindTag && <Tag>{kindTag}</Tag>}
          {tagText && <span className="lib-card-tagtext">{tagText}</span>}
          {meta && <span className={clsx(tag && 'ui-num')}>{meta}</span>}
          {item.archived && <Tag>{t('lib.archivedBadge')}</Tag>}
        </span>}
      </span>
    </button>
    <span className="lib-card-check"><Checkbox variant={cover ? 'overlay' : 'plain'} checked={selected} label={t('tile.select')} onChange={() => onSelect(item, 'toggle')} /></span>
    {onAddToTray && !selecting && !item.archived && (tag || item.kind === 'combo') && <span className="lib-card-add"><IconButton tone={cover ? 'overlay' : 'plain'} size="sm" icon="plus" label={t('tile.addToTray')} onClick={() => onAddToTray(item)} /></span>}
    {active && !selecting && <i className="ui-kado" />}
  </div>;
});
