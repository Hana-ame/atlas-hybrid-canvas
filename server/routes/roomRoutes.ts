import express from 'express';
import { createRoomBlueprintStoreRegistry, listPersistedRooms } from '../fileStore';
type RoomBlueprintStoreRegistry = ReturnType<typeof createRoomBlueprintStoreRegistry>;
import { parseEnvBool } from '../storageRoutes';
import { DEFAULT_ROOM_PATH, normalizeRoomPath } from '../../src/core/roomPath';
import {
  applyAgentOperations,
  getAgentToolSchema,
  listAgentTemplates,
  summarizeBlueprintForAgent,
} from '../../src/core/agentOps';
import { issueSignedSessionToken } from '../authSession';
import { handleApiRequest, type ApiDeps, type ApiRequest, type ApiResult } from '../../src/core/apiCore';
import type { RoomServerHandle } from '../roomServer';

export interface RoomRoutesDeps {
  app: express.Express;
  DATA_DIR: string;
  roomServer: RoomServerHandle | null;
  requireClientAuth: express.RequestHandler;
  verifyAdminAuth: (req: express.Request) => boolean;
  asyncHandler: (fn: (req: express.Request, res: express.Response, next: express.NextFunction) => Promise<void>) => express.RequestHandler;
  safeDecodeRoomParam: (raw: string) => string | null;
  toApiRequest: (req: express.Request) => ApiRequest;
  resolveRoomApiDeps: (roomPath: string) => ApiDeps;
  runSerializedForRoom: <T>(roomPath: string, fn: () => Promise<T>) => Promise<T>;
  writeApiResult: (res: express.Response, result: ApiResult) => void;
  roomBlueprintRegistry: RoomBlueprintStoreRegistry;
  blueprintSaveKey: string;
  verifyTimingSafeKey: (expected: string, provided: string) => boolean;
}

export function registerRoomRoutes(deps: RoomRoutesDeps): void {
  const {
    app, DATA_DIR, roomServer, requireClientAuth, verifyAdminAuth,
    asyncHandler, safeDecodeRoomParam, toApiRequest, resolveRoomApiDeps,
    runSerializedForRoom, writeApiResult, roomBlueprintRegistry,
    blueprintSaveKey, verifyTimingSafeKey,
  } = deps;
  app.get('/api/room/stats', requireClientAuth, (_req, res) => {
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
    res.json({
      ok: true,
      active: roomServer ? roomServer.stats() : { rooms: 0, clients: 0 },
      persisted,
    });
  }));

  app.get(/^\/api\/rooms\/(.+)\/blueprint$/, requireClientAuth, asyncHandler(async (req, res) => {
    const roomPath = safeDecodeRoomParam(String((req.params as Record<string, string>)[0] || ''));
    if (!roomPath) {
      res.status(400).json({ ok: false, error: '非法房间路径编码' });
      return;
    }
    const apiReq = toApiRequest(req);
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
            actor: getRealClientIp(req),
            summary: '管理员发布蓝图',
            blueprint: bp,
          });
          roomServer?.syncPublishedBlueprint(roomPath, bp);
        }
      }
      writeApiResult(res, result);
    });
  }));

  const verifySaveKey = (providedKey: string): boolean => {
    if (!blueprintSaveKey || !providedKey) return false;
    const a = Buffer.from(providedKey, 'utf8');
    const b = Buffer.from(blueprintSaveKey, 'utf8');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  };

  app.get(/^\/api\/rooms\/(.+)\/history$/, requireClientAuth, asyncHandler(async (req, res) => {
    const roomPath = safeDecodeRoomParam(String((req.params as Record<string, string>)[0] || ''));
    if (!roomPath) {
      res.status(400).json({ ok: false, error: '非法房间路径编码' });
      return;
    }
    const nodeId = typeof req.query.nodeId === 'string' && req.query.nodeId.trim() ? req.query.nodeId.trim() : undefined;
    const entries = await roomBlueprintRegistry.getStore(roomPath).listHistory(nodeId ? { nodeId } : undefined);
    res.json({ ok: true, room: roomPath, entries });
  }));

  app.get('/api/history', requireClientAuth, asyncHandler(async (req, res) => {
    const roomPath = normalizeRoomPath(String(req.query.room || req.header('x-room-path') || ''));
    const nodeId = typeof req.query.nodeId === 'string' && req.query.nodeId.trim() ? req.query.nodeId.trim() : undefined;
    const entries = await roomBlueprintRegistry.getStore(roomPath).listHistory(nodeId ? { nodeId } : undefined);
    res.json({ ok: true, room: roomPath, entries });
  }));

}
