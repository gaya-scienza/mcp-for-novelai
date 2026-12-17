import { memo, useState, type MouseEvent } from 'react';
import clsx from 'clsx';
import type { AssetItem } from '../asset-library/types';
import { Checkbox, Icon, IconButton, MenuButton, Tag, type MenuEntry } from '../ui';
import { formatTime, type useUiText } from '../ui/i18n';
import type { LibraryApi } from './api';
import { Thumb } from './Thumb';
import { REFERENCE_FOOT } from './grid-layout';
import { useItemDetail } from './data';
import { detailImage } from './ImageDetail';
import { imageCreatedAt, imageSource, itemKey } from './model';
import { MiddleName } from './MiddleName';
import { itemTitle } from './present';
import { preciseTypeLabel } from './reference-params';
import { isPreciseReferenceType } from '../types';

const referenceTileTag = (payload: AssetItem['payload'], t: TileProps['t']) => payload?.kind === 'vibe' ? t('rf.vibe') : preciseTypeLabel(t, isPreciseReferenceType(payload?.preciseType) ? payload.preciseType : 'character');

export interface TileHandlers {
  onOpen(item: AssetItem): void;
  /** A click that selects: shift extends from the last one, meta/ctrl toggles and starts selecting. */
  onSelect(item: AssetItem, mode: 'toggle' | 'range'): void;
  collectEntries(item: AssetItem): MenuEntry[];
}

/** Only a one- or two-picture plate needs more than the host's 768px preview. */
function PlateImage({ api, item }: { api: LibraryApi; item: AssetItem }) {
  const { data, isPending } = useItemDetail(api, item);
  const src = data && detailImage(data)?.url;
  const [failed, setFailed] = useState<string>();
  if (isPending) return <span className="lib-thumb" data-state="loading" />;
  if (!src || failed === src) return <Thumb api={api} item={item} />;
  return <span className="lib-thumb" data-state="ready"><img src={src} alt="" decoding="async" draggable={false} onError={() => setFailed(src)} /></span>;
}

export type TileProps = TileHandlers & { api: LibraryApi; item: AssetItem; index: number; plate?: boolean; selected: boolean; selecting: boolean; active: boolean; favorited: boolean; source: ReturnType<typeof imageSource>; t: ReturnType<typeof useUiText>['t'];
  /** Its place in the grid (grid-layout.ts): a tile keeps its element when the layout changes, so focus and picture stay. */
  x: number; y: number; w: number; h: number };
export const ImageTile = memo(function ImageTile({ api, item, index, plate, selected, selecting, active, favorited, source, t, onOpen, onSelect, collectEntries, x, y, w, h }: TileProps) {
  const title = itemTitle(item);
  const width = Number(item.payload?.width), height = Number(item.payload?.height);
  const reference = item.kind === 'reference_preset' ? [referenceTileTag(item.payload, t), item.payload.group].filter(Boolean).join(' · ') : '';
  const click = (event: MouseEvent) => {
    if (event.shiftKey) { event.preventDefault(); onSelect(item, 'range'); return; }
    if (selecting || event.metaKey || event.ctrlKey) { event.preventDefault(); onSelect(item, 'toggle'); return; }
    onOpen(item);
  };
  return <div className={clsx('lib-tile', reference && 'is-reference', selected && 'is-sel', active && 'is-active')} style={{ left: x, top: y, width: w }} data-testid={`tile-${item.id}`} data-key={itemKey(item)} data-index={index}>
    <button type="button" className="lib-tile-open" title={source.kind === 'agent' ? t('tile.fromAgent', { name: source.label }) : title} aria-label={t('tile.open', { name: title })} aria-pressed={selecting ? selected : undefined} onClick={click}>
      <span className="lib-tile-picture" style={{ height: h }}>
        {plate ? <PlateImage api={api} item={item} /> : <Thumb api={api} item={item} />}
        {item.archived && <span className="lib-tile-arch"><Tag>{t('lib.archivedBadge')}</Tag></span>}
      </span>
      {reference && <span className="lib-tile-caption" style={{ height: REFERENCE_FOOT }} title={`${title}\n${reference}`}>
        <b><MiddleName name={title} /></b><span>{reference}</span>
      </span>}
    </button>
    {active && !selecting && !selected && <i className="ui-kado" aria-hidden="true" />}
    <span className="lib-tile-tl"><Checkbox variant="overlay" checked={selected} label={t('tile.select')} onChange={() => onSelect(item, 'toggle')} /></span>
    {(!selecting || favorited) && <span className={clsx('lib-tile-tr', favorited && 'lib-tile-fav')} title={favorited ? t('tile.collected') : undefined}>
      {selecting ? <Icon name="starFill" size={14} /> : <MenuButton label={t('tile.collect')} placement="bottom-end" entries={collectEntries(item)}>{trigger => <IconButton {...trigger} size="sm" icon={favorited ? 'starFill' : 'star'} label={t('tile.collect')} />}</MenuButton>}
    </span>}
    {!reference && <span className="lib-tile-bl" aria-hidden="true">
      <span>{formatTime(imageCreatedAt(item))}</span>
      {width > 0 && height > 0 && <span className="ui-num">{width}×{height}</span>}
      {source.kind === 'agent' && <span className="lib-tile-agent">{source.label}</span>}
    </span>}
  </div>;
});
