import express from 'express';
import type { RoomBlueprintStoreRegistry } from '../storage/storageTypes';
type listPersistedRoomsFn = (dataDir: string) => Promise<string[]>;
import { normalizeRoomPath } from '../../src/core/sync/roomPath';
import { handleApiRequest, type ApiDeps, type ApiRequest, type ApiResult } from '../../src/core/net/apiCore';
import type { RoomServerHandle } from '../roomServer';

export interface RoomRoutesDeps {
  app: express.Express;
  DATA_DIR: string;
  /**
   * 取实时房间服务句柄。路由注册发生在 attachRoomServer 之前，
   * 直接捕获 roomServer 值会永久拿到 null（协同推送全哑）。
   */
  getRoomServer: () => RoomServerHandle | null;
  requireClientAuth: express.RequestHandler;
  requireRoomReadAuth?: (resolveRoom: (req: express.Request) => string | null) => express.RequestHandler;
  requireRoomWriteAuth?: (resolveRoom: (req: express.Request) => string | null) => express.RequestHandler;
  applyRoomAuthHeaders?: (
    req: express.Request,
    roomPath: string,
    headers: Record<string, string>
  ) => { ok: boolean; status?: number; error?: string; actor?: string };
  verifyAdminAuth: (req: express.Request) => boolean;
  asyncHandler: (fn: (req: express.Request, res: express.Response, next: express.NextFunction) => Promise<void>) => express.RequestHandler;
  safeDecodeRoomParam: (raw: string) => string | null;
  toApiRequest: (req: express.Request) => ApiRequest;
  resolveRoomApiDeps: (roomPath: string) => ApiDeps;
  runSerializedForRoom: <T>(roomPath: string, fn: () => Promise<T>) => Promise<T>;
  writeApiResult: (res: express.Response, result: ApiResult) => void;
  roomBlueprintRegistry: RoomBlueprintStoreRegistry;
  listPersistedRooms: listPersistedRoomsFn;
  getRealClientIp: (req: express.Request) => string;
}

