import { useEffect, useMemo, useState } from 'react';
import type { TagSuggestion } from './types';

export interface TagMeta {
  /** Verified Chinese gloss (undefined when unknown — never fabricated from English). */
  zh?: string;
  /** Danbooru category: 0=general, 1=artist, 3=copyright, 4=character, 5=meta. */
  category: number;
  count?: number;
}

/** Normalized lookup key: lower-case, underscores turned into single spaces, stripped of `artist:` prefix when lookup needs bare name. */
export function normalizeTagKey(tag: string): string {
  return tag.trim().toLowerCase().replace(/[_\s]+/g, ' ');
}

// Built-in synchronous glossary for instant 0-ms SSR & first-frame rendering (covers common Danbooru tags, quality & UC tags).
const BUILTIN_GLOSSES: ReadonlyArray<readonly [string, string, number?]> = [
  // Counts / Subjects
  ['1girl', '1个女孩', 0], ['2girls', '2个女孩', 0], ['3girls', '3个女孩', 0], ['multiple girls', '多个女孩', 0],
  ['1boy', '1个男孩', 0], ['2boys', '2个男孩', 0], ['multiple boys', '多个男孩', 0],
  ['solo', '单人', 0], ['couple', '双人情侣', 0], ['crowd', '人群', 0], ['no humans', '无人景物', 0],
  // Hair
  ['long hair', '长发', 0], ['very long hair', '超长发', 0], ['short hair', '短发', 0], ['medium hair', '中长发', 0],
  ['twintails', '双马尾', 0], ['ponytail', '马尾', 0], ['high ponytail', '高马尾', 0], ['side ponytail', '侧马尾', 0],
  ['braid', '麻花辫', 0], ['single braid', '单麻花辫', 0], ['twin braids', '双麻花辫', 0], ['brown braid', '棕色麻花辫', 0],
  ['low braided hair', '低麻花辫', 0], ['french braid', '法式编发', 0], ['hair bun', '发髻', 0], ['double bun', '双丸子头', 0],
  ['bangs', '刘海', 0], ['blunt bangs', '齐刘海', 0], ['parted bangs', '分刘海', 0], ['swept bangs', '斜刘海', 0],
  ['hair between eyes', '眉间碎发', 0], ['sidelocks', '耳侧发缕', 0], ['ahoge', '呆毛', 0], ['hime cut', '公主切', 0],
  ['wavy hair', '波浪卷发', 0], ['curly hair', '卷发', 0], ['messy hair', '微乱发丝', 0], ['floating hair', '飘发', 0],
  ['blonde hair', '金发', 0], ['black hair', '黑发', 0], ['white hair', '白发', 0], ['silver hair', '银发', 0],
  ['grey hair', '灰发', 0], ['brown hair', '棕发', 0], ['light brown hair', '浅棕发', 0], ['chestnut hair', '栗色头发', 0],
  ['long silver hair', '银色长发', 0], ['long chestnut hair', '栗色长发', 0],
  ['blue hair', '蓝发', 0], ['light blue hair', '浅蓝发', 0], ['red hair', '红发', 0], ['pink hair', '粉发', 0],
  ['purple hair', '紫发', 0], ['green hair', '绿发', 0], ['orange hair', '橙发', 0], ['multicolored hair', '挑染多色发', 0],
  // Eyes & Face
  ['blue eyes', '蓝瞳', 0], ['red eyes', '红瞳', 0], ['green eyes', '绿瞳', 0], ['yellow eyes', '金瞳', 0],
  ['amber eyes', '琥珀瞳', 0], ['purple eyes', '紫瞳', 0], ['violet eyes', '紫罗兰瞳', 0], ['brown eyes', '棕瞳', 0],
  ['pink eyes', '粉瞳', 0], ['grey eyes', '灰瞳', 0], ['aqua eyes', '水蓝瞳', 0], ['heterochromia', '异色瞳', 0],
  ['closed eyes', '闭眼', 0], ['half-closed eyes', '半阖眼', 0], ['tareme', '下垂眼', 0], ['tsurime', '上挑眼', 0],
  ['smile', '微笑', 0], ['light smile', '浅笑', 0], ['grin', '露齿笑', 0], ['blush', '脸红', 0], ['light blush', '微醺脸红', 0],
  ['open mouth', '微张嘴', 0], ['parted lips', '唇微启', 0], ['crying', '流泪', 0], ['tears', '泪水', 0],
  ['angry', '生气', 0], ['embarrassed', '羞怯', 0], ['surprised', '惊讶', 0], ['expressionless', '无表情', 0],
  ['fang', '小虎牙', 0], ['mole under eye', '眼下泪痣', 0], ['freckles', '雀斑', 0], ['pointy ears', '精灵尖耳', 0],
  // Body & Pose
  ['looking at viewer', '看向镜头', 0], ['looking at another', '看向对方', 0], ['looking back', '回眸', 0],
  ['looking down', '低头看', 0], ['looking up', '仰望', 0], ['looking aside', '侧目', 0], ['facing each other', '面对面', 0],
  ['standing', '站立', 0], ['sitting', '坐姿', 0], ['kneeling', '跪姿', 0], ['lying', '卧姿', 0], ['leaning forward', '前倾', 0],
  ['walking', '行走', 0], ['running', '奔跑', 0], ['arms up', '抬起双臂', 0], ['arms behind back', '双手背在身后', 0],
  ['hand on hip', '单手叉腰', 0], ['outstretched hand', '伸出手', 0], ['holding hands', '牵手', 0], ['holding', '手持', 0],
  ['portrait', '肖像近景', 0], ['close-up', '特写', 0], ['upper body', '上半身', 0], ['cowboy shot', '七分身', 0], ['full body', '全身', 0],
  ['from above', '俯视视角', 0], ['from below', '仰视视角', 0], ['from side', '侧面视角', 0], ['from behind', '背影视角', 0],
  ['dutch angle', '倾斜构图', 0], ['wide shot', '广角远景', 0],
  ['mature female', '成熟女性', 0], ['large breasts', '丰满胸部', 0], ['medium breasts', '适中胸部', 0], ['small breasts', '娇小胸部', 0],
  ['wide hips', '丰臀', 0], ['thick thighs', '饱满大腿', 0], ['bare shoulders', '露肩', 0], ['collarbone', '锁骨', 0],
  // Clothing & Accessories
  ['dress', '连衣裙', 0], ['white dress', '白连衣裙', 0], ['black dress', '黑连衣裙', 0], ['sundress', '夏裙', 0],
  ['school uniform', '校服', 0], ['serafuku', '水手服', 0], ['blazer', '西装外套', 0], ['shirt', '衬衫', 0], ['white shirt', '白衬衫', 0],
  ['collared shirt', '翻领衬衫', 0], ['sweater', '毛衣', 0], ['ribbed sweater', '罗纹毛衣', 0], ['cardigan', '针织开衫', 0],
  ['coat', '大衣', 0], ['winter coat', '冬大衣', 0], ['navy coat', '藏青大衣', 0], ['navy winter coat', '藏青冬大衣', 0],
  ['duffle coat', '牛角扣大衣', 0], ['beige duffle coat', '米色牛角扣大衣', 0], ['trench coat', '风衣', 0],
  ['jacket', '夹克', 0], ['hoodie', '连帽卫衣', 0], ['cape', '斗篷', 0],
  ['skirt', '短裙', 0], ['pleated skirt', '百褶裙', 0], ['long skirt', '长裙', 0], ['shorts', '短裤', 0],
  ['apron', '围裙', 0], ['maid', '女仆装', 0], ['maid headdress', '女仆头饰', 0], ['kimono', '和服', 0], ['yukata', '浴衣', 0],
  ['swimsuit', '泳装', 0], ['bikini', '比基尼', 0], ['armor', '铠甲', 0], ['frills', '荷叶褶边', 0], ['lace', '蕾丝', 0],
  ['scarf', '围巾', 0], ['red scarf', '红围巾', 0], ['white scarf', '白围巾', 0], ['red knitted scarf', '红色针织围巾', 0],
  ['shared scarf', '共用围巾', 0], ['shared red scarf', '共用红围巾', 0], ['necktie', '领带', 0], ['ribbon', '缎带蝴蝶结', 0],
  ['gloves', '手套', 0], ['white gloves', '白手套', 0], ['black gloves', '黑手套', 0], ['mittens', '连指手套', 0], ['white mittens', '白色连指手套', 0],
  ['thighhighs', '过膝长袜', 0], ['white thighhighs', '白丝过膝袜', 0], ['black thighhighs', '黑丝过膝袜', 0],
  ['pantyhose', '连裤丝袜', 0], ['black pantyhose', '黑色连裤袜', 0], ['stockings', '长筒袜', 0], ['boots', '靴子', 0],
  ['hair ornament', '发饰', 0], ['star hair ornament', '星星发饰', 0], ['flower', '花朵', 0], ['camellia', '山茶花', 0],
  ['hairpin', '发簪', 0], ['glasses', '眼镜', 0], ['hat', '帽子', 0], ['beret', '贝雷帽', 0], ['earrings', '耳环', 0],
  ['necklace', '项链', 0], ['choker', '颈圈', 0], ['cat ears', '猫耳', 0], ['animal ears', '兽耳', 0], ['wings', '羽翼', 0], ['halo', '光环', 0], ['tail', '尾巴', 0], ['horns', '犄角', 0],
  // Scene, Weather & Lighting
  ['outdoors', '户外', 0], ['indoors', '室内', 0], ['simple background', '简洁背景', 0], ['white background', '纯白背景', 0],
  ['transparent background', '透明背景', 5], ['blurry background', '背景虚化', 0], ['depth of field', '景深虚化', 0],
  ['winter', '冬日', 0], ['spring', '春日', 0], ['summer', '盛夏', 0], ['autumn', '秋日', 0],
  ['snow', '积雪', 0], ['snowing', '飘雪', 0], ['snowfall', '降雪', 0], ['soft snowfall', '轻柔落雪', 0],
  ['rain', '雨景', 0], ['wind', '微风', 0], ['cloud', '云层', 0], ['cloudy sky', '多云天空', 0],
  ['sky', '天空', 0], ['blue sky', '蓝天', 0], ['night', '夜晚', 0], ['night sky', '夜空', 0], ['starry sky', '璀璨星空', 0],
  ['sunset', '日落黄昏', 0], ['twilight', '暮色', 0], ['blue hour', '蓝调时刻', 0], ['golden hour', '黄金时刻', 0],
  ['moon', '明月', 0], ['moonlight', '月光', 0], ['sunlight', '日光', 0], ['dappled sunlight', '斑驳树影光', 0],
  ['backlighting', '逆光', 0], ['rim lighting', '轮廓光', 0], ['cinematic lighting', '电影感布光', 0],
  ['warm lighting', '暖调灯光', 0], ['warm lamplight', '温暖灯光', 0], ['neon lights', '霓虹灯火', 0], ['bloom', '柔光辉散', 0],
  ['lens flare', '镜头光晕', 0], ['light particles', '光尘微粒', 0], ['chromatic aberration', '微色差', 0],
  ['train station', '火车站台', 0], ['small train station', '小火车站', 0], ['railway', '铁道', 0], ['railway timetable', '列车时刻表', 0],
  ['bench', '长椅', 0], ['street', '街道', 0], ['city', '城市', 0], ['cityscape', '都市天际', 0],
  ['classroom', '教室', 0], ['bedroom', '卧室', 0], ['cafe', '咖啡馆', 0], ['kitchen', '厨房', 0], ['library', '图书馆', 0],
  ['forest', '森林', 0], ['ocean', '大海', 0], ['beach', '海滩', 0], ['cherry blossoms', '樱花', 0], ['petals', '落花瓣', 0], ['fireworks', '烟花', 0],
  // Style & Medium
  ['watercolor (medium)', '水彩画风', 0], ['watercolor', '水彩', 0], ['soft watercolor', '柔和水彩', 0],
  ['oil painting (medium)', '油画质感', 0], ['pastel (medium)', '粉彩画风', 0], ['sketch', '速写草图', 0],
  ['lineart', '线稿', 0], ['fine linework', '细腻线稿', 0], ['clean lines', '干净线条', 0], ['cel shading', '赛璐璐平涂', 0],
  ['soft shading', '柔和阴影', 0], ['painterly', '厚涂笔触', 0], ['muted colors', '低饱和色调', 0], ['muted winter palette', '柔和冬日色调', 0],
  ['pastel colors', '粉嫩色调', 0], ['vibrant colors', '鲜明色彩', 0], ['monochrome', '单色黑白', 0], ['chibi', 'Q版', 0],
  // Quality & Meta
  ['masterpiece', '杰作', 5], ['best quality', '最佳画质', 5], ['very aesthetic', '高审美', 5], ['amazing quality', '极佳品质', 5],
  ['great quality', '优秀品质', 5], ['absurdres', '超高分辨率', 5], ['highres', '高分辨率', 5], ['official art', '官方画风', 5],
  ['year 2024', '2024年代画风', 5], ['year 2025', '2025年代画风', 5], ['anime coloring', '动画上色', 5],
  // Common Negative / UC
  ['lowres', '低分辨率', 5], ['bad anatomy', '人体结构崩坏', 5], ['bad hands', '手部崩坏', 5], ['extra fingers', '多余手指', 5],
  ['missing fingers', '缺失手指', 5], ['fewer digits', '指节缺失', 5], ['extra digits', '多余指节', 5], ['extra limbs', '多余肢体', 5],
  ['bad proportions', '比例失调', 5], ['bad feet', '足部崩坏', 5], ['worst quality', '最差画质', 5], ['low quality', '低画质', 5],
  ['normal quality', '普通画质', 5], ['jpeg artifacts', '压缩噪点', 5], ['blurry', '模糊', 5],
  ['watermark', '水印', 5], ['signature', '签名', 5], ['username', '用户名水印', 5], ['artist name', '画师名水印', 5],
  ['text', '画面文字', 5], ['no text', '无文字', 5], ['error', '画面错误', 5], ['cropped', '画面裁切', 5],
  ['displeasing', '观感不佳', 5], ['very displeasing', '极差观感', 5], ['bad perspective', '透视错误', 5],
];

