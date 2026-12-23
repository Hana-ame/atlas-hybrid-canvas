# v150 — 按房间懒加载与 LRU 内存驱逐、共享存储原语抽离、RoomState 拆离及重构路线图

## Core
- **按需懒加载 + 有界 LRU 内存驱逐（`server/storage/unifiedStore.ts`）**：
  - 启动 `ensureReady()` 改为仅扫描 `unified-store/rooms/` 建立轻量 `knownRooms` 路径索引，不再把全库所有房间的蓝图与 50 份历史一次性灌入内存；
  - 新增 `loadedRooms` 有界 LRU 缓存（默认 `maxLoadedRooms = 64`）与并发冷读去重 `roomLoadPromises`，在无在途写入时自动驱逐最久未访问的房间，消除多房间长期运行 OOM 隐患；
  - 暴露 `loadedRoomCount()` 只读观测接口（同步补齐 `sqliteBackend.ts` 接口实现）。
- **共享存储工具抽离（`server/storage/storageUtils.ts`）**：
  - 将 `fileStore.ts` 与 `unifiedStore.ts` 重复实现的 `atomicWriteJson`、`fileExists`、`extractNodeFromBlueprint`、`summarizeNodeDiff` 收敛至 `storageUtils.ts` 统一复用。
- **CRDT 房间状态机拆离（`server/roomState.ts`、`server/roomServer.ts`）**：
  - 将 `RoomState`（三集合 LWW 合并、服务端单调递增删除墓碑与容量上限）从 `server/roomServer.ts` 拆出为独立模块 `server/roomState.ts`，使 `roomServer.ts` 专注 WS 传输、心跳广播与防抖落盘。
- **架构重构文档（`docs/REFACTORING_PLAN.md`）**：
  - 输出基于全仓实测的架构债务诊断与 Phase 1–4 分阶段重构方案。

## Gate
- **懒加载与 LRU 驱逐回归锁（`tests/unifiedStore.test.ts`）**：
  - 新增 `v150` 专项测试：验证冷启动不预加载全量房间蓝图（`loadedRoomCount() === 0`）、`maxLoadedRooms: 3` 下写入/读取 6 个房间时内存常驻严格有界且被驱逐房间可无损从磁盘重载，以及 `RoomState` 独立单元行为。
- **架构与门禁验证**：
  - 通过 `check-changelog`、`check-gate-boundary`、`check-architecture-locks`、`tsc --noEmit`、`npm test`、服务端/MCP 打包与前端 Vite 构建。
