import './ui/tokens.css';
import './ui/fonts.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { initialLocale, loadInitialLocale } from './i18n';
import { showLocaleLoadFailure } from './app/localeLoadFailure';
import { orderStylesheets } from './app/bootStyles';
import { preloadPath } from './app/preloadPages';
import { loadRest } from './app/loadRest';
import { isLoginOnly } from './app/loginPath';
import { startFonts } from './app/fonts';
import App from './App';
import { listenForPreloadErrors } from './app/chunkLoad';
import './styles.css';
// 部署後舊分頁要的 chunk 已經換掉：自動整頁重新整理一次拿新版（app/chunkLoad.ts）。
listenForPreloadErrors();
startFonts();
preloadPath(window.location.pathname);
const root = document.getElementById('root');
// 語言檔和主程式同時下載（index.html 的 modulepreload），等它和樣式表都好了才換掉靜態外框。
// 不是登入頁就連其餘的一起等（兩份由 index.html 同時下載）。陣列順序有意義：第一包的樣式表要排在完整那份前面
const { pathname, search } = window.location;
Promise.all([loadInitialLocale(), orderStylesheets(), isLoginOnly(pathname, search) ? null : loadRest()]).then(
  () => createRoot(root).render(<StrictMode>
    <App />
  </StrictMode>),
  () => showLocaleLoadFailure(root, initialLocale),
);