const memoryCache = new Map<string, TagMeta | null>();
const listeners = new Set<() => void>();

for (const [tag, zh, category = 0] of BUILTIN_GLOSSES) {
  memoryCache.set(normalizeTagKey(tag), { zh, category });
}

function notify() {
  for (const listener of listeners) listener();
}

/** Remember metadata received from autocomplete suggestions so newly picked tags immediately show gloss & category. */
export function rememberTagSuggestions(items: readonly TagSuggestion[]) {
  let changed = false;
  for (const item of items) {
    const key = normalizeTagKey(item.tag);
    if (!key) continue;
    const zh = item.description?.trim() && normalizeTagKey(item.description) !== key ? item.description.trim() : undefined;
    const prev = memoryCache.get(key);
    if (!prev || (!prev.zh && zh)) {
      memoryCache.set(key, { zh: zh ?? prev?.zh, category: item.category ?? prev?.category ?? 0, count: item.count });
      changed = true;
    }
  }
  if (changed) notify();
}

/** Synchronous lookup of whatever is already known in memory (built-in dictionary + resolved IPC cache). */
export function getCachedTagMeta(core: string): TagMeta {
  const trimmed = core.trim();
  if (/^artist:/i.test(trimmed)) {
    const name = normalizeTagKey(trimmed.replace(/^artist:\s*/i, ''));
    const hit = memoryCache.get(name);
    return { zh: hit?.zh, category: 1, count: hit?.count };
  }
  const key = normalizeTagKey(trimmed);
  const hit = memoryCache.get(key);
  if (hit) return hit;
  return { category: 0 };
}

