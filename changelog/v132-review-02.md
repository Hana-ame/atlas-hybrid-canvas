# v132 审查记录（02：边界校验与零源控件沙箱加固）

日期：2026-12-09

## 审查范围

- `src/core/boundarySchemas.ts`、`src/core/types.ts`、`src/core/roomPath.ts`、`src/core/crdt.ts`、`src/core/remoteBlueprint.ts`、`src/core/webrtcMesh.ts`、`server/roomServer.ts`、`server/fileStore.ts`
- `src/core/scriptSandbox.ts`、`server/contentSecurityPolicy.ts`、`scripts/security-mutations.mjs`
- `tests/boundarySchemas.test.ts`、`tests/scriptSandbox.test.ts`、`tests/contentSecurityPolicy.test.ts`

## 审查要点

1. **沙箱隔离彻底性**：同源 `blob:` Worker 路径已完全移除；控件脚本运行在不透明 `null` 源的 `<iframe sandbox="allow-scripts">` 内，并叠加子文档 `default-src 'none'` CSP，绕过正则触发动态 `import()` 亦无法发起同源带 Cookie 请求。
2. **CSP 策略最小权限**：父文档 `'frame-src'` 仅放宽至 `'self'` 以承载 `srcdoc`，外部域 iframe 仍被拦截；`csp-frame-src-open` 等 6 个安全变异体全部被单测杀死。
3. **架构与边界守卫**：`boundarySchemas.ts` 作为叶子原语未引入任何循环依赖或跨层耦合；`check-gate-boundary.mjs` 0 违规。

结论：可发布
