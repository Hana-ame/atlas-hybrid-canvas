# Changelog — atlas-hybrid-canvas v120 (2026-12-03)

## 1. 摘要
对齐 `README.md` 与服务端真实路由契约，明确标注 `/api/pdf/*` 已退役（`410 Gone`）与 `server/pdfUnpack.ts` 有意保留的 `@deprecated` 状态，并同步 `package.json` 与 `README.md` 版本基线（`v120` / `0.120.0`）。

## 2. 变更清单
- `README.md`：标题版本对齐至 `v120`；路由表将 `/api/pdf/*` 合并标注为 v116 起已退役（统一返回 `410 Gone`）；核心特性第 7 条更新为浏览器端 `unpackPdfBytesInBrowser()` 拆页并移除 `pdftoppm` 服务端描述。
- `server/pdfUnpack.ts`：在头部 `@deprecated` 注释中明确说明 `/api/pdf/*` 已返回 `410 Gone`，本文件有意保留仅供兼容单测与参考，不再由路由挂载。
- `package.json`：版本号由 `0.1.0` 对齐至 `0.120.0`。
