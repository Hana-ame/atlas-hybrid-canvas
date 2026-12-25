import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseSseBuffer, PI_MUX_SKIP_HISTORY_SEQ, subscribePiMux } from '../src/core/net/piMuxStream';

describe('piMuxStream SSE parser', () => {
  it('parses id, event, and data lines across chunk boundaries', () => {
    const events: Array<{ eventName: string; data: string; id: number | null }> = [];
    const chunk1 = ': connected\n\nid: 7\nevent: mux_event\ndata: {"room":"main","nodeId":"n1"';
    const r1 = parseSseBuffer(chunk1, 'message', (eventName, data, id) => {
      events.push({ eventName, data, id });
    });
    assert.equal(events.length, 0);
    assert.equal(r1.currentEvent, 'mux_event');

    const chunk2 = r1.remaining + ',"payload":{"type":"agent_settled"}}\n\n';
    const r2 = parseSseBuffer(chunk2, r1.currentEvent, (eventName, data, id) => {
      events.push({ eventName, data, id });
    });
    assert.equal(events.length, 1);
    assert.equal(events[0].eventName, 'mux_event');
    assert.match(events[0].data, /agent_settled/);
    assert.equal(r2.remaining, '');
  });

  it('allows empty adminKey only when allowNoAuth is true and omits X-Pi-Admin-Key header', async () => {
    const seenHeaders: Array<Record<string, string>> = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      seenHeaders.push((init?.headers || {}) as Record<string, string>);
      return new Response('', { status: 401 });
    }) as typeof fetch;

    try {
      const unsubBlocked = subscribePiMux('', '', 'room-a', 'n1', () => {});
      await new Promise((r) => setTimeout(r, 10));
      unsubBlocked();
      assert.equal(seenHeaders.length, 0);

      const unsubNoAuth = subscribePiMux('', '', 'room-a', 'n1', () => {}, { allowNoAuth: true });
      await new Promise((r) => setTimeout(r, 10));
      unsubNoAuth();
      assert.equal(seenHeaders.length, 1);
      assert.equal(seenHeaders[0]['X-Pi-Admin-Key'], undefined);
      assert.equal(seenHeaders[0]['Last-Event-ID'], String(PI_MUX_SKIP_HISTORY_SEQ));
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('首次连接跳过历史重放，收到实时事件后记录游标并在退订重订时从该游标续传', async () => {
    const calls: Array<{ url: string; headers: Record<string, string> }> = [];
    const controllers: ReadableStreamDefaultController<Uint8Array>[] = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), headers: (init?.headers || {}) as Record<string, string> });
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controllers.push(controller);
        },
      });
      return new Response(stream, { status: 200 });
    }) as typeof fetch;

    try {
      const received: Array<{ room: string; nodeId: string; payload: Record<string, unknown> }> = [];
      const unsub1 = subscribePiMux('', 'resume-key', 'room-resume', 'node-1', (env) => received.push(env), {
        allowNoAuth: true,
      });
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(calls.length, 1);
      assert.equal(calls[0].url, `/pi/admin/events/stream?afterSeq=${PI_MUX_SKIP_HISTORY_SEQ}`);
      assert.equal(calls[0].headers['Last-Event-ID'], String(PI_MUX_SKIP_HISTORY_SEQ));

      const payload = JSON.stringify({
        room: 'room-resume',
        nodeId: 'node-1',
        seq: 7,
        eventName: 'pi_event',
        payload: { type: 'text_delta', delta: 'OK' },
      });
      controllers[0].enqueue(new TextEncoder().encode(`id: 42\nevent: mux_event\ndata: ${payload}\n\n`));
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(received.length, 1);
      assert.equal(received[0].payload.delta, 'OK');

      controllers[0].close();
      await new Promise((r) => setTimeout(r, 20));
      unsub1();

      const unsub2 = subscribePiMux('', 'resume-key', 'room-resume', 'node-1', () => {}, { allowNoAuth: true });
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(calls.length, 2);
      assert.equal(calls[1].url, '/pi/admin/events/stream?afterSeq=42');
      assert.equal(calls[1].headers['Last-Event-ID'], '42');

      controllers[1]?.close();
      await new Promise((r) => setTimeout(r, 10));
      unsub2();
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
