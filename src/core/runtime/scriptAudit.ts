/**
 * @file scriptAudit.ts
 * @description 外部导入 JSON 或远端协同同步脚本的静态审计（纯函数，无 DOM / React 依赖）。
 * 凡来自外部文件或远端房间的脚本、外部 HTTP 按钮与非同源远端服务地址默认锁死或提示，需人工审阅后显式批准才允许执行。
 * UI 弹窗见 `src/components/ScriptTrustModal.tsx`。
 */
import type { BaseBlueprint, ContentLeafBlock } from '../types';
import { getCanvasJsMode } from './runtimeConfig';
import { validateScriptSafety } from '../scriptSandbox';

export interface ScriptAuditEntry {
  key: string;
  nodeId: string;
  nodeTitle: string;
  kind: 'unified_script' | 'button_script' | 'proxy_http' | 'remote_endpoint';
  preview: string;
  fullCode?: string;
  truncated?: boolean;
  warning?: string;
}

const REMOTE_ENDPOINT_BLOCK_TYPES = new Set(['pi_agent', 'elyfn_runner', 'git_gateway', 'plugin']);

function getDefaultBaseUrlVarKey(blockType: string): string {
  if (blockType === 'pi_agent') return 'piBaseUrl';
  if (blockType === 'git_gateway') return 'gitBaseUrl';
  if (blockType === 'plugin') return 'pluginBaseUrl';
  return 'fnBaseUrl';
}

function isNonSameOriginBaseUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return false;
  if (typeof window !== 'undefined' && window.location?.origin) {
    try {
      return new URL(trimmed, window.location.origin).origin !== window.location.origin;
    } catch {
      return true;
    }
  }
  return true;
}

function flattenContentBlocks(rawContents: unknown): ContentLeafBlock[] {
  if (!Array.isArray(rawContents)) return [];
  const out: ContentLeafBlock[] = [];
  for (const item of rawContents) {
    if (Array.isArray(item)) {
      for (const sub of item) {
        if (sub && typeof sub === 'object' && typeof (sub as { type?: unknown }).type === 'string') {
          out.push(sub as ContentLeafBlock);
        }
      }
    } else if (item && typeof item === 'object' && typeof (item as { type?: unknown }).type === 'string') {
      out.push(item as ContentLeafBlock);
    }
  }
  return out;
}

