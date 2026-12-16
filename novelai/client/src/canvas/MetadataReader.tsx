import { useEffect, useState } from 'react';
import { Button, Dialog, Icon, Spinner, showToast } from '../ui';
import { useUiText } from '../ui/i18n';
import type { ImageMetadataReport } from '../png-meta';
import { applyReportToCanvas, readReport, reportFields, reportHasSettings } from '../library/image-meta';
import { modelName, samplerName } from '../library/present';
import './dialogs.css';

/**
 * 图片原数据 of the canvas's image: the settings inside the file, read here by the renderer parser (png-meta.ts:
 * NovelAI, Stable Diffusion, ComfyUI), then used on the canvas (prompt, characters, parameters) or closed. Nothing is
 * imported anywhere.
 */
export function MetadataReader({ file, onClose }: { file: File; onClose(): void }) {
  const { t } = useUiText();
  const [url] = useState(() => typeof URL.createObjectURL === 'function' ? URL.createObjectURL(file) : '');
  const [report, setReport] = useState<ImageMetadataReport | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void file.arrayBuffer().then(buffer => readReport(buffer)).catch(() => null).then(value => { if (live) setReport(value); });
    return () => { live = false; if (url) URL.revokeObjectURL?.(url); };
  }, []);
  const settings = reportHasSettings(report), fields = report ? reportFields(report) : null;
  return <Dialog open onClose={onClose} title={t('imp.read.title')} description={file.name} icon="image" width={640}
    footer={<>
      <Button variant="ghost" onClick={onClose}>{t('imp.read.skip')}</Button>
      <Button icon="canvas" variant="primary" disabled={!settings} title={t('imp.read.reuseHint')} onClick={() => { applyReportToCanvas(report!); showToast({ message: t('imp.reused'), tone: 'ok' }); onClose(); }} data-testid="metadata-reader-reuse">{t('imp.read.reuse')}</Button>
    </>}>
    <div className="cv-read" data-testid="metadata-reader">
      <div className="cv-read-img">{url ? <img src={url} alt={file.name} /> : <Icon name="image" size={28} />}</div>
      <div className="cv-read-body">
        {report === undefined ? <p className="ui-muted" role="status"><Spinner size={14} /> {t('imp.read.reading')}</p> : !settings || !fields ? <p className="ui-muted">{t('imp.read.none')}</p> : <>
          <p className="ui-faint">{t('imp.read.kind', { kind: report!.kind === 'novelai' ? 'NovelAI' : report!.kind === 'stable-diffusion' ? 'Stable Diffusion' : report!.kind === 'comfyui' ? 'ComfyUI' : report!.software || '—' })}</p>
          {fields.stylePrompt && <><div className="cv-read-l">{t('d.style')}</div><div className="cv-read-text ui-mono">{fields.stylePrompt}</div></>}
          {fields.positivePrompt && <><div className="cv-read-l">{t('d.positive')}</div><div className="cv-read-text ui-mono">{fields.positivePrompt}</div></>}
          {fields.negativePrompt && <><div className="cv-read-l">{t('d.negative')}</div><div className="cv-read-text ui-mono">{fields.negativePrompt}</div></>}
          <dl className="cv-read-kv">
            {fields.model && <div><dt>{t('d.p.model')}</dt><dd>{modelName(fields.model)}</dd></div>}
            {fields.width && fields.height && <div><dt>{t('d.p.size')}</dt><dd className="ui-num">{fields.width} × {fields.height}</dd></div>}
            {fields.steps !== undefined && <div><dt>{t('d.p.steps')}</dt><dd className="ui-num">{fields.steps}</dd></div>}
            {fields.cfgScale !== undefined && <div><dt>{t('d.p.cfg')}</dt><dd className="ui-num">{fields.cfgScale}</dd></div>}
            {fields.sampler && <div><dt>{t('d.p.sampler')}</dt><dd>{samplerName(fields.sampler)}</dd></div>}
            {fields.seed !== undefined && <div><dt>{t('d.p.seed')}</dt><dd className="ui-num">{fields.seed}</dd></div>}
            {fields.characters.length > 0 && <div><dt>{t('imp.read.characters', { n: fields.characters.length })}</dt><dd className="ui-mono">{fields.characters.map(value => value.prompt).join(' | ')}</dd></div>}
          </dl>
        </>}
      </div>
    </div>
  </Dialog>;
}
