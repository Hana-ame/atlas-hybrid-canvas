/**
 * @file contentBlockRegistry.tsx
 * @description 声明式 vars.contents 控件注册表统一入口（内部按 basic / controls / media / integrations 分片）。
 */
import type { ReactNode } from 'react';
import type { ContentLeafBlock } from '../core/types';
import { BASIC_BLOCK_RENDERERS } from './blocks/registry/basicBlocks';
import { CONTROL_BLOCK_RENDERERS } from './blocks/registry/controlBlocks';
import { MEDIA_BLOCK_RENDERERS } from './blocks/registry/mediaBlocks';
import { INTEGRATION_BLOCK_RENDERERS } from './blocks/registry/integrationBlocks';
import {
  IMMERSIVE_BLOCK_TYPES,
  type BlockRenderer,
  type ContentBlockRenderContext,
} from './blocks/registry/shared';

export { IMMERSIVE_BLOCK_TYPES, type ContentBlockRenderContext };

export const CONTENT_BLOCK_REGISTRY: {
  [K in ContentLeafBlock['type']]: BlockRenderer<Extract<ContentLeafBlock, { type: K }>>;
} = {
  ...BASIC_BLOCK_RENDERERS,
  ...MEDIA_BLOCK_RENDERERS,
  ...CONTROL_BLOCK_RENDERERS,
  ...INTEGRATION_BLOCK_RENDERERS,
};

const DYNAMIC_CONTENT_BLOCKS = new Map<string, BlockRenderer>();

/** 动态注册画布控件渲染器，返回注销函数（配合 Cordis ctx.effect 自动清理）。 */
export function registerContentBlock<T extends ContentLeafBlock = ContentLeafBlock>(
  type: string,
  renderer: BlockRenderer<T>
): () => void {
  const key = String(type || '').trim();
  if (!key) throw new Error('Content block type must be non-empty');
  const wrapped = renderer as BlockRenderer;
  DYNAMIC_CONTENT_BLOCKS.set(key, wrapped);
  return () => {
    if (DYNAMIC_CONTENT_BLOCKS.get(key) === wrapped) {
      DYNAMIC_CONTENT_BLOCKS.delete(key);
    }
  };
}

export function hasRegisteredContentBlock(type: string): boolean {
  return DYNAMIC_CONTENT_BLOCKS.has(type) || Object.prototype.hasOwnProperty.call(CONTENT_BLOCK_REGISTRY, type);
}

/** 统一分发声明式控件渲染（动态注册优先，未知类型静默跳过）。 */
export function renderContentBlock(block: ContentLeafBlock, ctx: ContentBlockRenderContext): ReactNode {
  if (!block || typeof block !== 'object') return null;
  const dynamicRenderer = DYNAMIC_CONTENT_BLOCKS.get(block.type);
  if (dynamicRenderer) return dynamicRenderer(block, ctx);
  const renderer = CONTENT_BLOCK_REGISTRY[block.type] as BlockRenderer | undefined;
  return renderer ? renderer(block, ctx) : null;
}
