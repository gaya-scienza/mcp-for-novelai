import { useState, type ReactNode } from 'react';
import type { AssetCollection, AssetDetail, AssetItem } from '../asset-library/types';
import { libraryErrorText } from './errors';
import { Button, Disclosure, Icon, IconButton, MenuButton, Tabs, Tag, UiPortal, showToast, type MenuEntry } from '../ui';
import { formatBytes, formatDay, formatTime, formatWhen, useUiText, type UiText } from '../ui/i18n';
import { PromptReadout } from '../ui/PromptReadout';
import { setCustomTags, type LibraryApi } from './api';
import { imageAspect, imageCreatedAt, imageMode, imageModel, imageSource, type BatchIndex } from './model';
import { fileName, modelName, samplerName, ucName } from './present';
import { openProofInCanvas } from '../canvas/proof-intent';
import { imageFacts } from './image-facts';
import { InputSnapshotSection, hasInputSnapshot } from './InputSnapshot';

export type ImageTab = 'prompt' | 'params' | 'info';

export interface ImageDetailProps {
  api: LibraryApi;
  detail: AssetDetail & { memberships?: Array<{ namespace: string; collectionId: string }> };
  batches: BatchIndex;
  projects: readonly AssetCollection[];
  collections: readonly AssetCollection[];
  tab: ImageTab | null;
  onTab(tab: ImageTab | null): void;
  onPrev?(): void;
  onNext?(): void;
  reuseEntries: MenuEntry[];
  collectEntries: MenuEntry[];
  collected: boolean;
  onOpenQueue(): void;
  /** 查看原图 of a recorded input: the 参考图 or history image it came from, in its own view. */
  onOpenItem?(target: { kind: AssetItem['kind']; id: string }): void;
}

/** The original image (or the best image the record has). */
export function detailImage(detail: AssetDetail) {
  const assets = detail.assets ?? [];
  const original = assets.find(asset => asset.role === 'original' && asset.fileUrl) ?? assets.find(asset => asset.fileUrl);
  return original?.fileUrl ? { url: original.fileUrl, filePath: original.filePath } : detail.item.payload?.fileUrl ? { url: detail.item.payload.fileUrl as string, filePath: detail.item.payload.filePath as string | undefined } : null;
}

/**
 * Both the reader and reference sheet: ← → to the neighbours, drag it out as its file, full screen (a lightbox).
 */
export function DetailImage({ api, image, title, onPrev, onNext, plate }: { plate?: { caption: ReactNode; aspect: number }; api: LibraryApi; image: { url: string; filePath?: string } | null; title: string; onPrev?(): void; onNext?(): void }) {
  const { t } = useUiText();
  const [full, setFull] = useState(false);
  const [decoded, setDecoded] = useState<{ url: string; aspect: number }>();
  const ratio = decoded && decoded.url === image?.url ? decoded.aspect : plate?.aspect;
  const picture = image ? <img key={image.url} src={image.url} alt={title} draggable={!!image.filePath} title={t('d.dragOut')}
    onLoad={plate ? ({ currentTarget: img }) => setDecoded({ url: image.url, aspect: img.naturalWidth / img.naturalHeight }) : undefined} /> : <Icon name="image" size={28} />;
  return <>
    <div className="lib-dr-img" onDragStart={event => { if (image?.filePath && api.startImageDrag) { event.preventDefault(); api.startImageDrag(image.filePath); } }}>
      {plate && ratio ? <figure className="lib-plate" style={{ width: `min(100cqw, ${100 * ratio}cqh)`, aspectRatio: ratio }}>
        {picture}<figcaption className="lib-caption" aria-live="polite">{plate.caption}</figcaption>
      </figure> : picture}
      {onPrev && <IconButton className="lib-dr-nav is-left" tone={plate ? 'plain' : 'overlay'} icon="left" label={t('d.prev')} onClick={onPrev} />}
      {onNext && <IconButton className="lib-dr-nav is-right" tone={plate ? 'plain' : 'overlay'} icon="right" label={t('d.next')} onClick={onNext} />}
      {image && <IconButton className="lib-dr-full" tone={plate ? 'plain' : 'overlay'} size="sm" icon="expand" label={t('d.full')} onClick={() => setFull(true)} />}
    </div>
    {full && image && <UiPortal><div className="lib-lightbox" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={node => node?.focus()} onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); setFull(false); } }} onClick={() => setFull(false)}>
      <img src={image.url} alt={title} onClick={event => event.stopPropagation()} />
      <IconButton className="lib-lightbox-close" tone="overlay" icon="x" label={t('c.close')} onClick={() => setFull(false)} />
    </div></UiPortal>}
  </>;
}

