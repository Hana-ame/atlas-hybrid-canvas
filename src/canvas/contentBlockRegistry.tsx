/**
 * @file contentBlockRegistry.tsx
 * @description 声明式 vars.contents 控件注册表统一入口（100% 由 Cordis 插件驱动）。
 *
 * 所有 15 种内置控件均通过 `cordisBootstrap` 作为 Cordis 子插件挂载到 `contentBlockStore`，
 * 不再保留绕过 Cordis 的静态渲染分支；房间级插件与自定义 UI 控件通过同一套 `registerContentBlock` 分层叠加与 LIFO 回收。
 */
import type { BlockRenderer, ContentBlockRenderContext } from './blocks/blockContext';
import {
  getContentBlockRegistryVersion,
  getRegisteredBlockEditorMeta,
  getRegisteredContentBlock,
  listRegisteredBlockEditorMetas,
  hasRegisteredContentBlock,
  isImmersiveContentBlock,
  listRegisteredContentBlocks,
  registerContentBlock,
  renderContentBlock,
  subscribeContentBlocks,
  type RegisterContentBlockOptions,
} from './contentBlockStore';
import { ensureCordisRuntimeBootstrapped } from '../plugins/cordisBootstrap';

// 确保 Cordis 宿主及全部 15 个内置控件插件已通过 Cordis 挂载
ensureCordisRuntimeBootstrapped();

export {
  type BlockRenderer,
  type ContentBlockRenderContext,
  type RegisterContentBlockOptions,
  getContentBlockRegistryVersion,
  getRegisteredBlockEditorMeta,
  getRegisteredContentBlock,
  listRegisteredBlockEditorMetas,
  hasRegisteredContentBlock,
  isImmersiveContentBlock,
  listRegisteredContentBlocks,
  registerContentBlock,
  renderContentBlock,
  subscribeContentBlocks,
};
