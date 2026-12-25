import express from 'express';
import type { RoomBlueprintStoreRegistry } from '../storage/storageTypes';
type listPersistedRoomsFn = (dataDir: string) => Promise<string[]>;
import { DEFAULT_ROOM_PATH, normalizeRoomPath } from '../../src/core/sync/roomPath';
import type {
  applyAgentOperations as applyAgentOperationsFn,
  getAgentToolSchema as getAgentToolSchemaFn,
  listAgentTemplates as listAgentTemplatesFn,
  summarizeBlueprintForAgent as summarizeBlueprintForAgentFn,
} from '../../src/core/runtime/agentOps';
import type { RoomServerHandle } from '../roomServer';
import { computeBlueprintGhostDiff } from '../../src/core/runtime/ghostDiff';
import { findZoneAclViolationForTransition } from '../../src/core/graph/zonePermissions';

export interface AgentRoutesDeps {
  app: express.Express;
  DATA_DIR?: string;
  listPersistedRooms?: listPersistedRoomsFn;
  getRoomServer: () => RoomServerHandle | null;
  roomBlueprintRegistry: RoomBlueprintStoreRegistry;
  getRealClientIp: (req: express.Request) => string;
  asyncHandler: (fn: (req: express.Request, res: express.Response, next: express.NextFunction) => Promise<void>) => express.RequestHandler;
  safeDecodeRoomParam: (raw: string) => string | null;
  runSerializedForRoom: <T>(roomPath: string, fn: () => Promise<T>) => Promise<T>;
  requireAgentAuth: express.RequestHandler;
  requireRollbackAuth: express.RequestHandler;
  requireSessionOrAgentKey: express.RequestHandler;
  /** 统一入口（/api/commands）的房间级写权限/房间白名单校验；不传时保持旧调用方兼容。 */
  authorizeAgentOpsWrite?: (
    req: express.Request,
    roomPath: string
  ) => {
    ok: boolean;
    status?: number;
    error?: string;
    /** 管理员 / Agent 密钥 / noAuth 绕过分区 ACL；普通成员按 actor+role 校验。 */
    bypassZoneAcl?: boolean;
    actor?: string;
    role?: 'admin' | 'member' | 'guest';
  };
  agentOps: {
    applyAgentOperations: typeof applyAgentOperationsFn;
    getAgentToolSchema: typeof getAgentToolSchemaFn;
    listAgentTemplates: typeof listAgentTemplatesFn;
    summarizeBlueprintForAgent: typeof summarizeBlueprintForAgentFn;
  };
}

