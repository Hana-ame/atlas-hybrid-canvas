/**
 * @file src/core/runtime/controlContractRegistry.ts
 * @description 纯 TypeScript、零 React / 零 DOM 依赖的画布控件契约注册表（校验器 + Schema 元数据）。
 *
 * 设计目的：
 * - 让浏览器端 Cordis 控件插件与 Node.js 后端（`agentOps.ts` / `server.ts` / `mcpServer.ts`）共享同一份控件契约；
 * - 彻底消除 `agentOps.ts` 中硬编码的 `switch (b.type)` 安全校验与硬编码块类型列表；
 * - 支持按层栈式（LIFO）覆盖与 `ctx.effect` 自动清理，自定义 Cordis 控件可声明专属校验器并自动进入 Agent/MCP Schema。
 */
import { isSafeImageUrl, isSafePdfUrl, isSafePollUrl, isSafeVideoUrl } from '../net/blockUrlSafety';

export type ControlBlockValidator = (block: Record<string, unknown>) => string | null;

export interface ControlExecutionContext {
  readonly roomName: string;
  readonly nodeId: string;
  readonly title: string;
  readonly block: Record<string, unknown>;
  readonly defaultVars: Record<string, unknown>;
  readonly upstreamOutputs: Record<string, unknown>;
}

export interface ControlExecutionResult {
  readonly ok: boolean;
  readonly output?: unknown;
  readonly error?: string;
}

export type ControlBlockExecutor = (
  ctx: ControlExecutionContext
) => Promise<ControlExecutionResult> | ControlExecutionResult;

export interface ControlContractEntry {
  readonly validate?: ControlBlockValidator;
  readonly execute?: ControlBlockExecutor;
  readonly description?: string;
}

const CONTRACT_STACKS = new Map<string, ControlContractEntry[]>();

/** 注册控件校验与 Schema 契约，返回 LIFO 注销函数（可交给 Cordis `ctx.effect`）。 */
export function registerControlContract(
  blockType: string,
  contract: ControlContractEntry
): () => void {
  const key = String(blockType || '').trim();
  if (!key) throw new Error('Control contract blockType must be non-empty');
  let stack = CONTRACT_STACKS.get(key);
  if (!stack) {
    stack = [];
    CONTRACT_STACKS.set(key, stack);
  }
  stack.push(contract);
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    const cur = CONTRACT_STACKS.get(key);
    if (!cur) return;
    const idx = cur.lastIndexOf(contract);
    if (idx >= 0) {
      cur.splice(idx, 1);
      if (cur.length === 0) CONTRACT_STACKS.delete(key);
    }
  };
}

/** 获取指定控件类型当前生效（栈顶）的契约。 */
export function getControlContract(blockType: string): ControlContractEntry | undefined {
  const stack = CONTRACT_STACKS.get(blockType);
  if (!stack || stack.length === 0) return undefined;
  return stack[stack.length - 1];
}

/** 获取指定控件类型注册的后台执行器（自顶向下沿 LIFO 栈查找，避免仅覆盖 validate 的层屏蔽 execute）。 */
export function getControlExecutor(blockType: string): ControlBlockExecutor | undefined {
  const stack = CONTRACT_STACKS.get(blockType);
  if (!stack || stack.length === 0) return undefined;
  for (let i = stack.length - 1; i >= 0; i -= 1) {
    if (stack[i].execute) return stack[i].execute;
  }
  return undefined;
}

/** 列出当前所有已注册契约的控件类型（供 Agent/MCP Schema 动态拼接）。 */
export function listRegisteredControlContractTypes(): string[] {
  return Array.from(CONTRACT_STACKS.keys());
}

/** 校验单个积木块（自顶向下沿 LIFO 栈查找首个 validate，防止仅注册 execute 的层静默屏蔽内置安全校验）。 */
export function validateControlBlock(block: unknown): string | null {
  if (!block || typeof block !== 'object') return 'blocks 中包含非法元素';
  const b = block as Record<string, unknown>;
  const type = typeof b.type === 'string' ? b.type : '';
  const stack = type ? CONTRACT_STACKS.get(type) : undefined;
  if (!stack || stack.length === 0) return null;
  for (let i = stack.length - 1; i >= 0; i -= 1) {
    const fn = stack[i].validate;
    if (fn) return fn(b);
  }
  return null;
}

/** 递归校验 `blocks` / `defaultVars.contents` 数组（支持单块与水平行数组 `[blockA, blockB]`）。 */
export function validateControlBlocks(blocks: unknown[]): string | null {
  for (const item of blocks) {
    if (Array.isArray(item)) {
      for (const sub of item) {
        const err = validateControlBlock(sub);
        if (err) return err;
      }
    } else {
      const err = validateControlBlock(item);
      if (err) return err;
    }
  }
  return null;
}

