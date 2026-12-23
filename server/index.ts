import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { WebSocket, WebSocketServer } from 'ws';
import type { RoomSnapshot } from '../src/core/types';
import { createAssistantProxyRoutes, type AssistantProxyUpstreams } from './assistantProxy';
import { createRoomRoutes } from './roomRoutes';
import { openRoomDiskStore, type RoomDiskStore } from './sqliteStore';

export interface AtlasServerHandle {
  server: http.Server;
  store: RoomDiskStore;
  port: number;
  close(): Promise<void>;
}

export async function startAtlasServer(options?: {
  port?: number;
  dataDir?: string;
  staticDir?: string;
  upstreams?: AssistantProxyUpstreams;
  proxyFetchImpl?: typeof fetch;
}): Promise<AtlasServerHandle> {
  const dataDir = options?.dataDir ?? path.resolve(process.cwd(), 'data');
  const store = await openRoomDiskStore(dataDir);

  const app = express();
  app.use(express.json({ limit: '5mb' }));

  const roomClients = new Map<string, Set<WebSocket>>();
  const broadcastRoom = (snapshot: RoomSnapshot) => {
    const clients = roomClients.get(snapshot.roomId);
    if (!clients || clients.size === 0) return;
    const payload = JSON.stringify({ type: 'room_updated', snapshot });
    for (const ws of clients) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(payload);
      }
    }
  };

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, driver: store.driver });
  });

  // 所有外部无状态服务反代统一归口到 assistant
  app.use(
    createAssistantProxyRoutes({
      upstreams: options?.upstreams,
      fetchImpl: options?.proxyFetchImpl,
    })
  );

  // Room API 只存 state + vars + edges
  app.use(createRoomRoutes({ store, onRoomSaved: broadcastRoom }));

  if (options?.staticDir) {
    app.use(express.static(options.staticDir));
  }

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws' });
  wss.on('connection', (ws, req) => {
    const url = new URL(req.url || '/ws', 'http://localhost');
    const roomId = url.searchParams.get('room') || 'default';
    let set = roomClients.get(roomId);
    if (!set) {
      set = new Set();
      roomClients.set(roomId, set);
    }
    set.add(ws);
    ws.on('close', () => {
      set?.delete(ws);
      if (set && set.size === 0) roomClients.delete(roomId);
    });
  });

  const targetPort = options?.port ?? Number(process.env.PORT || 3001);
  await new Promise<void>((resolve) => server.listen(targetPort, '127.0.0.1', resolve));
  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : targetPort;

  return {
    server,
    store,
    port: actualPort,
    async close() {
      wss.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      store.close();
    },
  };
}

if (process.argv[1] && path.resolve(process.argv[1]).endsWith(path.join('server', 'index.ts'))) {
  const distDir = path.resolve(process.cwd(), 'dist');
  startAtlasServer({ staticDir: distDir }).then(({ port, store }) => {
    console.log(`[Atlas Canvas v2] Server running on http://127.0.0.1:${port} (driver=${store.driver})`);
  });
}
