/**
 * @file server/routes/cardWorkflowRoutes.ts
 * @description 薄路由层：暴露 Card 自身状态机的 HTTP 控制面。
 *
 * 严格遵守：
 * - Core/Gate 边界：所有鉴权中间件与身份解析均由 `server/server.ts` 从 `server/gate` 注入；
 * - 多级房间路径：采用与 `roomRoutes.ts` 一致的正则 `^/api/rooms/(.+)/cards/...`，原生支持 `team/custom-ui`；
 * - Zone ACL：写/运行类接口传入解析后的 `ZoneUserIdentity`，被分区锁拒绝时返回 403。
 */

import type { Express, Request, RequestHandler } from 'express';
import type { CardHeadlessRunner } from '../workflow/cardHeadlessRunner';
import { readCardWorkflowState } from '../../src/core/workflow/cardStateMachine';
import type { ZoneUserIdentity } from '../../src/core/graph/zonePermissions';

export interface CardWorkflowRouteDeps {
  runner: CardHeadlessRunner;
  requireClientAuth: RequestHandler;
  requireSessionOrAgentKey: RequestHandler;
  requireRoomReadAuth?: (resolveRoom: (req: Request) => string | null) => RequestHandler;
  requireRoomWriteAuth?: (resolveRoom: (req: Request) => string | null) => RequestHandler;
  safeDecodeRoomParam: (raw: string) => string | null;
  resolveRequestIdentity: (req: Request) => ZoneUserIdentity;
}

function safeDecodeNodeId(raw: string | undefined): string | null {
  try {
    const decoded = decodeURIComponent(String(raw ?? '')).trim();
    return decoded ? decoded : null;
  } catch {
    return null;
  }
}

export function registerCardWorkflowRoutes(app: Express, deps: CardWorkflowRouteDeps): void {
  const {
    runner,
    requireClientAuth,
    requireSessionOrAgentKey,
    requireRoomReadAuth,
    requireRoomWriteAuth,
    safeDecodeRoomParam,
    resolveRequestIdentity,
  } = deps;
  const resolveRoomFromParams = (req: Request): string | null =>
    safeDecodeRoomParam(String((req.params as Record<string, string>)[0] ?? ''));
  const readRoomGuard = requireRoomReadAuth
    ? requireRoomReadAuth(resolveRoomFromParams)
    : requireClientAuth;
  const writeRoomGuard = requireRoomWriteAuth
    ? requireRoomWriteAuth(resolveRoomFromParams)
    : requireSessionOrAgentKey;

  app.get(/^\/api\/rooms\/(.+)\/cards\/workflow$/, readRoomGuard, async (req, res, next) => {
    try {
      const roomName = safeDecodeRoomParam(String(req.params[0] ?? ''));
      if (!roomName) {
        res.status(400).json({ ok: false, error: '非法的房间路径编码' });
        return;
      }
      const identity = resolveRequestIdentity(req);
      const cards = await runner.listRoomCardStates(roomName, identity);
      res.json({ ok: true, mode: 'node-headless-peer', room: roomName, cards });
    } catch (err) {
      next(err);
    }
  });

  app.post(/^\/api\/rooms\/(.+)\/cards\/([^/]+)\/trigger$/, writeRoomGuard, async (req, res, next) => {
    try {
      const roomName = safeDecodeRoomParam(String(req.params[0] ?? ''));
      if (!roomName) {
        res.status(400).json({ ok: false, error: '非法的房间路径编码' });
        return;
      }
      const nodeId = safeDecodeNodeId(req.params[1]);
      if (!nodeId) {
        res.status(400).json({ ok: false, error: 'nodeId 不能为空或包含非法编码' });
        return;
      }
      const identity = resolveRequestIdentity(req);
      const result = await runner.triggerCardInRoom(roomName, nodeId, identity);
      if (result.forbidden) {
        res.status(403).json({ ok: false, error: result.error || '分区权限拒绝执行该卡片' });
        return;
      }
      if (result.conflict) {
        res.status(409).json({ ok: false, error: result.error || '卡片正在执行中' });
        return;
      }
      if (!result.card) {
        res.status(404).json({ ok: false, error: `房间 ${roomName} 中未找到卡片 ${nodeId}` });
        return;
      }
      res.status(202).json({
        ok: true,
        mode: 'node-headless-peer',
        room: roomName,
        nodeId,
        workflow: readCardWorkflowState(result.card),
      });
    } catch (err) {
      next(err);
    }
  });

  app.post(/^\/api\/rooms\/(.+)\/cards\/([^/]+)\/approve$/, writeRoomGuard, async (req, res, next) => {
    try {
      const roomName = safeDecodeRoomParam(String(req.params[0] ?? ''));
      if (!roomName) {
        res.status(400).json({ ok: false, error: '非法的房间路径编码' });
        return;
      }
      const nodeId = safeDecodeNodeId(req.params[1]);
      if (!nodeId) {
        res.status(400).json({ ok: false, error: 'nodeId 不能为空或包含非法编码' });
        return;
      }
      const identity = resolveRequestIdentity(req);
      const result = await runner.approveCardInRoom(roomName, nodeId, identity);
      if (result.forbidden) {
        res.status(403).json({ ok: false, error: result.error || '分区权限拒绝批准该卡片' });
        return;
      }
      if (!result.card) {
        res.status(404).json({ ok: false, error: `房间 ${roomName} 中未找到卡片 ${nodeId}` });
        return;
      }
      res.json({
        ok: true,
        mode: 'node-headless-peer',
        changed: result.changed,
        room: roomName,
        nodeId,
        workflow: readCardWorkflowState(result.card),
      });
    } catch (err) {
      next(err);
    }
  });

  app.post(/^\/api\/rooms\/(.+)\/cards\/([^/]+)\/cancel$/, writeRoomGuard, async (req, res, next) => {
    try {
      const roomName = safeDecodeRoomParam(String(req.params[0] ?? ''));
      if (!roomName) {
        res.status(400).json({ ok: false, error: '非法的房间路径编码' });
        return;
      }
      const nodeId = safeDecodeNodeId(req.params[1]);
      if (!nodeId) {
        res.status(400).json({ ok: false, error: 'nodeId 不能为空或包含非法编码' });
        return;
      }
      const identity = resolveRequestIdentity(req);
      const result = await runner.cancelCardInRoom(roomName, nodeId, identity);
      if (result.forbidden) {
        res.status(403).json({ ok: false, error: result.error || '分区权限拒绝取消该卡片' });
        return;
      }
      if (!result.card) {
        res.status(404).json({ ok: false, error: `房间 ${roomName} 中未找到卡片 ${nodeId}` });
        return;
      }
      res.json({
        ok: true,
        mode: 'node-headless-peer',
        changed: result.changed,
        room: roomName,
        nodeId,
        workflow: readCardWorkflowState(result.card),
      });
    } catch (err) {
      next(err);
    }
  });
}
