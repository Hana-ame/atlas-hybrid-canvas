import { Router } from 'express';
import type { RoomSnapshot } from '../src/core/types';
import { roomIdToFileKey, type RoomDiskStore } from './sqliteStore';

export interface RoomRoutesOptions {
  store: RoomDiskStore;
  onRoomSaved?: (snapshot: RoomSnapshot) => void;
}

/**
 * Room API：
 * - GET/PUT/DELETE /api/rooms/:roomId
 * - POST /api/rooms/:roomId/clone
 * - GET /api/rooms/:roomId/export（下载房间 JSON 或独立 .sqlite 文件）
 * - GET /api/rooms/:roomId/history
 * - POST /api/rooms/:roomId/rollback（整房间或单卡片回滚）
 */
export function createRoomRoutes({ store, onRoomSaved }: RoomRoutesOptions): Router {
  const router = Router();

  router.get('/api/rooms', async (_req, res, next) => {
    try {
      const rooms = await store.listRooms();
      res.json({ rooms, driver: store.driver });
    } catch (err) {
      next(err);
    }
  });

  router.get('/api/rooms/:roomId', async (req, res, next) => {
    try {
      const room = await store.loadRoom(req.params.roomId);
      if (!room) {
        res.status(404).json({ error: 'room_not_found' });
        return;
      }
      res.json(room);
    } catch (err) {
      next(err);
    }
  });

  router.put('/api/rooms/:roomId', async (req, res, next) => {
    try {
      const body = req.body as Partial<RoomSnapshot>;
      if (!body || typeof body !== 'object' || !body.cards || typeof body.cards !== 'object') {
        res.status(400).json({ error: 'invalid_room_payload' });
        return;
      }
      const snapshot: RoomSnapshot = {
        roomId: req.params.roomId,
        title: typeof body.title === 'string' && body.title.trim() ? body.title.trim() : req.params.roomId,
        cards: body.cards,
        edges: Array.isArray(body.edges) ? body.edges : [],
        updatedAt: new Date().toISOString(),
      };
      await store.saveRoom(snapshot);
      onRoomSaved?.(snapshot);
      res.json({ ok: true, roomId: snapshot.roomId, updatedAt: snapshot.updatedAt });
    } catch (err) {
      next(err);
    }
  });

  router.post('/api/rooms/:roomId/clone', async (req, res, next) => {
    try {
      const body = (req.body || {}) as { targetRoomId?: string; title?: string };
      const targetRoomId =
        typeof body.targetRoomId === 'string' && body.targetRoomId.trim()
          ? body.targetRoomId.trim()
          : `${req.params.roomId}-copy-${Date.now().toString(36)}`;
      const cloned = await store.cloneRoom(req.params.roomId, targetRoomId, body.title);
      if (!cloned) {
        res.status(404).json({ error: 'room_not_found' });
        return;
      }
      res.json({ ok: true, room: cloned });
    } catch (err) {
      next(err);
    }
  });

  router.get('/api/rooms/:roomId/export', async (req, res, next) => {
    try {
      const format = String(req.query.format || 'json');
      const key = roomIdToFileKey(req.params.roomId);
      if (format === 'sqlite') {
        const dbFile = await store.getRoomStorageFile(req.params.roomId);
        if (!dbFile) {
          res.status(404).json({ error: 'room_not_found' });
          return;
        }
        res.download(dbFile, `${key}${dbFile.endsWith('.sqlite') ? '.sqlite' : '.json'}`);
        return;
      }

      const room = await store.loadRoom(req.params.roomId);
      if (!room) {
        res.status(404).json({ error: 'room_not_found' });
        return;
      }
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${key}.atlas.json"`);
      res.send(JSON.stringify(room, null, 2));
    } catch (err) {
      next(err);
    }
  });

  router.get('/api/rooms/:roomId/history', async (req, res, next) => {
    try {
      const limit = Number(req.query.limit || 30);
      const history = await store.getHistory(req.params.roomId, Number.isFinite(limit) ? limit : 30);
      res.json({ roomId: req.params.roomId, history });
    } catch (err) {
      next(err);
    }
  });

  router.post('/api/rooms/:roomId/rollback', async (req, res, next) => {
    try {
      const body = (req.body || {}) as { rev?: number; cardId?: string };
      const rev = Number(body.rev);
      if (!Number.isInteger(rev) || rev <= 0) {
        res.status(400).json({ error: 'invalid_rev' });
        return;
      }
      const nextSnap = await store.rollbackRoom(req.params.roomId, rev, body.cardId);
      if (!nextSnap) {
        res.status(404).json({ error: 'history_or_card_not_found' });
        return;
      }
      onRoomSaved?.(nextSnap);
      res.json({ ok: true, room: nextSnap });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/api/rooms/:roomId', async (req, res, next) => {
    try {
      await store.deleteRoom(req.params.roomId);
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