// ============================================================================
// 内置 15 种控件的默认纯 TS 契约（确保服务端无 React 依赖时即具备完整校验与 Schema）
// ============================================================================
const BUILTIN_DEFAULT_CONTRACTS: ReadonlyArray<[string, ControlContractEntry]> = [
  ['text', { description: '声明式文本与等宽代码框控件' }],
  ['button', { description: '可触发节点事件与状态加载的按钮控件' }],
  ['input', { description: '单行变量绑定输入框控件' }],
  ['textarea', { description: '自适应高度多行文本框控件' }],
  ['slider', { description: '实时数值滑块控件' }],
  ['pad2d', { description: '二维坐标触控板控件' }],
  [
    'image',
    {
      description: '图片展示与适配模式切换控件',
      validate: (b) => {
        if (typeof b.url === 'string' && b.url.trim() && !isSafeImageUrl(b.url)) {
          return `image 积木包含不安全的 url：${b.url}`;
        }
        return null;
      },
    },
  ],
  [
    'video',
    {
      description: '视频播放、循环与静音控制控件',
      validate: (b) => {
        if (typeof b.url === 'string' && b.url.trim() && !isSafeVideoUrl(b.url)) {
          return `video 积木包含不安全的 url：${b.url}`;
        }
        if (typeof b.poster === 'string' && b.poster.trim() && !isSafeImageUrl(b.poster)) {
          return `video 积木包含不安全的 poster：${b.poster}`;
        }
        return null;
      },
    },
  ],
  [
    'pdf',
    {
      description: '内嵌 PDF 分页阅读与代理加载控件',
      validate: (b) => {
        if (typeof b.url === 'string' && b.url.trim() && !isSafePdfUrl(b.url)) {
          return `pdf 积木包含不安全的 url：${b.url}`;
        }
        return null;
      },
    },
  ],
  [
    'api_poller',
    {
      description: '定时轮询外部 HTTP/JSON 接口控件',
      validate: (b) => {
        if (typeof b.url === 'string' && b.url.trim() && !isSafePollUrl(b.url)) {
          return `api_poller 积木包含不安全的 url：${b.url}`;
        }
        return null;
      },
    },
  ],
  [
    'image_button',
    {
      description: '四态图片切换/触发按钮控件',
      validate: (b) => {
        for (const field of ['offImage', 'onImage', 'hoverImage', 'clickImage']) {
          const v = b[field];
          if (typeof v === 'string' && v.trim() && !isSafeImageUrl(v)) {
            return `image_button 积木包含不安全的 ${field}：${v}`;
          }
        }
        return null;
      },
    },
  ],
  [
    'git_gateway',
    {
      description: 'Git Gateway PR/CI 巡检与待办看板控件',
      validate: (b) => {
        if (typeof b.baseUrl === 'string' && b.baseUrl.trim() && !isSafePollUrl(b.baseUrl)) {
          return `git_gateway 积木包含不安全的 baseUrl：${b.baseUrl}`;
        }
        return null;
      },
    },
  ],
  [
    'pi_agent',
    {
      description: 'Pi Coding Agent 交互与流式输出控件',
      validate: (b) => {
        if (typeof b.baseUrl === 'string' && b.baseUrl.trim() && !isSafePollUrl(b.baseUrl)) {
          return `pi_agent 积木包含不安全的 baseUrl：${b.baseUrl}`;
        }
        return null;
      },
    },
  ],
  [
    'plugin',
    {
      description: '外部同源 JSON API 插件控件容器',
      validate: (b) => {
        if (typeof b.baseUrl === 'string' && b.baseUrl.trim() && !isSafePollUrl(b.baseUrl)) {
          return `plugin 积木包含不安全的 baseUrl：${b.baseUrl}`;
        }
        if (typeof b.entryUrl === 'string' && b.entryUrl.trim()) {
          const entry = b.entryUrl.trim();
          const isSafeSameOriginPath = entry.startsWith('/') && !entry.startsWith('//');
          const isBlobUrl = entry.toLowerCase().startsWith('blob:');
          if (!isSafeSameOriginPath && !isBlobUrl) {
            return `plugin 积木包含不安全的 entryUrl（仅允许同源路径或 blob:）：${b.entryUrl}`;
          }
        }
        return null;
      },
    },
  ],
  ['mailbox', { description: '节点异步收发信箱控件' }],
];

for (const [blockType, contract] of BUILTIN_DEFAULT_CONTRACTS) {
  registerControlContract(blockType, contract);
}
