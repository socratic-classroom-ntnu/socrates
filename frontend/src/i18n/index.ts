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

// 只下載用到的語言，一種一個檔。每種語言的 key 齊全（keys.test.ts 守住），所以不必另外載備援語言。
/** 匯出給測試換掉，模擬下載中與下載失敗。 */
export const localeLoaders: Record<Locale, () => Promise<{ default: Record<Namespace, unknown> }>> = {
  'zh-Hant': () => import('./locales/zh-Hant'),
  'zh-Hans': () => import('./locales/zh-Hans'),
  en: () => import('./locales/en'),
  es: () => import('./locales/es'),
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

export function addLocale(locale: Locale, bundles: Record<Namespace, unknown>): void {
  for (const ns of NAMESPACES) i18next.addResourceBundle(locale, ns, bundles[ns]);
}

const loaded = (locale: Locale) => i18next.hasResourceBundle(locale, 'common');

async function loadLocale(locale: Locale): Promise<void> {
  if (!loaded(locale)) addLocale(locale, (await localeLoaders[locale]()).default);
}

/** 第一次畫面之前要等它：目前語言的文字。 */
export const loadInitialLocale = () => loadLocale(initial);
export const initialLocale = initial;

let latest = 0;

/** 先下載好再切換，畫面不會出現 key 或空白。下載失敗會 reject，語言維持原本的。 */
export async function applyLocale(locale: Locale): Promise<void> {
  const turn = ++latest;
  // 已經下載過就不要 await：語言在呼叫當下就切換
  if (!loaded(locale)) {
    await loadLocale(locale);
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
