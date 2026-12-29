import './ui/tokens.css';
import './ui/fonts.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { initialLocale, loadInitialLocale } from './i18n';
import { showLocaleLoadFailure } from './app/localeLoadFailure';
import { orderStylesheets } from './app/bootStyles';
import { preloadPath } from './app/preloadPages';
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
Promise.all([loadInitialLocale(), orderStylesheets()]).then(
  () => createRoot(root).render(<StrictMode>
    <App />
  </StrictMode>),
  () => showLocaleLoadFailure(root, initialLocale),
);