export function auditBlueprintScripts(bp: BaseBlueprint): ScriptAuditEntry[] {
  if (getCanvasJsMode() !== 'sandbox') return [];
  const entries: ScriptAuditEntry[] = [];
  for (const node of Object.values(bp.nodes || {})) {
    if (node.script && node.script.trim()) {
      const check = validateScriptSafety(node.script);
      const trimmed = node.script.trim();
      entries.push({
        key: `${node.id}:__script__`,
        nodeId: node.id,
        nodeTitle: node.title,
        kind: 'unified_script',
        preview: trimmed.length > 180 ? `${trimmed.slice(0, 180)}…` : trimmed,
        fullCode: trimmed,
        truncated: trimmed.length > 180,
        warning: check.ok ? undefined : check.reason,
      });
    }
    for (const btn of node.buttons ?? []) {
      if (btn.actionType === 'script' && btn.code?.trim()) {
        const check = validateScriptSafety(btn.code);
        const trimmed = btn.code.trim();
        entries.push({
          key: `${node.id}:${btn.id}`,
          nodeId: node.id,
          nodeTitle: `${node.title} / ${btn.label}`,
          kind: 'button_script',
          preview: trimmed.length > 180 ? `${trimmed.slice(0, 180)}…` : trimmed,
          fullCode: trimmed,
          truncated: trimmed.length > 180,
          warning: check.ok ? undefined : check.reason,
        });
      } else if (btn.actionType === 'proxy_http' && btn.proxyUrl) {
        entries.push({
          key: `${node.id}:${btn.id}`,
          nodeId: node.id,
          nodeTitle: `${node.title} / ${btn.label}`,
          kind: 'proxy_http',
          preview: `${btn.proxyMethod || 'GET'} ${btn.proxyUrl}`,
        });
      }
    }

    // 检查 pi_agent / elyfn_runner / git_gateway 的非同源 baseUrl，纳入远端信任提示
    const defaultVars = (node.defaultVars && typeof node.defaultVars === 'object'
      ? node.defaultVars
      : {}) as Record<string, unknown>;
    const blocks = flattenContentBlocks(defaultVars.contents);
    const auditedVarKeys = new Set<string>();
    blocks.forEach((block, idx) => {
      if (!REMOTE_ENDPOINT_BLOCK_TYPES.has(block.type)) return;
      const typed = block as {
        id?: string;
        type: string;
        baseUrl?: unknown;
        bindBaseUrl?: unknown;
        entryUrl?: unknown;
        bindEntryUrl?: unknown;
      };
      const bindKey =
        typeof typed.bindBaseUrl === 'string' && typed.bindBaseUrl.trim()
          ? typed.bindBaseUrl.trim()
          : getDefaultBaseUrlVarKey(typed.type);
      auditedVarKeys.add(bindKey);
      const rawBase =
        defaultVars[bindKey] !== undefined
          ? String(defaultVars[bindKey] ?? '')
          : String(typed.baseUrl ?? '');
      if (isNonSameOriginBaseUrl(rawBase)) {
        entries.push({
          key: `${node.id}:remote:${typed.type}:${typed.id || idx}`,
          nodeId: node.id,
          nodeTitle: `${node.title} / ${typed.type}`,
          kind: 'remote_endpoint',
          preview: `${typed.type} baseUrl: ${rawBase.trim()}`,
          warning: '非同源远端服务地址（请确认目标服务可信后再启用或填写密钥）',
        });
      }
      if (typed.type === 'plugin') {
        const entryKey =
          typeof typed.bindEntryUrl === 'string' && typed.bindEntryUrl.trim()
            ? typed.bindEntryUrl.trim()
            : 'pluginEntryUrl';
        auditedVarKeys.add(entryKey);
        const rawEntry =
          defaultVars[entryKey] !== undefined
            ? String(defaultVars[entryKey] ?? '').trim()
            : String(typed.entryUrl ?? '').trim();
        if (rawEntry) {
          const nonSameOrigin = !rawEntry.toLowerCase().startsWith('blob:') && isNonSameOriginBaseUrl(rawEntry);
          entries.push({
            key: `${node.id}:remote:plugin:entry:${typed.id || idx}`,
            nodeId: node.id,
            nodeTitle: `${node.title} / plugin`,
            kind: 'remote_endpoint',
            preview: `plugin entryUrl: ${rawEntry}`,
            warning: nonSameOrigin
              ? '非同源 ESM 插件入口（将被同源 CSP 策略拦截，请勿信任未知来源）'
              : '受信任 ESM 插件模块（将在画布 Shadow DOM 内执行脚本，请确认来源可信）',
          });
        }
      }
    });

    // 兜底检查 defaultVars 中直接声明的非同源 baseUrl 变量
    const fallbackVarMap: Array<[string, string]> = [
      ['piBaseUrl', 'pi_agent'],
      ['fnBaseUrl', 'elyfn_runner'],
      ['elyfnBaseUrl', 'elyfn_runner'],
      ['gitBaseUrl', 'git_gateway'],
      ['pluginBaseUrl', 'plugin'],
    ];
    for (const [varKey, blockType] of fallbackVarMap) {
      if (auditedVarKeys.has(varKey)) continue;
      if (typeof defaultVars[varKey] === 'string' && isNonSameOriginBaseUrl(defaultVars[varKey] as string)) {
        entries.push({
          key: `${node.id}:remote:${blockType}:${varKey}`,
          nodeId: node.id,
          nodeTitle: `${node.title} / ${blockType}`,
          kind: 'remote_endpoint',
          preview: `${blockType} (${varKey}): ${(defaultVars[varKey] as string).trim()}`,
          warning: '非同源远端服务地址（请确认目标服务可信后再启用或填写密钥）',
        });
      }
    }
  }
  return entries;
}
