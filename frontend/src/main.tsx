import './ui/tokens.css';
import './ui/fonts.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './i18n';
import { startFonts } from './app/fonts';
import App from './App';
import { listenForPreloadErrors } from './app/chunkLoad';
import './styles.css';
// 部署後舊分頁要的 chunk 已經換掉：自動整頁重新整理一次拿新版（app/chunkLoad.ts）。
listenForPreloadErrors();
startFonts();
createRoot(document.getElementById('root')).render(<StrictMode>
    <App />
  </StrictMode>);
