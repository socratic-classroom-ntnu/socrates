import { LOCALES } from './locale';
import { NAMESPACES, resources } from './resources';

function flatKeys(value: unknown, prefix = ''): string[] {
  if (typeof value === 'string') return [prefix];
  return Object.entries(value as Record<string, unknown>).flatMap(([key, child]) =>
    flatKeys(child, prefix ? `${prefix}.${key}` : key));
}

function flatValues(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  return Object.values(value as Record<string, unknown>).flatMap(flatValues);
}

// en／es 可以在 zh-Hant 既有的 key 上加 _one／_other（i18next 依 count 挑單複數）
const PLURAL_LOCALES = ['en', 'es'] as const;
const PLURAL = /_(one|other)$/;

test('every locale has exactly the zh-Hant keys', () => {
  for (const ns of NAMESPACES) {
    const expected = flatKeys(resources['zh-Hant'][ns]).sort();
    for (const locale of LOCALES) {
      const plural = (PLURAL_LOCALES as readonly string[]).includes(locale);
      const keys = flatKeys(resources[locale][ns]).filter(key => !(plural && PLURAL.test(key))).sort();
      expect({ locale, ns, keys }).toEqual({ locale, ns, keys: expected });
    }
  }
});

test('plural suffixes come in pairs on existing keys', () => {
  for (const ns of NAMESPACES) {
    const base = new Set(flatKeys(resources['zh-Hant'][ns]));
    for (const locale of PLURAL_LOCALES) {
      const keys = new Set(flatKeys(resources[locale][ns]));
      for (const key of keys) {
        if (!PLURAL.test(key)) continue;
        const stem = key.replace(PLURAL, '');
        expect({ locale, ns, key, base: base.has(stem) }).toEqual({ locale, ns, key, base: true });
        expect({ locale, ns, key, pair: keys.has(stem + '_one') && keys.has(stem + '_other') }).toEqual({ locale, ns, key, pair: true });
      }
    }
  }
});

test('english count nouns have a singular form in en and es', () => {
  // 「{{count}} questions」這類句子在 en 是複數名詞，1 的時候要換成單數
  for (const ns of NAMESPACES) {
    const en = flatKeys(resources.en[ns]);
    const pick = (tree: unknown, key: string) => key.split('.').reduce((node, part) => (node as Record<string, unknown>)[part], tree);
    for (const key of en) {
      if (PLURAL.test(key) || !/\{\{count\}\} [a-z]+s\b/.test(pick(resources.en[ns], key) as string)) continue;
      for (const locale of PLURAL_LOCALES) {
        expect({ locale, ns, key, one: typeof pick(resources[locale][ns], key + '_one') }).toEqual({ locale, ns, key, one: 'string' });
      }
    }
  }
});

test('no empty translations', () => {
  for (const locale of LOCALES) for (const ns of NAMESPACES) {
    for (const value of flatValues(resources[locale][ns])) expect(value.trim()).not.toBe('');
  }
});

test('english and spanish contain no CJK characters or fullwidth punctuation', () => {
  for (const locale of ['en', 'es'] as const) for (const ns of NAMESPACES) {
    for (const value of flatValues(resources[locale][ns])) expect(value).not.toMatch(/[\u3400-\u9fff\u3000-\u303f\u30fb\uff00-\uffef]/);
  }
});

// 簡體字表取自 GB2312 的漢字區（B0A1–F7FE）：簡繁同形的字都在表裡，不會誤判。
// 表裡也收了少數繁體字；其中在簡體文案裡一定是錯字的另外列出，「著」「乾」「藉」等簡體也會用的不列。
test('zh-Hans contains no traditional characters', () => {
  const decoder = new TextDecoder('gb18030');
  const simplified = new Set<string>();
  for (let high = 0xb0; high <= 0xf7; high += 1) {
    for (let low = 0xa1; low <= 0xfe; low += 1) simplified.add(decoder.decode(new Uint8Array([high, low])));
  }
  for (const char of '於後麼夥') simplified.delete(char);
  const traditional = (text: string) => [...text].filter(char => /\p{Script=Han}/u.test(char) && !simplified.has(char)).join('');
  expect(traditional('準備確認後給於')).toBe('準備確認後給於');
  expect(traditional('准备确认著作，乾坤，慰藉，目前的服务')).toBe('');
  for (const ns of NAMESPACES) for (const value of flatValues(resources['zh-Hans'][ns])) {
    expect({ value, chars: traditional(value) }).toEqual({ value, chars: '' });
  }
});

