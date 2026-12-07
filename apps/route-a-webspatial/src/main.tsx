import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/spatial.css';
import { App } from './App';

// 自愈保护：若被工具重写至非安全上下文 http://10.0.2.2:5173（会导致 Chromium 屏蔽 navigator.xr 无法进全景），
// 自动探测 adb reverse 下的 http://localhost:5173 并无缝跳转以解锁 WebXR 全景模式！
if (
  window.location.protocol === 'http:' &&
  window.location.hostname === '10.0.2.2' &&
  !window.isSecureContext
) {
  const targetLocalUrl = `http://localhost:${window.location.port || '5173'}${window.location.pathname}${window.location.search}`;
  fetch(`http://localhost:${window.location.port || '5173'}/manifest.webmanifest`, { mode: 'no-cors' })
    .then(() => {
      window.location.replace(targetLocalUrl);
    })
    .catch(() => {
      // 若尚未执行 adb reverse，保留当前页面并在联调 HUD 中提示
    });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
