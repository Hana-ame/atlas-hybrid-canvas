# v132 审查记录（02：边界校验与独立载体零源控件沙箱）

日期：2026-12-09

## 审查要点

1. **彻底消除 CSP3 `srcdoc` 继承与 `</script>` 插值**：控件沙箱改为独立静态载体 `/sandbox-runner.html`（per-request `'nonce-...'` + `default-src 'none'`）加载 `/sandbox-runner.js`，经 `postMessage` 握手传参，父 SPA 无需放宽 `'unsafe-inline'`，且不存在任何 `<script>` 文本插值面。
2. **原型污染边界收口**：`isVersionedRecord()`、`delete_*` 与 `RoomState.snapshot()` 全面阻断 `__proto__`/`prototype`/`constructor`。
3. **门禁验证**：39/39 单测、6/6 CSP 变异测试、`check-gate-boundary.mjs` 与全量构建均通过。

结论：可发布
