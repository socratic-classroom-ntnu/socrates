// 四種語言一次全部帶進來：只給測試用。app 只下載目前的語言（index.ts 的 loadLocale）。
import hant from './locales/zh-Hant';
import hans from './locales/zh-Hans';
import en from './locales/en';
import es from './locales/es';
import type { Locale } from './locale';
import type { Namespace } from './namespaces';

export { NAMESPACES, type Namespace } from './namespaces';

export const resources: Record<Locale, Record<Namespace, unknown>> = { 'zh-Hant': hant, 'zh-Hans': hans, en, es };
