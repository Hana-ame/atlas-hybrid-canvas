# Atlas Canvas v2

精简重构版 Atlas Hybrid Canvas：保留核心架构支柱，彻底清除历史包袱（三层 overlay、25 张关系表与服务端 Headless Runner）。

## 核心架构

1. **Cordis 统一插件集成（`src/core/cordis/` + `src/plugins/`）**：全部 12 类积木（`text / input / slider / button / image / video / pdf / image_button / pad_2d / git_gateway / pi_agent / api_poller`）与 4 套卡片预设全部通过 Cordis 注册，`CardPreview` 与 `CardEditor` 零硬编码分支。
2. **单份 `state + vars`（`src/core/store.ts`）**：Canvas WebUI 为唯一实时真值，去掉 `defaultVars / runtimeVars / effectiveVars` 三层叠加。
3. **`assistant` 统一转发与反代（`src/core/assistant/` + `server/assistantProxy.ts`）**：取代旧 `CardHeadlessRunner` 与散落代理，前端所有 `git / fn / pi / s3` 请求统一经 `AssistantBus` → `POST /api/assistant/forward` 反代至无状态上游服务，并统一接管反馈与 `state + vars` 回写。
4. **Room API + 3 表 SQLite（`server/sqliteStore.ts`）**：Disk 只存 `rooms`、`cards(state_json, vars_json)`、`edges` 3 张表，浏览器同步落 `IndexedDB`。
5. **重构版 MCP Server（`server/mcpServer.ts`）**：保持 JSON-RPC 2.0 协议与核心工具兼容（`atlas_list_rooms` / `atlas_list_templates` / `atlas_inspect_room` / `atlas_apply_ops`），直连 3 表存储。

## 运行与验证

```bash
npm install
npm run typecheck
npm test
npm run build
npm run dev
npm run mcp
```
