import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './index.css';
import { installMockApi } from './core/net/mockApi';
import { initAuthSession } from './core/net/apiClient';
import { installFlowThrottle } from './canvas-engine/spatial/flowThrottle';
import { ensureCordisRuntimeBootstrapped } from './card-engine/plugins/cordisBootstrap';
import { CanvasErrorBoundary } from './components/CanvasErrorBoundary';

// 统一在入口挂载 /api/* 拦截器，开发态与生产态走同一条路径：
//   - 配置了 VITE_BACKEND_WS_URL  → mockApi 经 WebSocket RPC 转发到真后端（断线再回退本地）
//   - 未配置 VITE_BACKEND_WS_URL  → mockApi 直接在浏览器内跑 apiCore + IndexedDB 作为本地后端
//
// 注意：这里必须是静态 import + 同步调用。用 `await import(...)` 的顶层 await
// 会要求构建 target 提到 es2022，而 Vite 默认 es2020 会直接报
// "Top-level await is not available in the configured target environment"。
installMockApi();
void initAuthSession();
// 扶正 Cordis：在应用入口安装 Cordis 宿主并挂载全部 15 种内置画布控件插件与房间目录。
ensureCordisRuntimeBootstrapped();
// 全局流光节流：单一 8fps 时钟驱动所有虚线/令牌流光（见 src/core/graph/flowThrottle.ts）。
installFlowThrottle();

// 构建更新后，旧标签页仍引用已被替换的按需分包：懒加载失败时自动刷新一次拿到新入口。
window.addEventListener('vite:preloadError', (event) => {
  event.preventDefault();
  const key = 'atlas-chunk-reload-at';
  const last = Number(sessionStorage.getItem(key) || '0');
  if (Date.now() - last > 10_000) {
    sessionStorage.setItem(key, String(Date.now()));
    window.location.reload();
  }
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <CanvasErrorBoundary variant="app">
      <App />
    </CanvasErrorBoundary>
  </StrictMode>
);
