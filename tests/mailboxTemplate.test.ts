/**
 * @file tests/mailboxTemplate.test.ts
 * @description 验证可组合的 Mailbox 邮件总线三件套 + 后端共享邮件库：
 * 1. `MailboxStore` WAL-JSONL 持久化、重启恢复、多 box 隔离与清空
 * 2. `/api/mailbox` REST API（POST 入库、GET 拉取、DELETE 清空）
 * 3. `tpl-mail-hub`（文本 + 身份 + to/cc 合并）→ 后端邮件库 → `tpl-mail-filter`（过滤规则 + 邮件流 → 纯文本 text）
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import {
  MAIL_HUB_SCRIPT,
  MAIL_HUB_TEMPLATE,
  MAILBOX_SCRIPT,
  MAILBOX_TEMPLATE,
  MAIL_FILTER_SCRIPT,
  MAIL_FILTER_TEMPLATE,
} from '../src/core/templates/mailboxTemplate.ts';
import { BUILTIN_TEMPLATES } from '../src/core/templates/widgetTemplates.ts';
import { validateScriptSafety, validateScriptSyntax } from '../src/core/scriptSandbox.ts';
import { createMailboxStore } from '../server/storage/mailboxStore.ts';
import { registerMailboxRoutes } from '../server/routes/mailboxRoutes.ts';

async function runCardScript(
  code: string,
  initialVars: Record<string, unknown>,
  edges: Array<{
    id: string;
    source: string;
    target: string;
    sourceHandle: string;
    targetHandle: string;
    name?: string;
    msg?: unknown;
  }> = [],
  selfId = 'card-1'
): Promise<Record<string, any>> {
  const src = fs.readFileSync(new URL('../src/core/scriptSandbox.ts', import.meta.url), 'utf8');
  const m = src.match(/const workerBootstrap = `([\s\S]*?)`;\r?\n\r?\n  return executeBootstrapInSandboxedIframe/);
  assert.ok(m, 'workerBootstrap template must exist');
  let posted: Record<string, any> | null = null;
  const mockSelf: {
    onmessage?: (ev: { data: unknown }) => Promise<void>;
    postMessage: (msg: Record<string, any>) => void;
  } = {
    postMessage: (msg) => {
      posted = msg;
    },
  };
  new Function('self', m[1])(mockSelf);
  await mockSelf.onmessage!({
    data: {
      code,
      initialVars,
      selfEntity: {
        id: selfId,
        title: selfId,
        label: selfId,
        body: '',
        x: 0,
        y: 0,
        width: 380,
        height: 260,
        color: '#2563EB',
        vars: initialVars,
      },
      peers: {},
      edges,
      trigger: { kind: 'render' },
    },
  });
  assert.ok(posted);
  return posted;
}

test('Mailbox 三件套均已注册到 BUILTIN_TEMPLATES 且通过语法与安全预检', () => {
  for (const id of ['tpl-mail-hub', 'tpl-mailbox', 'tpl-mail-filter']) {
    const found = BUILTIN_TEMPLATES.find((t) => t.id === id);
    assert.ok(found, `BUILTIN_TEMPLATES 应包含 ${id}`);
  }
  for (const code of [MAIL_HUB_SCRIPT, MAILBOX_SCRIPT, MAIL_FILTER_SCRIPT]) {
    assert.equal(validateScriptSafety(code).ok, true);
    assert.equal(validateScriptSyntax(code).ok, true);
  }
});

test('后端 MailboxStore 持久化、多 box 隔离与 /api/mailbox REST 接口', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-mailbox-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const store = createMailboxStore(tmpDir);
  const app = express();
  app.use(express.json());
  registerMailboxRoutes({
    app,
    mailboxStore: store,
    // 本用例只验证 Store 与 REST 形状；鉴权由 gate 中间件负责，这里直通。
    requireReadAuth: (_req, _res, next) => next(),
    requireWriteAuth: (_req, _res, next) => next(),
    requireClearAuth: (_req, _res, next) => next(),
  });

  const server = http.createServer(app);
  await new Promise<void>((res) => server.listen(0, '127.0.0.1', res));
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  t.after(async () => {
    server.closeAllConnections?.();
    await new Promise<void>((res) => server.close(() => res()));
  });

  // 1. POST 入库到 team-a
  const rPost = await fetch(`${baseUrl}/api/mailbox`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      box: 'team-a',
      from: 'alice',
      to: ['bob'],
      cc: ['reviewer'],
      subject: 'PR #99',
      body: '请帮我看看接口改动',
    }),
  });
  assert.equal(rPost.status, 201);
  const posted = (await rPost.json()) as any;
  assert.equal(posted.ok, true);
  assert.equal(posted.mail.seq, 1);

  // 2. GET 从任意位置复用拉取同一 box
  const rGet = await fetch(`${baseUrl}/api/mailbox?box=team-a`);
  const listed = (await rGet.json()) as any;
  assert.equal(listed.ok, true);
  assert.equal(listed.count, 1);
  assert.equal(listed.mails[0].from, 'alice');
  assert.deepEqual(listed.mails[0].to, ['bob']);

  // 3. 另一 box 完全隔离
  const rOther = await fetch(`${baseUrl}/api/mailbox?box=team-b`);
  const other = (await rOther.json()) as any;
  assert.equal(other.count, 0);

  // 4. 重启后从 WAL-JSONL 恢复
  const reloaded = createMailboxStore(tmpDir);
  const persisted = await reloaded.listMails('team-a');
  assert.equal(persisted.length, 1);
  assert.equal(persisted[0].body, '请帮我看看接口改动');

  // 5. DELETE 清空
  const rDel = await fetch(`${baseUrl}/api/mailbox?box=team-a`, { method: 'DELETE' });
  assert.equal(rDel.status, 200);
  assert.equal((await store.listMails('team-a')).length, 0);
});

test('完整组合链路：Mail Hub 拼装 → Mailbox 后端入库 → Mail Filter 按规则输出纯文本 text', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-mailbox-pipe-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const store = createMailboxStore(tmpDir);

  // Step 1: 集线器接收「输入文本 + 输入身份 + to/cc」三个独立输入
  const hubRes = await runCardScript(
    MAIL_HUB_SCRIPT,
    {
      ...(MAIL_HUB_TEMPLATE.nodePreset?.defaultVars ?? {}),
      text: '已完成数据库迁移，请开始联调。',
      from: 'alice',
      to_cc: 'to:bob; cc:reviewer',
    },
    [
      { id: 'e-hub-out', source: 'hub-1', target: 'mb-1', sourceHandle: 'out-1', targetHandle: 'in-1', name: 'mail' },
    ],
    'hub-1'
  );
  assert.equal(hubRes.ok, true, hubRes.error);
  const packet = JSON.parse(String(hubRes.updatedVars['out-1']));
  assert.equal(packet.from, 'alice');
  assert.deepEqual(packet.to, ['bob']);
  assert.deepEqual(packet.cc, ['reviewer']);

  // Step 2: 写入后端邮件库，同时再混入一封无关邮件（发给 charlie）
  await store.appendMail('default', packet);
  await store.appendMail('default', { from: 'ops', to: ['charlie'], cc: [], body: '无关的运维通知' });
  const allMailsJson = JSON.stringify(await store.listMails('default'));

  // Step 3: 在画布另一端复用 Mailbox 输出，接入 Mail Filter（规则：for=bob）
  const bobFilter = await runCardScript(
    MAIL_FILTER_SCRIPT,
    {
      ...(MAIL_FILTER_TEMPLATE.nodePreset?.defaultVars ?? {}),
      mails: allMailsJson,
      rule: 'for=bob',
    },
    [
      { id: 'e-flt-out', source: 'flt-bob', target: 'agent-bob', sourceHandle: 'out-1', targetHandle: 'in-1', name: 'text' },
    ],
    'flt-bob'
  );
  assert.equal(bobFilter.ok, true, bobFilter.error);
  assert.equal(bobFilter.updatedVars.matchedCount, 1);
  assert.match(String(bobFilter.updatedVars['out-1']), /From: alice \| To: bob \| Cc: reviewer/);
  assert.match(String(bobFilter.updatedVars['out-1']), /已完成数据库迁移/);
  assert.doesNotMatch(String(bobFilter.updatedVars['out-1']), /无关的运维通知/);

  // Step 4: 另一个筛选器按 cc=reviewer 也能独立命中
  const revFilter = await runCardScript(
    MAIL_FILTER_SCRIPT,
    {
      ...(MAIL_FILTER_TEMPLATE.nodePreset?.defaultVars ?? {}),
      mails: allMailsJson,
      rule: 'cc=reviewer',
    },
    [],
    'flt-rev'
  );
  assert.equal(revFilter.ok, true, revFilter.error);
  assert.equal(revFilter.updatedVars.matchedCount, 1);
  assert.match(String(revFilter.updatedVars['out-1']), /已完成数据库迁移/);
});
