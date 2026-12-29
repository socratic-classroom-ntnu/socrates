import '@testing-library/jest-dom';
import { cleanup, configure } from '@testing-library/react';
import { TextDecoder, TextEncoder } from 'node:util';
import { vi } from './testkit';
import { addLocale, applyLocale } from './i18n';
import { resources } from './i18n/resources';
import { LOCALES } from './i18n/locale';
// app 一次只下載一種語言；測試先全部放好，切換語言才是同步的。
for (const locale of LOCALES) addLocale(locale, resources[locale]);
Object.defineProperty(globalThis, 'TextEncoder', { configurable: true, value: TextEncoder });
Object.defineProperty(globalThis, 'TextDecoder', { configurable: true, value: TextDecoder });
const stored = new Map();
vi.stubGlobal('localStorage', {
    clear: () => stored.clear(), getItem: (key) => stored.get(key) ?? null,
    setItem: (key, value) => stored.set(key, value), removeItem: (key) => stored.delete(key),
});
Object.defineProperty(globalThis, 'crypto', { configurable: true, value: { randomUUID: () => '00000000-0000-4000-8000-000000000001' } });
Object.defineProperty(window, 'matchMedia', { configurable: true, value: (query) => ({
        matches: false, media: query, onchange: null, addListener() { }, removeListener() { },
        addEventListener() { }, removeEventListener() { }, dispatchEvent() { return true; },
    }) });
Element.prototype.scrollIntoView = jest.fn();
// jsdom has no canvas: getContext logs "Not implemented" and returns null. Return null quietly; tests that draw spy on it.
HTMLCanvasElement.prototype.getContext = () => null;
// 測試裡的路由器預設跟 App.tsx 用同一組設定，不必每個檔案各寫一次。
jest.mock('react-router-dom', () => {
    const { createElement } = jest.requireActual('react');
    const actual = jest.requireActual('react-router-dom');
    const { ROUTER_OPTIONS } = jest.requireActual('./app/routerOptions');
    return {
        ...actual,
        MemoryRouter: (props) => createElement(actual.MemoryRouter, { ...ROUTER_OPTIONS, ...props }),
        BrowserRouter: (props) => createElement(actual.BrowserRouter, { ...ROUTER_OPTIONS, ...props }),
    };
});
// findBy* / waitFor 預設只等 1 秒。整套一起跑（預設 16 個 worker）時，有些大頁面第一次畫出來要 1.3 秒左右，
// 會剛好超時而失敗；單獨跑卻都過。這只是放寬「等多久才放棄」，等得到就立刻往下，不會讓測試變慢。
configure({ asyncUtilTimeout: 4000 });
// Tests read zh-Hant text unless they switch language themselves; jsdom reports en-US.
beforeEach(async () => { localStorage.clear(); await applyLocale('zh-Hant'); localStorage.clear(); });
afterEach(() => { cleanup(); jest.restoreAllMocks(); });

// What useResource keeps between visits must not carry from one test to the next.
afterEach(() => { jest.requireActual<typeof import('./contract/resourceCache')>('./contract/resourceCache').clearResourceCache() })
