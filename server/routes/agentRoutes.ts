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

export interface AgentRoutesDeps {
  app: express.Express;
  noAuth: boolean;
  /**
   * 取实时房间服务句柄。路由注册发生在 attachRoomServer 之前，
   * 直接捕获 roomServer 值会永久拿到 null（协同推送全哑）。
   */
  getRoomServer: () => RoomServerHandle | null;
  roomBlueprintRegistry: RoomBlueprintStoreRegistry;
  agentApiKey: string;
  blueprintSaveKey: string;
  checkProxyRateLimit: (ip: string) => { ok: boolean; retryAfterSec?: number };
  getRealClientIp: (req: express.Request) => string;
  asyncHandler: (fn: (req: express.Request, res: express.Response, next: express.NextFunction) => Promise<void>) => express.RequestHandler;
  safeDecodeRoomParam: (raw: string) => string | null;
  runSerializedForRoom: <T>(roomPath: string, fn: () => Promise<T>) => Promise<T>;
  verifyTimingSafeKey: (expected: string, provided: string) => boolean;
  verifySaveKey: (providedKey: string) => boolean;
  verifyProxyClientToken: (token: string) => boolean;
  extractRequestProxyToken: (req: express.Request) => string;
  /** Agent 键缺失时的会话兜底鉴权（requireSessionOrAgentKey） */
  requireClientAuth: express.RequestHandler;
}