test('interpolation placeholders match zh-Hant in every locale', () => {
  const placeholders = (text: string) => (text.match(/\{\{\s*\w+\s*\}\}/g) ?? []).sort();
  for (const ns of NAMESPACES) {
    const base = resources['zh-Hant'][ns];
    for (const key of flatKeys(base)) {
      const pick = (tree: unknown) => key.split('.').reduce((node, part) => (node as Record<string, unknown>)[part], tree) as string;
      for (const locale of LOCALES) expect(placeholders(pick(resources[locale][ns]))).toEqual(placeholders(pick(base)));
    }
  }
});

test('spanish calls the scenario "escenario" everywhere, on its tab as in its heading', () => {
  for (const ns of NAMESPACES) for (const value of flatValues(resources.es[ns])) expect(value).not.toMatch(/situaci[oó]n/i);
  const es = resources.es as unknown as { materials: { tabs: { scenario: string } }; solo: { scenarioTitle: string } };
  expect(es.solo.scenarioTitle).toBe(`${es.materials.tabs.scenario} {{number}}`);
});

test('a teacher name that already carries the title is not titled twice', () => {
  // 建課提示請老師填「王老師」這種稱呼
  for (const locale of ['zh-Hant', 'zh-Hans'] as const) {
    const { learn, join } = resources[locale] as unknown as { learn: { teacher: string }; join: { course: { teacher: string }; activity: { byline: string } } };
    for (const line of [learn.teacher, join.course.teacher, join.activity.byline]) {
      expect(line).not.toMatch(/老[師师]/);
    }
  }
});

test('zh-Hans uses one mainland word for each of these, not the Taiwan one', () => {
  const words = { 网路: '网络', 搜寻: '搜索', 储存: '保存', 贴上: '粘贴', 设定: '设置', 建立: '创建', 栏位: '字段', 载入: '加载', 帐号: '账号', 字元: '字符', 连线: '连接' };
  for (const ns of NAMESPACES) for (const value of flatValues(resources['zh-Hans'][ns])) {
    expect({ value, found: Object.keys(words).filter(word => value.includes(word)) }).toEqual({ value, found: [] });
  }
});

test('one punctuation style and one form of address inside Chinese text', () => {
  for (const locale of ['zh-Hant', 'zh-Hans'] as const) for (const ns of NAMESPACES) for (const value of flatValues(resources[locale][ns])) {
    expect(value).not.toContain('您');
    if (locale === 'zh-Hans') expect({ value, mixed: value.includes('「') && value.includes('“') }).toEqual({ value, mixed: false });
  }
});

test('spanish uses one word for the teacher and one for the API key', () => {
  for (const ns of NAMESPACES) for (const value of flatValues(resources.es[ns])) expect(value).not.toMatch(/profesor|clave API/i);
});

test('the teacher breadcrumbs name the home page as its title does', () => {
  for (const locale of LOCALES) {
    const { home, editor, teach } = resources[locale] as unknown as {
      home: { teach: { title: string } }; editor: { crumb: string }; teach: { transcript: { crumb: { home: string } } };
    };
    expect([locale, editor.crumb, teach.transcript.crumb.home]).toEqual([locale, home.teach.title, home.teach.title]);
  }
});

test('a student’s view is called a stance in english wherever it is labelled', () => {
  const { solo } = resources.en as unknown as { solo: unknown };
  for (const value of flatValues(solo)) expect(value).not.toMatch(/\bposition\b/i);
});