const pendingKeys = new Set<string>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleLookup(keys: readonly string[]) {
  const lookup = typeof window !== 'undefined' ? window.naiDesktop?.lookupTags : undefined;
  if (!lookup) return;
  let added = false;
  for (const key of keys) {
    if (!key || memoryCache.has(key) || pendingKeys.has(key) || key.length > 120 || /[,|{}[\]:<>]/.test(key)) continue;
    pendingKeys.add(key);
    added = true;
  }
  if (!added || flushTimer) return;
  flushTimer = setTimeout(async () => {
    flushTimer = null;
    const batch = [...pendingKeys];
    pendingKeys.clear();
    if (!batch.length) return;
    try {
      const result = await lookup(batch);
      let changed = false;
      for (const key of batch) {
        const entry = result?.[key] ?? result?.[key.replace(/ /g, '_')];
        if (entry) {
          memoryCache.set(key, { zh: entry.zh || undefined, category: entry.category ?? 0, count: entry.count });
          changed = true;
        } else if (!memoryCache.has(key)) {
          memoryCache.set(key, null);
        }
      }
      if (changed) notify();
    } catch {
      for (const key of batch) if (!memoryCache.has(key)) memoryCache.set(key, null);
    }
  }, 32);
}

/** Subscribe to tag gloss & category metadata for a list of core tags (0-ms initial paint + batched local dictionary lookup). */
export function useTagMetaMap(cores: readonly string[], enabled = true): ReadonlyMap<string, TagMeta> {
  const [, bump] = useState(0);
  useEffect(() => {
    const listener = () => bump(v => v + 1);
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }, []);

  const keys = useMemo(() => cores.map(core => normalizeTagKey(core.replace(/^artist:\s*/i, ''))).filter(Boolean), [cores]);
  useEffect(() => {
    if (enabled && keys.length) scheduleLookup(keys);
  }, [enabled, keys]);

  return useMemo(() => {
    const map = new Map<string, TagMeta>();
    for (const core of cores) map.set(core, getCachedTagMeta(core));
    return map;
  }, [cores, keys]); // eslint-disable-line react-hooks/exhaustive-deps
}