/** A registered title is distinct from the automatic file name. Never promote a path or id to the headline. */
export function ImageDetail({ api, detail, batches, projects, collections, tab, onTab, onPrev, onNext, reuseEntries, collectEntries, collected, onOpenQueue, onOpenItem }: ImageDetailProps) {
  const { t, lang } = useUiText();
  const item = detail.item, payload = item.payload;
  const image = detailImage(detail), model = imageModel(item), seed = payload.actualSeed ?? payload.params?.seed;
  const source = imageSource(item, batches), mode = imageMode(item, batches);
  const file = (image?.filePath ?? payload.filePath)?.split(/[\\/]/).pop() ?? (/\.(png|jpe?g|webp)$/i.test(item.name) ? item.name : '');
  const named = item.name && item.name !== item.id && item.name !== file && item.name !== payload.params?.positivePrompt?.slice(0, 120);
  const origin = [source.kind === 'agent' ? source.label : t('d.source.manual'), `${formatDay(item.createdAt, lang)} ${formatTime(item.createdAt)}`].join(' · ');
  const title = named ? item.name : origin;
  const batchId = imageFacts(item).batchId;
  const caption = <>
    <div><strong title={title}>{title}</strong>{named && <span>{origin}</span>}{item.archived && <Tag>{t('lib.archivedBadge')}</Tag>}</div>
    <div className="ui-num">{file && <span title={file}>{file}</span>}{model && <span title={modelName(model)}>{modelName(model)}</span>}{seed != null && <span>Seed {seed}</span>}</div>
  </>;
  return <>
    <div className="lib-reader-tools">
      <MenuButton label={t('d.collect.menu')} entries={collectEntries}>{trigger => <IconButton {...trigger} icon={collected ? 'starFill' : 'star'} label={t(collected ? 'd.collected' : 'd.collect')} />}</MenuButton>
      <Button variant="ghost" icon="note" aria-expanded={!!tab} onClick={() => onTab(tab ? null : 'prompt')} data-testid="gallery-recipe">{t('d.recipe')}</Button>
      <MenuButton label={t('d.reuse')} entries={reuseEntries} minWidth={280} placement="bottom-end">{trigger => <Button {...trigger} data-capture="reuse" variant="ghost" iconAfter="down">{t('d.reuse')}</Button>}</MenuButton>
      <Button variant="ghost" icon="compare" className="lib-compare" data-testid="gallery-compare" title={t('d.compareHint')} disabled={item.archived || !image}
        onClick={() => openProofInCanvas({ historyId: item.id, ...(batchId && { batchId }) })}>{t('d.compare')}</Button>
    </div>
    <div className="lib-reader-body">
      <DetailImage api={api} image={image} title={title} onPrev={onPrev} onNext={onNext} plate={{ caption, aspect: imageAspect(item) }} />
      {tab && <aside className="lib-recipe" aria-label={t('d.recipe')}>
        <Tabs<ImageTab> className="lib-dr-tabs" label={t('d.tab.label')} value={tab} onChange={onTab} tabs={[{ value: 'prompt', label: t('d.tab.prompt') }, { value: 'params', label: t('d.tab.params') }, { value: 'info', label: t('d.tab.info') }]} />
        <div className="lib-recipe-text" key={item.id + tab}>
          {tab === 'prompt' && <PromptSection t={t} detail={detail} />}
          {tab === 'params' && <ParamsSection t={t} detail={detail} mode={mode} />}
          {tab === 'info' && <InfoSection api={api} detail={detail} batches={batches} projects={projects} collections={collections} onOpenQueue={onOpenQueue} />}
          {tab === 'prompt' && hasInputSnapshot(payload.inputSnapshot) && <InputSnapshotSection api={api} history={item} snapshot={payload.inputSnapshot} onOpenItem={onOpenItem} />}
        </div>
      </aside>}
    </div>
  </>;
}