export function registerAgentRoutes(deps: AgentRoutesDeps): void {
  const {
    app, DATA_DIR, listPersistedRooms, getRoomServer, roomBlueprintRegistry, getRealClientIp,
    asyncHandler, safeDecodeRoomParam, runSerializedForRoom,
    requireAgentAuth, requireRollbackAuth, requireSessionOrAgentKey,
    authorizeAgentOpsWrite,
    agentOps,
  } = deps;
  const { applyAgentOperations, getAgentToolSchema, listAgentTemplates, summarizeBlueprintForAgent } = agentOps;

  app.get('/api/agent/schema', (_req, res) => {
    res.json({
      ok: true,
      roomsEndpoint: '/api/agent/rooms',
      inspectEndpoint: '/api/rooms/<roomPath>/agent/state',
      historyEndpoint: '/api/agent/history?room=<roomPath>',
      opsEndpoint: '/api/rooms/<roomPath>/ops',
      defaultOpsEndpoint: '/api/ops',
      authHeader: 'X-Agent-Api-Key',
      templates: listAgentTemplates(),
      tools: getAgentToolSchema(),
    });
  });

  app.get('/api/agent/rooms', requireAgentAuth, asyncHandler(async (_req, res) => {
    const persisted = listPersistedRooms && DATA_DIR ? await listPersistedRooms(DATA_DIR) : [];
    const roomServer = getRoomServer();
    res.json({
      ok: true,
      active: roomServer ? roomServer.stats() : { rooms: 0, clients: 0 },
      persisted,
    });
  }));

  const handleAgentHistoryRequest = async (roomPath: string, req: express.Request, res: express.Response) => {
    const normalizedRoom = normalizeRoomPath(roomPath);
    const nodeId = typeof req.query.nodeId === 'string' && req.query.nodeId.trim() ? req.query.nodeId.trim() : undefined;
    const entries = await roomBlueprintRegistry.getStore(normalizedRoom).listHistory(nodeId ? { nodeId } : undefined);
    res.json({ ok: true, room: normalizedRoom, entries });
  };

  app.get('/api/agent/history', requireAgentAuth, asyncHandler(async (req, res) => {
    const requestedRoom = String(req.query.room || req.header('x-room-path') || DEFAULT_ROOM_PATH).trim();
    await handleAgentHistoryRequest(requestedRoom, req, res);
  }));

  app.get(/^\/api\/rooms\/(.+)\/agent\/history$/, requireAgentAuth, asyncHandler(async (req, res) => {
    const raw = (req.params as Record<string, string>)[0] || DEFAULT_ROOM_PATH;
    const roomPath = safeDecodeRoomParam(raw);
    if (!roomPath) {
      res.status(400).json({ ok: false, error: '非法房间路径编码' });
      return;
    }
    await handleAgentHistoryRequest(roomPath, req, res);
  }));

  const handleAgentStateRequest = async (roomPath: string, req: express.Request, res: express.Response) => {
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

  app.get('/api/agent/state', requireAgentAuth, asyncHandler(async (req, res) => {
    const requestedRoom = String(req.query.room || req.header('x-room-path') || DEFAULT_ROOM_PATH).trim();
    await handleAgentStateRequest(requestedRoom, req, res);
  }));

  app.get(/^\/api\/rooms\/(.+)\/agent\/state$/, requireAgentAuth, asyncHandler(async (req, res) => {
    const raw = (req.params as Record<string, string>)[0] || DEFAULT_ROOM_PATH;
    const roomPath = safeDecodeRoomParam(raw);
    if (!roomPath) {
      res.status(400).json({ ok: false, error: '非法房间路径编码' });
      return;
    }
    await handleAgentStateRequest(roomPath, req, res);
  }));

  const handleAgentOpsRequest = async (roomPath: string, req: express.Request, res: express.Response) => {
    const clientIp = getRealClientIp(req);
    const body = (req.body || {}) as {
      ops?: unknown;
      commands?: unknown;
      actor?: unknown;
      summary?: unknown;
      expectedRevision?: unknown;
      dryRun?: unknown;
    };
    const rawOps = body.ops !== undefined ? body.ops : body.commands;
    const normalizedRoom = normalizeRoomPath(roomPath);
    let opsAuthMeta: { bypassZoneAcl?: boolean; actor?: string; role?: 'admin' | 'member' | 'guest' } = {};
    if (authorizeAgentOpsWrite) {
      const auth = authorizeAgentOpsWrite(req, normalizedRoom);
      if (!auth.ok) {
        res.status(auth.status || 403).json({ ok: false, error: auth.error || `无权向房间 ${normalizedRoom} 下发命令` });
        return;
      }
      opsAuthMeta = { bypassZoneAcl: auth.bypassZoneAcl, actor: auth.actor, role: auth.role };
    }
    const isDryRun = body.dryRun === true;

    await runSerializedForRoom(normalizedRoom, async () => {
      const store = roomBlueprintRegistry.getStore(normalizedRoom);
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
      const applied = applyAgentOperations(currentBlueprint, rawOps, { actor });
      if (!applied.ok) {
        res.status(400).json({ ok: false, error: applied.error, failedIndex: applied.failedIndex });
        return;
      }
      if (!opsAuthMeta.bypassZoneAcl && opsAuthMeta.role) {
        const violation = findZoneAclViolationForTransition(
          currentBlueprint as any,
          applied.blueprint as any,
          { actor: opsAuthMeta.actor || actor, role: opsAuthMeta.role }
        );
        if (violation) {
          res.status(403).json({ ok: false, error: `分区 ACL 拒绝：${violation}` });
          return;
        }
      }

      if (isDryRun) {
        const ghostDiff = computeBlueprintGhostDiff(
          currentBlueprint as Parameters<typeof computeBlueprintGhostDiff>[0],
          applied.blueprint,
          currentRev,
          applied.summary,
          Array.isArray(rawOps) ? rawOps : undefined
        );
        getRoomServer()?.broadcastGhostDiff(normalizedRoom, ghostDiff);
        res.json({
          ok: true,
          dryRun: true,
          room: normalizedRoom,
          currentRevision: currentRev,
          results: applied.results,
          summary: applied.summary,
          preview: summarizeBlueprintForAgent(applied.blueprint),
          ghostDiff,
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

  app.post('/api/ops', requireAgentAuth, asyncHandler(async (req, res) => {
    const requestedRoom = String(req.query.room || req.header('x-room-path') || DEFAULT_ROOM_PATH).trim();
    await handleAgentOpsRequest(requestedRoom, req, res);
  }));

  app.post(/^\/api\/rooms\/(.+)\/ops$/, requireAgentAuth, asyncHandler(async (req, res) => {
    const raw = (req.params as Record<string, string>)[0] || DEFAULT_ROOM_PATH;
    const roomPath = safeDecodeRoomParam(raw);
    if (!roomPath) {
      res.status(400).json({ ok: false, error: '非法房间路径编码' });
      return;
    }
    await handleAgentOpsRequest(roomPath, req, res);
  }));

  // v158 统一服务端定序命令入口（同时支持浏览器会话与 Agent 密钥，dryRun 返回 Ghost Diff）
  app.post('/api/commands', requireSessionOrAgentKey, asyncHandler(async (req, res) => {
    const requestedRoom = String(req.query.room || req.header('x-room-path') || DEFAULT_ROOM_PATH).trim();
    await handleAgentOpsRequest(requestedRoom, req, res);
  }));

  app.post(/^\/api\/rooms\/(.+)\/commands$/, requireSessionOrAgentKey, asyncHandler(async (req, res) => {
    const raw = (req.params as Record<string, string>)[0] || DEFAULT_ROOM_PATH;
    const roomPath = safeDecodeRoomParam(raw);
    if (!roomPath) {
      res.status(400).json({ ok: false, error: '非法房间路径编码' });
      return;
    }
    await handleAgentOpsRequest(roomPath, req, res);
  }));

  const handleRollbackRequest = async (roomPath: string, req: express.Request, res: express.Response) => {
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

  app.post('/api/rollback', requireSessionOrAgentKey, requireRollbackAuth, asyncHandler(async (req, res) => {
    const roomPath = normalizeRoomPath(String(req.query.room || req.header('x-room-path') || ''));
    await handleRollbackRequest(roomPath, req, res);
  }));

  app.post(/^\/api\/rooms\/(.+)\/rollback$/, requireSessionOrAgentKey, requireRollbackAuth, asyncHandler(async (req, res) => {
    const roomPath = safeDecodeRoomParam(String((req.params as Record<string, string>)[0] || ''));
    if (!roomPath) {
      res.status(400).json({ ok: false, error: '非法房间路径编码' });
      return;
    }
    await handleRollbackRequest(roomPath, req, res);
  }));
}
