import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { WebSocket } from 'ws';
import { attachRoomServer } from '../server/roomServer.ts';
import { S3StorageClient } from '../server/storage/s3StorageClient.ts';

/**
 * 审计结论的"锁"：这两条一旦被后来的重构悄悄改回去，CI 立刻红。
 *
 * 与 roomServer.test.ts / trustedProxy.test.ts 的分工：那两份验的是行为细节，
 * 这份只钉住两条最容易被无意破坏的对外契约，命名带 AUDIT-LOCK- 便于在
 * Actions 里单独筛出来。
 */

function connectClient(url: string): Promise<{ ws: WebSocket; waitFor: (t: string) => Promise<Record<string, unknown>> }> {
  return new Promise((resolve, reject) => {
    // 入房时服务端会先推一帧 peers/state 快照，所以不能"取下一帧"，必须按类型等。
    const queue: Array<Record<string, unknown>> = [];
    const waiters: Array<{ t: string; resolve: (msg: Record<string, unknown>) => void }> = [];
    const ws = new WebSocket(url);
    ws.on('message', (data) => {
      const parsed = JSON.parse(String(data)) as Record<string, unknown>;
      const idx = waiters.findIndex((w) => w.t === parsed.t);
      if (idx >= 0) {
        const [w] = waiters.splice(idx, 1);
        w.resolve(parsed);
      } else {
        queue.push(parsed);
      }
    });
    ws.once('open', () => {
      resolve({
        ws,
        waitFor: (t: string) => {
          const idx = queue.findIndex((m) => m.t === t);
          if (idx >= 0) return Promise.resolve(queue.splice(idx, 1)[0]);
          return new Promise((res) => waiters.push({ t, resolve: res }));
        },
      });
    });
    ws.once('error', reject);
  });
}

test('AUDIT-LOCK-1: delete_node 广播服务端钳制后的 rev，而非客户端伪造值', async () => {
  const server = http.createServer((_req, res) => res.end('ok'));
  const handle = attachRoomServer(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;

  let c1: WebSocket | null = null;
  let c2: WebSocket | null = null;
  try {
    const a = await connectClient(`ws://127.0.0.1:${port}/ws?room=audit-lock&cid=client-a`);
    const b = await connectClient(`ws://127.0.0.1:${port}/ws?room=audit-lock&cid=client-b`);
    c1 = a.ws;
    c2 = b.ws;

    a.ws.send(JSON.stringify({ t: 'upsert_node', node: { id: 'n1', rev: 1, cid: 'client-a', title: 'hi' } }));
    const upsertMsg = await b.waitFor('upsert_node');
    assert.equal(upsertMsg.node && (upsertMsg.node as Record<string, unknown>).id, 'n1');

    // 伪造一个几乎不可能被超越的未来 rev，试图毒化对端 CRDT 墓碑
    a.ws.send(JSON.stringify({ t: 'delete_node', id: 'n1', rev: 999999999, cid: 'client-a' }));
    const delMsg = await b.waitFor('delete_node');
    assert.equal(delMsg.id, 'n1');
    assert.equal(
      delMsg.rev,
      2,
      'delete_node 广播必须携带服务端钳制后的 rev（baseRev + 1），而不是客户端自报的 999999999'
    );
  } finally {
    c1?.close();
    c2?.close();
    await handle.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('AUDIT-LOCK-2: S3StorageClient 暴露 getObjectStream，下载不再整块进内存', () => {
  assert.equal(typeof S3StorageClient.prototype.getObjectStream, 'function');
});