function CopyText({ label, text, t }: { label: ReactNode; text: string; t: UiText }) {
  return <div className="lib-ptext-wrap">
    <div className="lib-plabel">{label}</div>
    <div className="lib-ptext">
      <PromptReadout raw={text} />
      <IconButton className="lib-ptext-cp" size="sm" icon="copy" label={t('c.copy')} onClick={() => { void navigator.clipboard?.writeText(text).then(() => showToast({ message: t('c.copied'), tone: 'ok', durationMs: 1800 })); }} />
    </div>
  </div>;
}

function PromptSection({ t, detail }: { t: UiText; detail: AssetDetail }) {
  const { params, characterSnapshot, characterPrompts } = detail.item.payload;
  const positive = params?.positivePrompt, style = params?.stylePrompt, negative = params?.negativePrompt;
  const characters: Array<{ prompt?: string; negativePrompt?: string }> = characterSnapshot?.captions ?? characterPrompts?.map((prompt: string) => ({ prompt })) ?? [];
  if (!style && !positive && !negative && !characters.length) return <p className="lib-sect ui-muted">{t('d.noPrompt')}</p>;
  return <div className="lib-sect">
    {positive && <CopyText t={t} label={t('d.positive')} text={positive} />}
    {style && <CopyText t={t} label={t('d.style')} text={style} />}
    {characters.map((character, index) => <div key={index} className="lib-sect-sub">
      {character.prompt && <CopyText t={t} label={t('d.char', { n: index + 1 })} text={character.prompt} />}
      {character.negativePrompt && <CopyText t={t} label={t('d.charNegative', { n: index + 1 })} text={character.negativePrompt} />}
    </div>)}
    {negative && <CopyText t={t} label={t('d.negative')} text={negative} />}
  </div>;
}

function ParamsSection({ t, detail, mode }: { t: UiText; detail: AssetDetail; mode: string | null }) {
  const payload = detail.item.payload ?? {};
  const rows: Array<[string, ReactNode]> = [];
  const add = (label: string, value: unknown, render?: ReactNode) => { if (value !== undefined && value !== null && value !== '') rows.push([label, render ?? String(value)]); };
  const onOff = (value: unknown) => value === undefined ? undefined : value ? t('c.on') : t('c.off');
  const params = payload.params ?? {};
  add(t('d.p.model'), payload.model ?? params.model, modelName(String(payload.model ?? params.model)));
  if (mode) add(t('d.p.mode'), mode, t(`mode.${mode}` as 'mode.t2i'));
  add(t('d.p.size'), payload.width && payload.height ? `${payload.width} × ${payload.height}` : undefined);
  add(t('d.p.steps'), params.steps); add(t('d.p.cfg'), params.cfgScale); add(t('d.p.rescale'), params.cfgRescale);
  add(t('d.p.sampler'), params.sampler, samplerName(params.sampler)); add(t('d.p.noise'), params.noiseSchedule);
  const seed = payload.actualSeed ?? params.seed;
  add(t('d.p.seed'), seed, <span className="lib-kv-seed ui-num">{String(seed)}<IconButton size="sm" icon="copy" label={t('d.copySeed')} onClick={() => { void navigator.clipboard?.writeText(String(seed)).then(() => showToast({ message: t('c.copied'), tone: 'ok', durationMs: 1800 })); }} /></span>);
  add(t('d.p.quality'), onOff(params.qualityToggle)); add(t('d.p.uc'), params.ucPreset, ucName(params.ucPreset));
  add(t('d.p.variety'), params.variety ? t('c.on') : undefined); add(t('d.p.transparent'), params.transparentBackground ? t('c.on') : undefined);
  if (!rows.length) return <p className="lib-sect ui-muted">{t('d.p.none')}</p>;
  return <dl className="lib-kv lib-sect">{rows.map(([label, value]) => <div key={label} className="lib-kv-row"><dt>{label}</dt><dd>{value}</dd></div>)}</dl>;
}

