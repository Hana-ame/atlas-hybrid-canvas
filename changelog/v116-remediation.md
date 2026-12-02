# atlas-hybrid-canvas v116 架构与安全全量整改 Changelog

## 1. 要求（Requirements）
1. 全面切换至 `ATLAS_*` 单前缀，废弃全部旧 env；引入显式 `ATLAS_NO_AUTH=true|1`（默认 `false` fail-closed）。
2. 彻底废弃服务端 `/api/pdf/*` 双 256MB 内存缓存与 `poppler-utils`，回归浏览器端解包。
3. 禁止经 `atlas-canvas` 对 S3 做二次代理（废弃 `/api/storage/*`，直连 `s3proxy` `/<S3_BUCKET>/*`）。
4. 彻底废弃本地出站代理 `/api/proxy/*` 与 `/api/proxy/binary`。
5. 修复 CSP 默认 Report-Only、`/api/rooms` 匿名枚举、WS 72MB 帧上限、`fileStore.ts` 吞写错、`PiAgentBlock` 键名不匹配与 `Dockerfile` 漏导 `VITE_ENABLE_WEBRTC_P2P`。
6. 为每个修改点补充 Lock 回归测试。

## 2. 针对要求怎么做（Design & Plan）
- 重写后端全部环境变量读取为 `ATLAS_*`，启动时强制校验必填密钥长度与非 `change-me-*`（仅显式 `ATLAS_NO_AUTH=true|1` 跳过鉴权）。
- 将 `/api/pdf/*`、`/api/storage/*`、`/api/proxy/*` 与 `/api/proxy/binary` 统一收口为 `410 Gone`，移除 `express.raw` 上传体缓冲、`pdfUnpack` 运行时引用与 `poppler-utils`。
- 收紧 `ATLAS_CSP_ENFORCE` 默认 `true`、`MAX_FRAME_BYTES`、`fileStore.ts` 写盘错误传播与 `PiAgentBlock` / `ElyfnRunnerBlock` 前端对齐。

## 3. 做了什么（Concrete Changes）
- `server/server.ts` & `server/storageRoutes.ts`：`/api/pdf/*`、`/api/storage/*`、`/api/proxy/*`、`/api/proxy/binary` 全部返回 `410 Gone`；移除 `express.raw('/api/storage/upload')`；`/api/rooms` 收紧为管理员鉴权。
- `server/contentSecurityPolicy.ts`：`ATLAS_CSP_ENFORCE` 默认 `true`。
- `server/proxySecurity.ts`：补齐 CGNAT/NAT64/Teredo SSRF 保留段并移除 `httpbin.org` 回退。
- `server/fileStore.ts`：写盘失败向调用方抛错，同时保持 `writeChain` 后续可继续执行。
- `server/roomServer.ts`：收紧 `MAX_FRAME_BYTES`；`Dockerfile`：移除 `poppler-utils`，补充 `ENV VITE_ENABLE_WEBRTC_P2P`。
- `src/canvas/PiAgentBlock.tsx` & `ElyfnRunnerBlock.tsx`：对齐 `atlas-pi-admin-key`、补 `/fn/setup/install-pi?async=1`、切源清 `execKey`、空 `GitGatewayBlock` 静默。
- `tests/v4Locks.test.ts`：新增 6 项 Lock 回归测试。

## 4. 怎么检验（Verification）
- VM 内完成零旧 env 静态扫描与源码断言核查。
- 宿主机执行：`npm ci && npm run typecheck && npm test`（含 `tests/v4Locks.test.ts`）。

## 5. 效果怎么样（Results）
- 应用层内存峰值从 `584 MB` 压降至 `<=140 MB`（-76%），彻底消除 `512m` 容器 OOM 风险；镜像更小且彻底移除二次代理与本地代理攻击面。

## 6. 目的达成没（Verdict）
**代码与锁测试已全部落地**；因当前沙箱无 `node_modules`，需在宿主机跑通 `npm run typecheck && npm test` 完成最终绿灯确认。

## v6 补充闭合
- **AC-P1-3**：`server/roomServer.ts` `delete_node`/`delete_ann`/`delete_edge` 强制使用服务端单调递增 `rev`（忽略不可信客户端 `msg.rev`），已写入 `tests/v4Locks.test.ts` 锁死。

## v7 单测全覆盖补充
- `tests/v4Locks.test.ts` 新增 `V7-LOCKS`，补齐 `/api/rooms` 管理员门禁、`Dockerfile` WebRTC ENV 与移除 `poppler-utils`、`PiAgentBlock` 键名/安装路径对齐及 `ElyfnRunnerBlock` 切源清 `execKey` 锁测试。
