import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { assetQueryClient, assetQueryKey } from '../asset-library/query';
import type { AssetItem, AssetThumbnail } from '../asset-library/types';
import { Icon, type IconName } from '../ui';
import type { LibraryApi } from './api';
import { boundThumbnailCache, scheduleThumbnail } from './thumb-loader';

boundThumbnailCache(assetQueryClient);

/**
 * A card or tile picture: the host's 768px thumbnail of the item's preview image (asset_library thumbnail), read only
 * once the tile is near the viewport, in turn with the other tiles (thumb-loader.ts). Without a preview it shows the
 * kind's icon.
 */
export function Thumb({ api, item, icon = 'image', alt = '' }: { api: LibraryApi; item: AssetItem; icon?: IconName; alt?: string }) {
  const preview = item.preview;
  return <Thumbnail api={api} icon={icon} alt={alt} cacheKey={preview?.cacheKey} identity={[item.kind, item.id, item.revision]}
    request={{ action: 'thumbnail', kind: item.kind, id: item.id, revision: item.revision, assetId: preview?.assetId }} />;
}

export function TrashThumb({ api, trashId, icon, active }: { api: LibraryApi; trashId: string; icon: IconName; active: boolean }) {
  return <Thumbnail api={api} icon={icon} alt="" cacheKey={active ? trashId : undefined} identity={['trash']}
    request={{ action: 'ui-trash-thumbnail', trashId }} />;
}

function Thumbnail({ api, cacheKey, icon, alt, identity, request }: {
  api: LibraryApi; cacheKey?: string; icon: IconName; alt: string; identity: (string | number)[]; request: Record<string, unknown>;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const node = ref.current;
    if (!node || !cacheKey) return;
    if (typeof IntersectionObserver !== 'function') { setNear(true); return; }
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) setNear(true); }, { rootMargin: '300px 0px' });
    observer.observe(node);
    return () => observer.disconnect();
  }, [cacheKey]);
  const thumbnail = useQuery<AssetThumbnail, Error>({
    queryKey: assetQueryKey(api, 'thumbnail', ...identity, cacheKey),
    // The signal: a tile that leaves before its read is sent drops the read (thumb-loader.ts).
    queryFn: ({ signal }) => scheduleThumbnail(() => api.assetLibrary(request), signal),
    enabled: near && !!cacheKey,
  }, assetQueryClient);
  const src = thumbnail.data?.status === 'ready' ? thumbnail.data.dataUrl : undefined;
  return <span ref={ref} className="lib-thumb" data-state={src ? 'ready' : cacheKey ? (thumbnail.isError || thumbnail.data?.status === 'unavailable' ? 'unavailable' : 'loading') : 'none'}>
    {src ? <img src={src} alt={alt} decoding="async" draggable={false} /> : <Icon name={request.action === 'thumbnail' && (thumbnail.isError || thumbnail.data?.status === 'unavailable') ? 'alert' : icon} size={22} />}
  </span>;
}
