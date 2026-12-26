/**
 * @file src/core/runtime/canvasNodeActions.ts
 * @description 统一画布节点交互动作契约（供 Cordis 服务 `canvas.nodeActions` 与控件渲染上下文共用）。
 *
 * 将原先分散在 App → useWidgetScriptExecution → useCanvasRfNodesSync → WidgetNode → registry 的
 * 9 个控件专用回调收口为 4 个通用语义原语，新 Cordis 控件无需修改核心透传链路即可接入状态流。
 */

import type { ContentFlowItem } from '../types';

export interface CommitVarsOptions {
  /**
   * 下游传播模式：
   * - `'live'`：触发实时边通道传播并提交（用于 slider / pad2d 拖拽松手提交）
   * - `'render'`：触发下游脚本节点的 render 刷新（用于 api_poller / pi_agent / git_gateway / mailbox / image_button）
   * - `'none'`：仅提交本地变量不通知下游
   */
  readonly propagation?: 'live' | 'render' | 'none';
  /** 提交后顺带触发当前节点的 `on(triggerClickId)` 脚本事件（如 image_button 点击） */
  readonly triggerClickId?: string;
  /** 是否遵守节点的 `dataLocked` 数据锁（批量外部写入如 poller/agent/mailbox 传 true） */
  readonly respectDataLock?: boolean;
  /** 是否跳过 autoRunOnChange 按钮级联（用于定时器开关/间隔配置等非触发态变更） */
  readonly skipAutoRun?: boolean;
}

export interface CanvasNodeActions {
  /** 实时写入一个或多个变量（不入撤销栈，实时轻量传播下游，用于输入/滑块/2D Pad 拖拽过程） */
  setVarsLive: (nodeId: string, patch: Record<string, unknown>) => void;
  /** 提交变量变更（入撤销栈，按选项执行下游传播、点击事件或数据锁守卫） */
  commitVars: (
    nodeId: string,
    patch: Record<string, unknown>,
    opts?: CommitVarsOptions
  ) => void;
  /** 触发当前节点脚本中的 `on(buttonId)` 点击事件（带按钮 busy 状态） */
  triggerClick: (nodeId: string, buttonId: string) => void | Promise<void>;
  /** 触发当前节点脚本中的 `onSubmit(inputId)` 回车提交事件 */
  submitInput: (nodeId: string, inputId: string, value: string) => void | Promise<void>;
  /** 写入节点声明式组件列表（defaultVars.contents，统一组件唯一入口） */
  patchContents: (nodeId: string, nextContents: ContentFlowItem[]) => void;
}

/** 供未挂载真实动作服务的孤立单测兜底的空实现。 */
export const NOOP_CANVAS_NODE_ACTIONS: CanvasNodeActions = {
  setVarsLive: () => {},
  commitVars: () => {},
  triggerClick: () => {},
  submitInput: () => {},
  patchContents: () => {},
};

const ACTIVE_NODE_ACTIONS_STACK: CanvasNodeActions[] = [];

/** 供 Cordis 引导层同步当前激活的 `canvas.nodeActions`（按 LIFO 栈维护，避免 plugins ↔ canvas 循环依赖）。 */
export function pushActiveCanvasNodeActions(actions: CanvasNodeActions): () => void {
  ACTIVE_NODE_ACTIONS_STACK.push(actions);
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    const idx = ACTIVE_NODE_ACTIONS_STACK.lastIndexOf(actions);
    if (idx >= 0) {
      ACTIVE_NODE_ACTIONS_STACK.splice(idx, 1);
    }
  };
}

/** 读取当前由 Cordis 绑定的活跃画布动作服务，未绑定时安全回退到 NOOP。 */
export function getActiveCanvasNodeActions(): CanvasNodeActions {
  if (ACTIVE_NODE_ACTIONS_STACK.length === 0) {
    return NOOP_CANVAS_NODE_ACTIONS;
  }
  return ACTIVE_NODE_ACTIONS_STACK[ACTIVE_NODE_ACTIONS_STACK.length - 1];
}