export function registerAgentRoutes(deps: AgentRoutesDeps): void {
  const {
    app, noAuth, getRoomServer, roomBlueprintRegistry, agentApiKey, blueprintSaveKey,
    checkProxyRateLimit, getRealClientIp, asyncHandler, safeDecodeRoomParam,
    runSerializedForRoom, verifyTimingSafeKey, verifySaveKey,
    verifyProxyClientToken, extractRequestProxyToken, requireClientAuth,
  } = deps;
  const verifyAgentRequestAuth = (req: express.Request, res: express.Response): boolean => {
    const clientIp = getRealClientIp(req);
    const rl = checkProxyRateLimit(clientIp);
    if (!rl.ok) {
      res.setHeader('Retry-After', String(rl.retryAfterSec ?? 10));
      res.status(429).json({ ok: false, error: `Agent 请求过于频繁，请 ${rl.retryAfterSec} 秒后重试` });
      return false;
    }
    if (noAuth) return true;
    if (!agentApiKey) {
      res.status(403).json({ ok: false, error: '服务端未配置 ATLAS_AGENT_API_KEY，禁止 Agent 访问' });
      return false;
    }
    const provided = String(req.header('x-agent-api-key') || '').trim();
    if (!verifyTimingSafeKey(agentApiKey, provided)) {
      res.status(401).json({ ok: false, error: 'Agent 鉴权失败：缺少或错误的 X-Agent-Api-Key' });
      return false;
    }
    return true;
  };

  // 面向外部 AI Agent 的工具 Schema 自描述接口（OpenAI / Gemini / MCP 可直接注册）
  app.get('/api/agent/schema', (_req, res) => {
    res.json({
      ok: true,
      inspectEndpoint: '/api/rooms/<roomPath>/agent/state',
      opsEndpoint: '/api/rooms/<roomPath>/ops',
      defaultOpsEndpoint: '/api/ops',
      authHeader: 'X-Agent-Api-Key',
      templates: listAgentTemplates(),
      tools: getAgentToolSchema(),
    });
  });

  // 面向外部 AI Agent 的只读状态摘要接口（仅需 X-Agent-Api-Key，先 flush WS 实时内存态再读取）
  const handleAgentStateRequest = async (roomPath: string, req: express.Request, res: express.Response) => {
    if (!verifyAgentRequestAuth(req, res)) return;
    const normalizedRoom = normalizeRoomPath(roomPath);
    const store = roomBlueprintRegistry.getStore(normalizedRoom);
    const liveSnap = await getRoomServer()?.flushRoomSnapshot(normalizedRoom);
    const currentBlueprint = liveSnap ?? (await store.readBlueprint());
    const revision = await store.readRevision();
    const includeFull = String(req.query.full || '') === '1' || String(req.query.full || '') === 'true';
    res.json({
      ok: true,
      room: normalizedRoom,
      revision,
      summary: summarizeBlueprintForAgent(currentBlueprint),
      templates: listAgentTemplates(),
      ...(includeFull ? { blueprint: currentBlueprint } : {}),
    });
  };

  app.get('/api/agent/state', asyncHandler(async (req, res) => {
    const requestedRoom = String(req.query.room || req.header('x-room-path') || DEFAULT_ROOM_PATH).trim();
    await handleAgentStateRequest(requestedRoom, req, res);
  }));

  app.get(/^\/api\/rooms\/(.+)\/agent\/state$/, asyncHandler(async (req, res) => {
    const raw = (req.params as Record<string, string>)[0] || DEFAULT_ROOM_PATH;
    const roomPath = safeDecodeRoomParam(raw);
    if (!roomPath) {
      res.status(400).json({ ok: false, error: '非法房间路径编码' });
      return;
    }
    await handleAgentStateRequest(roomPath, req, res);
  }));

  const handleAgentOpsRequest = async (roomPath: string, req: express.Request, res: express.Response) => {
    if (!verifyAgentRequestAuth(req, res)) return;
    const clientIp = getRealClientIp(req);
    const body = (req.body || {}) as {
      ops?: unknown;
      actor?: unknown;
      summary?: unknown;
      expectedRevision?: unknown;
      dryRun?: unknown;
    };
    const normalizedRoom = normalizeRoomPath(roomPath);
    const isDryRun = body.dryRun === true;

    await runSerializedForRoom(normalizedRoom, async () => {
      const store = roomBlueprintRegistry.getStore(normalizedRoom);
      // 先将 WS 房间内存中尚未落盘的协同编辑刷入并取最新快照，绝不覆盖人类实时编辑
      const liveSnap = await getRoomServer()?.flushRoomSnapshot(normalizedRoom);
      const currentBlueprint = liveSnap ?? (await store.readBlueprint());
      const currentRev = await store.readRevision();

      if (body.expectedRevision !== undefined && body.expectedRevision !== null) {
        const expected = Number(body.expectedRevision);
        if (!Number.isFinite(expected) || Math.trunc(expected) !== currentRev) {
          res.status(409).json({
            ok: false,
            error: `版本冲突：期望 revision=${String(body.expectedRevision)}，当前最新 revision=${currentRev}`,
            currentRevision: currentRev,
          });
          return;
        }
      }

      const actor = typeof body.actor === 'string' && body.actor.trim() ? body.actor.trim() : `agent:${clientIp}`;
      const applied = applyAgentOperations(currentBlueprint, body.ops, { actor });
      if (!applied.ok) {
        res.status(400).json({ ok: false, error: applied.error, failedIndex: applied.failedIndex });
        return;
      }

      if (isDryRun) {
        res.json({
          ok: true,
          dryRun: true,
          room: normalizedRoom,
          currentRevision: currentRev,
          results: applied.results,
          summary: applied.summary,
          preview: summarizeBlueprintForAgent(applied.blueprint),
        });
        return;
      }

      const nextRev = currentRev + 1;
      await store.writeBlueprint(applied.blueprint);
      await store.writeRevision(nextRev);
      const historyEntry = await store.recordHistory('agent', {
        actor,
        summary: typeof body.summary === 'string' && body.summary.trim() ? body.summary.trim().slice(0, 140) : applied.summary,
        blueprint: applied.blueprint,
      });
      getRoomServer()?.syncPublishedBlueprint(normalizedRoom, applied.blueprint);

      res.json({
        ok: true,
        dryRun: false,
        room: normalizedRoom,
        revision: nextRev,
        results: applied.results,
        summary: applied.summary,
        historyVersion: historyEntry?.version ?? null,
      });
    });
  };

  app.post('/api/ops', asyncHandler(async (req, res) => {
    const requestedRoom = String(req.query.room || req.header('x-room-path') || DEFAULT_ROOM_PATH).trim();
    await handleAgentOpsRequest(requestedRoom, req, res);
  }));

  app.post(/^\/api\/rooms\/(.+)\/ops$/, asyncHandler(async (req, res) => {
    const raw = (req.params as Record<string, string>)[0] || DEFAULT_ROOM_PATH;
    const roomPath = safeDecodeRoomParam(raw);
    if (!roomPath) {
      res.status(400).json({ ok: false, error: '非法房间路径编码' });
      return;
    }
    await handleAgentOpsRequest(roomPath, req, res);
  }));

  const handleRollbackRequest = async (roomPath: string, req: express.Request, res: express.Response) => {
    const rl = checkProxyRateLimit(getRealClientIp(req));
    if (!rl.ok) {
      res.setHeader('Retry-After', String(rl.retryAfterSec ?? 10));
      res.status(429).json({ ok: false, error: `回档请求过于频繁，请 ${rl.retryAfterSec} 秒后重试` });
      return;
    }
    if (!noAuth) {
      const saveKey = String(req.header('x-blueprint-save-key') || '').trim();
      const agentKeyHeader = String(req.header('x-agent-api-key') || '').trim();
      if (!blueprintSaveKey && !agentApiKey) {
        res.status(403).json({ ok: false, error: '服务端未配置 ATLAS_SAVE_KEY 或 ATLAS_AGENT_API_KEY，禁止回档' });
        return;
      }
      const okSave = Boolean(blueprintSaveKey && verifySaveKey(saveKey));
      const okAgent = Boolean(agentApiKey && verifyTimingSafeKey(agentApiKey, agentKeyHeader));
      if (!okSave && !okAgent) {
        res.status(401).json({ ok: false, error: '管理员或 Agent 密钥错误，拒绝回档' });
        return;
      }
    }
    const version = Number((req.body as { version?: unknown } | undefined)?.version);
    if (!Number.isFinite(version) || version < 1) {
      res.status(400).json({ ok: false, error: '缺少合法的目标版本号 version' });
      return;
    }
    await runSerializedForRoom(roomPath, async () => {
      const out = await roomBlueprintRegistry.getStore(roomPath).rollbackToVersion(Math.trunc(version), getRealClientIp(req));
      if (!out.ok) {
        res.status(404).json({ ok: false, error: out.error || '版本不存在' });
        return;
      }
      getRoomServer()?.syncPublishedBlueprint(roomPath, out.blueprint);
      res.json({ ok: true, room: roomPath, revision: out.revision, blueprint: out.blueprint, entry: out.entry });
    });
  };

  const requireSessionOrAgentKey: express.RequestHandler = (req, res, next) => {
    if (noAuth) {
      next();
      return;
    }
    const providedAgentKey = String(req.header('x-agent-api-key') || '').trim();
    if (providedAgentKey && agentApiKey && verifyTimingSafeKey(agentApiKey, providedAgentKey)) {
      next();
      return;
    }
    requireClientAuth(req, res, next);
  };

  app.post('/api/rollback', requireSessionOrAgentKey, asyncHandler(async (req, res) => {
    const roomPath = normalizeRoomPath(String(req.query.room || req.header('x-room-path') || ''));
    await handleRollbackRequest(roomPath, req, res);
  }));

  app.post(/^\/api\/rooms\/(.+)\/rollback$/, requireSessionOrAgentKey, asyncHandler(async (req, res) => {
    const roomPath = safeDecodeRoomParam(String((req.params as Record<string, string>)[0] || ''));
    if (!roomPath) {
      res.status(400).json({ ok: false, error: '非法房间路径编码' });
      return;
    }
    await handleRollbackRequest(roomPath, req, res);
  }));

}
