import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ImageSaveNotice } from '../image-save-feedback';
import { ImageSaveNoticeCard } from './ImageSaveFeedback';

function render(notice: Omit<ImageSaveNotice, 'id' | 'kind'>, language = 'en-US') {
  return renderToStaticMarkup(<ImageSaveNoticeCard notice={{ id: 1, kind: 'image', ...notice }} language={language}
    onDismiss={() => {}} onOpen={async () => ({ ok: true })} />);
}

describe('image save feedback in the interface language', () => {
  it('counts each result independently and localizes the location punctuation', () => {
    const saved = render({ state: 'success', saved: 1, path: '/images/a.png' });
    expect(saved).toContain('>Image saved<');
    expect(saved).toContain('>Saved 1 image<');
    expect(saved).toContain('>Saved to: /images/a.png<');
    expect(render({ state: 'partial', saved: 2, failed: 1 })).toContain('Saved 2 images · 1 image failed');
    expect(render({ state: 'partial', saved: 1, failed: 2 })).toContain('Saved 1 image · 2 images failed');
    const zh = render({ state: 'partial', saved: 1, failed: 2, path: '/images' }, 'zh-CN');
    expect(zh).toContain('已保存 1 张 · 失败 2 张');
    expect(zh).toContain('保存位置：/images');
  });

  it('also distinguishes a single pending image from a batch', () => {
    expect(render({ state: 'pending', total: 1 })).toContain('(1 image)');
    expect(render({ state: 'pending', total: 12 })).toContain('(12 images)');
  });
});