export function registerRoomRoutes(deps: RoomRoutesDeps): void {
  const {
    app, DATA_DIR, getRoomServer, requireClientAuth, requireRoomReadAuth, requireRoomWriteAuth, applyRoomAuthHeaders, verifyAdminAuth,
    asyncHandler, safeDecodeRoomParam, toApiRequest, resolveRoomApiDeps,
    runSerializedForRoom, writeApiResult, roomBlueprintRegistry, listPersistedRooms,
    getRealClientIp,
  } = deps;
  const readRoomGuard = requireRoomReadAuth
    ? requireRoomReadAuth((req) => {
        const paramRoom = String((req.params as Record<string, string>)[0] || '');
        if (paramRoom) return safeDecodeRoomParam(paramRoom);
        const queryOrHeader = String(req.query.room || req.header('x-room-path') || '');
        return queryOrHeader ? normalizeRoomPath(queryOrHeader) : 'atlas-main';
      })
    : requireClientAuth;
  app.get('/api/room/stats', requireClientAuth, (_req, res) => {
    const roomServer = getRoomServer();
    if (!roomServer) {
      res.status(503).json({ ok: false, error: '房间服务尚未就绪' });
      return;
    }
    res.json({ ok: true, ...roomServer.stats() });
  });

  // 房间枚举接口仅允许管理员密钥或显式 ATLAS_NO_AUTH=true 访问，禁止在未设 ATLAS_SESSION_SECRET 时静默放行
  app.get('/api/rooms', (req, res, next) => {
    if (!verifyAdminAuth(req)) {
      res.status(401).json({
        ok: false,
        error: '未授权访问房间列表：需要管理员密钥（X-Blueprint-Save-Key 或 X-Storage-Admin-Key）',
      });
      return;
    }
    next();
  }, asyncHandler(async (_req, res) => {
    const persisted = await listPersistedRooms(DATA_DIR);
    const roomServer = getRoomServer();
    res.json({
      ok: true,
      active: roomServer ? roomServer.stats() : { rooms: 0, clients: 0 },
      persisted,
    });
  }));

  app.get(/^\/api\/rooms\/(.+)\/blueprint$/, readRoomGuard, asyncHandler(async (req, res) => {
    const roomPath = safeDecodeRoomParam(String((req.params as Record<string, string>)[0] || ''));
    if (!roomPath) {
      res.status(400).json({ ok: false, error: '非法房间路径编码' });
      return;
    }
    const apiReq = toApiRequest(req);
    // 乐观锁一致性：serverRevision 必须已包含尚未落盘的 WS 编辑。否则客户端读到旧
    // revision，紧接着的写请求在处理开头 flush 掉待落盘快照（unified 存储每次 putRoom
    // 都会 +1），于是自己把自己顶成 409。
    await getRoomServer()?.flushRoomSnapshot(roomPath);
    const result = await handleApiRequest(resolveRoomApiDeps(roomPath), {
      ...apiReq,
      path: '/api/blueprint',
    });
    if (!result) {
      res.status(404).json({ ok: false, error: '未实现的蓝图读取接口' });
      return;
    }
    writeApiResult(res, result);
  }));

  app.post(/^\/api\/rooms\/(.+)\/blueprint\/publish$/, requireClientAuth, asyncHandler(async (req, res) => {
    const roomPath = safeDecodeRoomParam(String((req.params as Record<string, string>)[0] || ''));
    if (!roomPath) {
      res.status(400).json({ ok: false, error: '非法房间路径编码' });
      return;
    }
    await runSerializedForRoom(roomPath, async () => {
      const apiReq = toApiRequest(req);
      const authCheck = applyRoomAuthHeaders
        ? applyRoomAuthHeaders(req, roomPath, apiReq.headers)
        : { ok: true };
      if (!authCheck.ok) {
        res.status(authCheck.status || 403).json({ ok: false, error: authCheck.error || '无权发布到此房间' });
        return;
      }
      const result = await handleApiRequest(resolveRoomApiDeps(roomPath), {
        ...apiReq,
        path: '/api/blueprint/publish',
      });
      if (!result) {
        res.status(404).json({ ok: false, error: '未实现的蓝图发布接口' });
        return;
      }
      if (result.status === 200) {
        const bp = (req.body as { blueprint?: unknown } | undefined)?.blueprint;
        if (bp) {
          await roomBlueprintRegistry.getStore(roomPath).recordHistory('publish', {
            actor: authCheck.actor || getRealClientIp(req),
            summary: authCheck.actor ? `成员 ${authCheck.actor} 发布蓝图` : '管理员发布蓝图',
            blueprint: bp,
          });
          getRoomServer()?.syncPublishedBlueprint(roomPath, bp);
        }
      }
      writeApiResult(res, result);
    });
  }));

  app.get(/^\/api\/rooms\/(.+)\/history$/, readRoomGuard, asyncHandler(async (req, res) => {
    const roomPath = safeDecodeRoomParam(String((req.params as Record<string, string>)[0] || ''));
    if (!roomPath) {
      res.status(400).json({ ok: false, error: '非法房间路径编码' });
      return;
    }
    const nodeId = typeof req.query.nodeId === 'string' && req.query.nodeId.trim() ? req.query.nodeId.trim() : undefined;
    const entries = await roomBlueprintRegistry.getStore(roomPath).listHistory(nodeId ? { nodeId } : undefined);
    res.json({ ok: true, room: roomPath, entries });
  }));

  app.get('/api/history', readRoomGuard, asyncHandler(async (req, res) => {
    const roomPath = normalizeRoomPath(String(req.query.room || req.header('x-room-path') || ''));
    const nodeId = typeof req.query.nodeId === 'string' && req.query.nodeId.trim() ? req.query.nodeId.trim() : undefined;
    const entries = await roomBlueprintRegistry.getStore(roomPath).listHistory(nodeId ? { nodeId } : undefined);
    res.json({ ok: true, room: roomPath, entries });
  }));

  const writeRoomGuard = requireRoomWriteAuth
    ? requireRoomWriteAuth((req) => {
        const paramRoom = String((req.params as Record<string, string>)[0] || '');
        return paramRoom ? safeDecodeRoomParam(paramRoom) : null;
      })
    : requireClientAuth;

  /**
   * v160：单卡片局部属性回退（仅恢复指定 nodeId 在历史版本 vN 中的全部或指定字段，不影响同房其他卡片）。
   */
  app.post(/^\/api\/rooms\/(.+)\/nodes\/([^/]+)\/rollback$/, writeRoomGuard, asyncHandler(async (req, res) => {
    const roomPath = safeDecodeRoomParam(String((req.params as Record<string, string>)[0] || ''));
    if (!roomPath) {
      res.status(400).json({ ok: false, error: '非法房间路径编码' });
      return;
    }
    let nodeId = '';
    try {
      nodeId = decodeURIComponent(String((req.params as Record<string, string>)[1] || '')).trim();
    } catch {
      nodeId = '';
    }
    if (!nodeId) {
      res.status(400).json({ ok: false, error: '非法 nodeId 参数' });
      return;
    }
    const body = (req.body || {}) as { version?: unknown; fields?: unknown; actor?: unknown };
    const version = Number(body.version);
    if (!Number.isInteger(version) || version < 1) {
      res.status(400).json({ ok: false, error: 'version 必须为正整数' });
      return;
    }
    const fields = Array.isArray(body.fields)
      ? body.fields.filter((f): f is string => typeof f === 'string' && f.trim().length > 0)
      : undefined;
    const actor = typeof body.actor === 'string' && body.actor.trim() ? body.actor.trim() : getRealClientIp(req);

    await runSerializedForRoom(roomPath, async () => {
      await getRoomServer()?.flushRoomSnapshot(roomPath);
      const store = roomBlueprintRegistry.getStore(roomPath);
      if (!store.rollbackNodeToVersion) {
        res.status(501).json({ ok: false, error: '当前存储后端不支持单卡片局部回退' });
        return;
      }
      const result = await store.rollbackNodeToVersion(nodeId, version, { fields, actor });
      if (!result.ok) {
        res.status(404).json({ ok: false, error: result.error || '单卡片局部回退失败' });
        return;
      }
      getRoomServer()?.syncPublishedBlueprint(roomPath, result.blueprint);
      res.json({
        ok: true,
        room: roomPath,
        nodeId,
        version,
        fields: fields ?? null,
        revision: result.revision,
        node: result.node,
        entry: result.entry,
      });
    });
  }));

  /**
   * v160：一键克隆副本房间试跑（替代高复杂度图结构三路合并，隔离落盘到独立 Per-Room SQLite）。
   */
  app.post(/^\/api\/rooms\/(.+)\/clone$/, readRoomGuard, asyncHandler(async (req, res) => {
    const sourceRoom = safeDecodeRoomParam(String((req.params as Record<string, string>)[0] || ''));
    if (!sourceRoom) {
      res.status(400).json({ ok: false, error: '非法源房间路径编码' });
      return;
    }
    const body = (req.body || {}) as { targetRoom?: unknown; overwrite?: unknown; actor?: unknown };
    const rawTarget =
      typeof body.targetRoom === 'string' && body.targetRoom.trim()
        ? body.targetRoom.trim()
        : `${sourceRoom}-clone-${Date.now().toString(36)}`;
    const targetRoom = normalizeRoomPath(rawTarget);
    if (targetRoom === sourceRoom) {
      res.status(400).json({ ok: false, error: '目标副本房间不能与源房间相同' });
      return;
    }
    if (applyRoomAuthHeaders) {
      const targetAuth = applyRoomAuthHeaders(req, targetRoom, {});
      if (!targetAuth.ok) {
        res.status(targetAuth.status || 403).json({ ok: false, error: targetAuth.error || '无权写入目标副本房间' });
        return;
      }
    }

    await runSerializedForRoom(sourceRoom, async () => {
      const sourceStore = roomBlueprintRegistry.getStore(sourceRoom);
      const liveSnap = await getRoomServer()?.flushRoomSnapshot(sourceRoom);
      const sourceBp = liveSnap ?? (await sourceStore.readBlueprint());
      if (!sourceBp || typeof sourceBp !== 'object') {
        res.status(404).json({ ok: false, error: `源房间 ${sourceRoom} 尚无已保存蓝图` });
        return;
      }
      const clonedBp = JSON.parse(JSON.stringify(sourceBp)) as {
        nodes?: Record<string, unknown>;
        edges?: Record<string, unknown>;
      };

      await runSerializedForRoom(targetRoom, async () => {
        const targetStore = roomBlueprintRegistry.getStore(targetRoom);
        const existing = await targetStore.readBlueprint();
        if (existing && body.overwrite !== true) {
          res.status(409).json({
            ok: false,
            error: `目标副本房间 ${targetRoom} 已存在，请换一个名称或显式传入 overwrite: true`,
          });
          return;
        }
        await targetStore.writeBlueprint(clonedBp);
        const revision = await targetStore.readRevision();
        const actor = typeof body.actor === 'string' && body.actor.trim() ? body.actor.trim() : getRealClientIp(req);
        await targetStore.recordHistory('publish', {
          actor,
          summary: `从房间 ${sourceRoom} 一键克隆副本`,
          blueprint: clonedBp,
        });
        getRoomServer()?.syncPublishedBlueprint(targetRoom, clonedBp);
        res.status(201).json({
          ok: true,
          sourceRoom,
          targetRoom,
          revision,
          nodeCount: Object.keys(clonedBp.nodes || {}).length,
          edgeCount: Object.keys(clonedBp.edges || {}).length,
        });
      });
    });
  }));

}
