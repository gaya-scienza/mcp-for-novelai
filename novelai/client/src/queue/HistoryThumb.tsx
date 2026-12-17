import { useEffect, useRef, useState, type RefObject } from 'react';
import { assetQueryKey, useLocalAssetQuery } from '../asset-library/query';
import type { AssetDetail, AssetItem } from '../asset-library/types';
import type { LibraryApi } from '../library/api';
import { Thumb } from '../library/Thumb';
import { Icon, type IconName } from '../ui';

/**
 * The thumbnail of one finished queue image by its history id: the item is read only once the tile is near the
 * viewport, with the window's ui-read (the library drawer's read and cache key): unlike the plain read it carries the
 * item's preview (assetId and cache key), which the library's Thumb needs to show its 768px thumbnail (step 4c1: the
 * plain read has no preview, so the queue page showed only the placeholder). A read that fails shows the alert icon.
 */
/** The read a queue thumbnail sends (exported for the test that runs it against the real host service). */
export const readHistoryThumb = (api: Pick<LibraryApi, 'assetLibrary'>, historyId: string): Promise<HistoryRead> =>
  api.assetLibrary({ action: 'ui-read', kind: 'history', id: historyId });
export const historyThumbKey = (api: LibraryApi, historyId: string) => assetQueryKey(api, 'detail', 'history', historyId, undefined);
/** What the ui-read answers for a history item (the library's AssetDetail; every part optional here). */
export type HistoryRead = { item?: AssetItem; assets?: AssetDetail['assets'] };

/** The shared read of one history item (same key as the library drawer and the thumbnails, so it is read once). */
export function useHistoryRead(api: LibraryApi, historyId: string | undefined, enabled: boolean) {
  return useLocalAssetQuery<HistoryRead>(historyThumbKey(api, historyId ?? ''), () => readHistoryThumb(api, historyId!), enabled && !!historyId);
}

/** The original file of a read history item (the reader's choice: the original asset, else the payload's file). */
export function historyFileUrl(read: HistoryRead | undefined): string | null {
  const assets = read?.assets ?? [];
  const original = assets.find(asset => asset.role === 'original' && asset.fileUrl) ?? assets.find(asset => asset.fileUrl);
  const url = original?.fileUrl ?? read?.item?.payload?.fileUrl;
  return typeof url === 'string' && url ? url : null;
}

function useNear(ref: RefObject<HTMLElement | null>, eager: boolean) {
  const [near, setNear] = useState(eager);
  useEffect(() => {
    const node = ref.current;
    if (!node || near) return;
    if (typeof IntersectionObserver !== 'function') { setNear(true); return; }
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) setNear(true); }, { rootMargin: '300px 0px' });
    observer.observe(node);
    return () => observer.disconnect();
  }, [near]);
  return near;
}

export function HistoryThumb({ api, historyId, icon = 'image', failedTitle }: { api: LibraryApi; historyId: string; icon?: IconName; failedTitle: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const near = useNear(ref, false);
  const detail = useHistoryRead(api, historyId, near);
  const item = detail.data?.item;
  if (item) return <Thumb api={api} item={item} icon={icon} />;
  const failed = detail.isError || (detail.isSuccess && !item);
  return <span ref={ref} className="lib-thumb" data-state={failed ? 'unavailable' : 'loading'} title={failed ? failedTitle : undefined}>
    <Icon name={failed ? 'alert' : icon} size={20} />
  </span>;
}

/**
 * A finished image shown large (the single-image hero and the tiles of a small batch): the original file once the item
 * is read, so a large tile is sharp; the 768px thumbnail while the original can't be had. The image is drawn in its own
 * shape (object-fit contain in a box of that shape), never cropped.
 */
export function HistoryImage({ api, historyId, icon = 'image', failedTitle, alt = '' }: { api: LibraryApi; historyId: string; icon?: IconName; failedTitle: string; alt?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const near = useNear(ref, false);
  const detail = useHistoryRead(api, historyId, near);
  const [broken, setBroken] = useState<string>();
  const url = historyFileUrl(detail.data);
  if (url && broken !== url) return <span className="lib-thumb qp-full" data-state="ready"><img src={url} alt={alt} decoding="async" draggable={false} onError={() => setBroken(url)} /></span>;
  const item = detail.data?.item;
  if (item) return <Thumb api={api} item={item} icon={icon} alt={alt} />;
  const failed = detail.isError || (detail.isSuccess && !item);
  return <span ref={ref} className="lib-thumb" data-state={failed ? 'unavailable' : 'loading'} title={failed ? failedTitle : undefined}>
    <Icon name={failed ? 'alert' : icon} size={22} />
  </span>;
}
