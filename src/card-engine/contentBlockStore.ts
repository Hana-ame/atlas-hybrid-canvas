/**
 * @file contentBlockStore.ts
 * @description 纯动态、按层栈式管理（LIFO）且支持 React 订阅的画布控件注册表。
 *
 * 所有画布控件（基础文本/按钮/输入框、交互控件、媒体块、集成卡片及房间级自定义 UI）
 * 均通过 Cordis 插件经由 `canvas.registerContentBlock` 注册到本存储，不再维护绕过 Cordis 的静态硬编码表：
 * - 支持同名控件分层覆盖（如房间级 Cordis 插件临时覆盖 `button` 或 `slider`）；
 * - 支持每个控件在 Cordis 中声明 `immersive: true` 元数据；
 * - 切房/卸载执行 `ctx.effect` 注销时自动弹出栈顶并无损恢复父级 Cordis 控件；
 * - 变更时递增版本号并通知订阅者（兼容 `useSyncExternalStore`），画布节点即时重渲染。
 */
import type { ReactNode } from 'react';
import type { AnyContentBlock } from '../core/types';
import { resolveBlockWithNodeVars } from '../core/editor/blockVarSync';
import type { BlockRenderer, ContentBlockRenderContext } from './blocks/blockContext';
import {
  BUILTIN_BLOCK_EDITOR_METAS,
  getBuiltinBlockEditorMeta,
  type ContentBlockEditorMeta,
} from '../core/editor/blockEditorMeta';

export interface RegisterContentBlockOptions {
  /** 是否以全铺沉浸式布局渲染（无内边距，适用于 PDF / 图片 / 视频 / 自定义画布等） */
  readonly immersive?: boolean;
  /** 可选检查器编辑元数据（自定义 Cordis 插件注册后可直接在检查器中添加与编辑） */
  readonly editorMeta?: ContentBlockEditorMeta;
}

interface RegisteredBlockEntry {
  readonly renderer: BlockRenderer;
  readonly immersive: boolean;
  readonly editorMeta?: ContentBlockEditorMeta;
}

const DYNAMIC_CONTENT_BLOCK_STACKS = new Map<string, RegisteredBlockEntry[]>();
const SUBSCRIBERS = new Set<() => void>();
let registryVersion = 0;

function notifyRegistrySubscribers(): void {
  registryVersion += 1;
  for (const listener of Array.from(SUBSCRIBERS)) {
    try {
      listener();
    } catch {
      // isolate subscriber errors
    }
  }
}

/** 动态注册画布控件渲染器，返回注销函数（配合 Cordis ctx.effect 自动 LIFO 回收）。 */
export function registerContentBlock<T extends AnyContentBlock = AnyContentBlock>(
  type: string,
  renderer: (block: T, ctx: ContentBlockRenderContext) => ReactNode,
  options?: RegisterContentBlockOptions
): () => void {
  const key = String(type || '').trim();
  if (!key) throw new Error('Content block type must be non-empty');
  const entry: RegisteredBlockEntry = {
    renderer: renderer as unknown as BlockRenderer,
    immersive: Boolean(options?.immersive),
    editorMeta: options?.editorMeta,
  };
  let stack = DYNAMIC_CONTENT_BLOCK_STACKS.get(key);
  if (!stack) {
    stack = [];
    DYNAMIC_CONTENT_BLOCK_STACKS.set(key, stack);
  }
  stack.push(entry);
  notifyRegistrySubscribers();

  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    const cur = DYNAMIC_CONTENT_BLOCK_STACKS.get(key);
    if (!cur) return;
    const idx = cur.lastIndexOf(entry);
    if (idx >= 0) {
      cur.splice(idx, 1);
      if (cur.length === 0) {
        DYNAMIC_CONTENT_BLOCK_STACKS.delete(key);
      }
      notifyRegistrySubscribers();
    }
  };
}

export function getRegisteredContentBlock(type: string): BlockRenderer | undefined {
  const stack = DYNAMIC_CONTENT_BLOCK_STACKS.get(type);
  if (!stack || stack.length === 0) return undefined;
  return stack[stack.length - 1].renderer;
}

export function isImmersiveContentBlock(type: string): boolean {
  const stack = DYNAMIC_CONTENT_BLOCK_STACKS.get(type);
  if (!stack || stack.length === 0) return false;
  return stack[stack.length - 1].immersive;
}

export function hasRegisteredContentBlock(type: string): boolean {
  const stack = DYNAMIC_CONTENT_BLOCK_STACKS.get(type);
  return Boolean(stack && stack.length > 0);
}

export function getRegisteredBlockEditorMeta(type: string): ContentBlockEditorMeta | undefined {
  const stack = DYNAMIC_CONTENT_BLOCK_STACKS.get(type);
  if (stack && stack.length > 0) {
    const top = stack[stack.length - 1];
    if (top.editorMeta) return top.editorMeta;
  }
  return getBuiltinBlockEditorMeta(type);
}

export function listRegisteredBlockEditorMetas(): ContentBlockEditorMeta[] {
  const result: ContentBlockEditorMeta[] = [];
  const seen = new Set<string>();
  for (const builtin of BUILTIN_BLOCK_EDITOR_METAS) {
    const resolved = getRegisteredBlockEditorMeta(builtin.type) ?? builtin;
    result.push(resolved);
    seen.add(resolved.type);
  }
  for (const [type, stack] of DYNAMIC_CONTENT_BLOCK_STACKS.entries()) {
    if (seen.has(type) || stack.length === 0) continue;
    const top = stack[stack.length - 1];
    if (top.editorMeta) {
      result.push(top.editorMeta);
      seen.add(type);
    }
  }
  return result;
}

export function listRegisteredContentBlocks(): string[] {
  return Array.from(DYNAMIC_CONTENT_BLOCK_STACKS.keys()).sort();
}

export function getContentBlockRegistryVersion(): number {
  return registryVersion;
}

export function subscribeContentBlocks(listener: () => void): () => void {
  SUBSCRIBERS.add(listener);
  return () => {
    SUBSCRIBERS.delete(listener);
  };
}

/** 统一分发声明式控件渲染（全部由 Cordis 动态注册表提供，未知类型静默跳过）。 */
export function renderContentBlock(block: AnyContentBlock, ctx: ContentBlockRenderContext): ReactNode {
  if (!block || typeof block !== 'object') return null;
  const resolved = resolveBlockWithNodeVars(block, ctx.entity.effectiveVars);
  const renderer = getRegisteredContentBlock(resolved.type);
  return renderer ? renderer(resolved, ctx) : null;
}