function InfoSection({ api, detail, batches, projects, collections, onOpenQueue }: { api: LibraryApi; detail: AssetDetail & { memberships?: Array<{ namespace: string; collectionId: string }> }; batches: BatchIndex; projects: readonly AssetCollection[]; collections: readonly AssetCollection[]; onOpenQueue(): void }) {
  const { t, lang } = useUiText();
  const item = detail.item, payload = item.payload ?? {};
  const source = imageSource(item, batches);
  const project = typeof payload.groupId === 'string' ? projects.find(value => value.id === `history:${payload.groupId}`)?.name ?? payload.groupId : '';
  const inCollections = (detail.memberships ?? []).filter(value => value.namespace === 'user').map(value => collections.find(collection => collection.id === `user:${value.collectionId}`)?.name).filter(Boolean) as string[];
  const queue = payload.queueOrigin as { batchId: string; requestKey: string; itemIndex: number } | undefined;
  const rows: Array<[string, ReactNode]> = [];
  rows.push([t('d.i.source'), source.kind === 'agent' ? <Tag tone="agent" icon="agent">{source.label}</Tag> : t('d.source.manual')]);
  if (queue && source.kind === 'agent') rows.push([t('d.i.batch'), <button type="button" className="lib-link" onClick={onOpenQueue}>{t('d.i.batchRef', { index: String(queue.itemIndex + 1), project: project || t('c.none') })}</button>]);
  rows.push([t('d.i.project'), project || <span className="ui-faint">{t('c.none')}</span>]);
  rows.push([t('d.i.created'), formatWhen(imageCreatedAt(item), lang)]);
  // The file size as the host recorded it (the original asset's byteLength); none when unknown.
  const recorded = Number((detail.assets ?? []).find(asset => asset.role === 'original')?.byteLength ?? payload.byteLength);
  rows.push([t('d.i.file'), <span className="ui-mono lib-kv-file">{fileName(item)}{Number.isFinite(recorded) && recorded > 0 ? ` · ${formatBytes(recorded, lang)}` : ''}</span>]);
  rows.push([t('d.i.colls'), inCollections.length ? inCollections.join(t('c.listSep')) : <span className="ui-faint">{t('c.none')}</span>]);
  return <>
    <dl className="lib-kv lib-sect">{rows.map(([label, value]) => <div key={label} className="lib-kv-row"><dt>{label}</dt><dd>{value}</dd></div>)}
      <div className="lib-kv-row"><dt>{t('d.i.tags')}</dt><dd><CustomTags api={api} detail={detail} /></dd></div>
    </dl>
    <Disclosure summary={t('c.tech')} className="lib-tech">
      <div className="ui-mono lib-tech-body">
        <div>id {item.id}</div><div>revision {item.revision}</div>
        {queue && <><div>batchId {queue.batchId}</div><div>requestKey {queue.requestKey}</div><div>itemIndex {queue.itemIndex}</div></>}
        {payload.generationOrigin?.jobId && <div>jobId {payload.generationOrigin.jobId}</div>}
      </div>
    </Disclosure>
  </>;
}

/** The image's own tags (history only); saved with the image's current revision, never retried. */
function CustomTags({ api, detail }: { api: LibraryApi; detail: AssetDetail }) {
  const { t, lang } = useUiText();
  const tags: string[] = detail.item.payload?.annotation?.customTags ?? [];
  const [input, setInput] = useState('');
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const save = async (next: string[]) => {
    setBusy(true);
    try { await setCustomTags(api, detail.item, next); setInput(''); setAdding(false); }
    catch (failure) { showToast({ message: libraryErrorText(failure, t, lang), tone: 'danger' }); }
    finally { setBusy(false); }
  };
  return <span className="lib-ctags">
    {tags.map(tag => <span key={tag} className="lib-ctag"><Tag tone="accent">{tag}</Tag><button type="button" className="lib-ctag-x" aria-label={t('d.i.removeTag', { name: tag })} disabled={busy} onClick={() => void save(tags.filter(value => value !== tag))}><Icon name="x" size={10} /></button></span>)}
    {adding ? <input className="ui-input lib-ctag-input" autoFocus value={input} disabled={busy} placeholder={t('d.i.tagPlaceholder')} aria-label={t('d.i.tags')} onChange={event => setInput(event.target.value)}
      onKeyDown={event => { if (event.key === 'Enter' && input.trim()) { event.preventDefault(); void save([...tags, input.trim()]); } if (event.key === 'Escape') { event.stopPropagation(); setAdding(false); setInput(''); } }} onBlur={() => { if (!input.trim()) setAdding(false); }} />
      : <button type="button" className="lib-link" onClick={() => setAdding(true)}>{t('d.i.addTag')}</button>}
  </span>;
}
