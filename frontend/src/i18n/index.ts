import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';
import { DEFAULT_LOCALE, isLocale, type Locale, readStored, resolveLocale, writeStored } from './locale';
import { NAMESPACES, type Namespace } from './namespaces';

// Before login the account preference is unknown; AuthContext re-applies it after /auth/me.
const initial = resolveLocale({
  stored: readStored(),
  account: null,
  browser: typeof navigator === 'undefined' ? [] : navigator.languages ?? [navigator.language],
});

// 只下載用到的語言；每種語言分兩個檔：登入頁用的（login.ts）和其餘（rest.ts，跟其餘的程式一起載，見 app/loadRest.ts）。
// 每種語言的 key 齊全（keys.test.ts 守住），所以不必另外載備援語言。
type Bundles = Partial<Record<Namespace, unknown>>;
type Loaders = Record<Locale, () => Promise<{ default: Bundles }>>;
/** 匯出給測試換掉，模擬下載中與下載失敗。 */
export const localeLoaders: Loaders = {
  'zh-Hant': () => import('./locales/zh-Hant/login'),
  'zh-Hans': () => import('./locales/zh-Hans/login'),
  en: () => import('./locales/en/login'),
  es: () => import('./locales/es/login'),
};
const restLoaders: Loaders = {
  'zh-Hant': () => import('./locales/zh-Hant/rest'),
  'zh-Hans': () => import('./locales/zh-Hans/rest'),
  en: () => import('./locales/en/rest'),
  es: () => import('./locales/es/rest'),
};

void i18next.use(initReactI18next).init({
  resources: {},
  lng: initial,
  fallbackLng: DEFAULT_LOCALE,
  ns: [...NAMESPACES],
  defaultNS: 'common',
  interpolation: { escapeValue: false },
  initAsync: false,
  showSupportNotice: false,
});
document.documentElement.lang = initial;

export function addLocale(locale: Locale, bundles: Bundles): void {
  for (const [ns, bundle] of Object.entries(bundles)) i18next.addResourceBundle(locale, ns, bundle);
}

// 其餘的程式開始載之後，每種語言都要兩份齊全才算載好
let restWanted = false;
const has = (locale: Locale, ns: Namespace) => i18next.hasResourceBundle(locale, ns);
const loaded = (locale: Locale) => has(locale, 'common') && (!restWanted || has(locale, 'teach'));

async function loadLocale(locale: Locale): Promise<void> {
  const parts: Loaders[] = [];
  if (!has(locale, 'common')) parts.push(localeLoaders);
  if (restWanted && !has(locale, 'teach')) parts.push(restLoaders);
  // 等每個檔都有結果再回報失敗：applyLocale 在這之前要一直擋著重新整理
  const results = await Promise.allSettled(parts.map(async loaders => addLocale(locale, (await loaders[locale]()).default)));
  const failed = results.find(result => result.status === 'rejected');
  if (failed) throw failed.reason;
}

/** 畫登入頁以外的東西之前要等它：目前語言其餘的文字（下載中換了語言就跟著換）。 */
export async function loadRestLocale(): Promise<void> {
  restWanted = true;
  while (!loaded(currentLocale())) await loadLocale(currentLocale());
}

/** 第一次畫面之前要等它：目前語言的文字。 */
export const loadInitialLocale = () => loadLocale(initial);
export const initialLocale = initial;

let latest = 0;

// 使用者切語言的下載期間擋掉 app/chunkLoad.ts 的整頁重新整理；錯誤照樣往上丟。
// 模組載入時就掛：同一個目標的監聽照掛上的順序叫，要排在 main.tsx 掛的那一個前面
let keeping = 0;
window.addEventListener('vite:preloadError', event => { if (keeping) event.stopImmediatePropagation(); }, true);

/**
 * 先下載好再切換，畫面不會出現 key 或空白。下載失敗會 reject，語言維持原本的。
 * `keepPage`（使用者自己切語言）：下載失敗不整頁重新整理（app/chunkLoad.ts），打到一半的內容留著。
 */
export async function applyLocale(locale: Locale, { keepPage = false }: { keepPage?: boolean } = {}): Promise<void> {
  const turn = ++latest;
  // 已經下載過就不要 await：語言在呼叫當下就切換
  while (!loaded(locale)) {
    if (keepPage) keeping += 1;
    try {
      await loadLocale(locale);
    } finally {
      if (keepPage) keeping -= 1;
    }
    if (turn !== latest) return;
  }
  await i18next.changeLanguage(locale);
  writeStored(locale);
  document.documentElement.lang = locale;
}

export function currentLocale(): Locale {
  return isLocale(i18next.language) ? i18next.language : DEFAULT_LOCALE;
}

export default i18next;
