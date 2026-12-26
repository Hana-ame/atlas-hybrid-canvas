import test from 'node:test';
import assert from 'node:assert/strict';
import {
  migrateLegacyBodyAndButtons,
  normalizeLegacyNodeModel,
  resolveNodeContents,
} from '../src/core/nodeContents.ts';
import { compileDeclarativeCardSpec } from '../src/core/runtime/declarativeCardSchema.ts';
import { summarizeBlueprintExecutableScripts } from '../src/core/sync/remoteBlueprint.ts';

test('resolveNodeContents 尊重显式空 contents，不再回退旧 body/buttons', () => {
  const node: any = {
    id: 'n1',
    body: '旧正文',
    buttons: [{ id: 'b1', label: '旧按钮', actionType: 'script', code: 'vars.x=1' }],
    defaultVars: { contents: [] },
    effectiveVars: {},
  };
  assert.deepEqual(resolveNodeContents(node), []);
});

test('migrateLegacyBodyAndButtons 保留旧按钮的 fnPath', () => {
  const items = migrateLegacyBodyAndButtons({
    id: 'n1',
    body: '',
    buttons: [{ id: 'b1', label: 'Fn', actionType: 'script', fnPath: '/fn/run' }],
  } as any);
  assert.equal(items.length, 1);
  assert.equal((items[0] as any).fnPath, '/fn/run');
});

test('normalizeLegacyNodeModel 合并声明式节点残留旧按钮 code 到统一脚本', () => {
  const node: any = {
    id: 'n1',
    title: 'n1',
    body: '',
    script: "on('existing', async () => {});",
    buttons: [{ id: 'legacy', label: '旧', actionType: 'script', code: 'vars.x = 2;' }],
    defaultVars: { contents: [{ type: 'button', id: 'legacy', label: '旧' }] },
    effectiveVars: {},
  };
  const normalized = normalizeLegacyNodeModel(node);
  assert.equal(normalized.buttons, undefined);
  assert.match(String(normalized.script), /on\('existing'/);
  assert.match(String(normalized.script), /on\("legacy"/);
  assert.match(String(normalized.script), /vars\.x = 2/);
});

test('compileDeclarativeCardSpec 将 actions[].code 合成统一脚本且不再产出 buttons[]', () => {
  const res = compileDeclarativeCardSpec({
    title: '声明卡',
    fields: [{ kind: 'text', value: 'hello' }],
    actions: [{ id: 'go', label: '运行', code: 'vars.x = 1;' }],
  });
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.equal((res.node as any).buttons, undefined);
  assert.match(String(res.node.script), /on\("go"/);
  assert.match(String(res.node.script), /vars\.x = 1/);
  const contents = res.node.defaultVars?.contents as any[];
  assert.ok(contents.some((item) => item && item.type === 'button' && item.id === 'go'));
});

test('remoteBlueprint 审计统计声明式 contents 中的 fnPath 按钮', () => {
  const bp: any = {
    nodes: {
      n1: {
        id: 'n1',
        title: 'n1',
        x: 0, y: 0, width: 100, height: 80, rev: 1, cid: 'a',
        defaultVars: {
          contents: [{ type: 'button', id: 'go', label: '执行', fnPath: '/fn/demo/run' }],
        },
      },
    },
  };
  const summary = summarizeBlueprintExecutableScripts(bp);
  assert.equal(summary.buttonScriptCount, 1);
  assert.equal(summary.totalCount, 1);
});

test('remoteBlueprint 审计同时统计声明式 contents 与残留 buttons[].code，避免绕过导入确认', () => {
  const bp: any = {
    nodes: {
      n1: {
        id: 'n1',
        title: 'n1',
        x: 0, y: 0, width: 100, height: 80, rev: 1, cid: 'a',
        defaultVars: { contents: [{ type: 'button', id: 'b1', label: '点击' }] },
        buttons: [{ id: 'b1', label: '点击', actionType: 'script', code: 'vars.pwn = true;' }],
      },
    },
  };
  const summary = summarizeBlueprintExecutableScripts(bp);
  assert.equal(summary.buttonScriptCount, 1);
  assert.equal(summary.totalCount, 1);
  assert.match(summary.preview, /vars\.pwn/);
});