/**
 * @file src/plugins/cordisControls.ts
 * @description 将 Atlas Canvas 全部 15 种内置控件（基础 / 交互 / 媒体 / 集成）全部封装为标准 Cordis 插件，
 * 并提供 `defineCordisControlPlugin` 工厂供用户和房间蓝图用同一套 Cordis 范式拼装自定义 UI 控件。
 */
import type { ReactNode } from 'react';
import type { ContentCustomBlock } from '../../core/types';
import { BASIC_BLOCK_RENDERERS } from './controls/basicControls';
import { CONTROL_BLOCK_RENDERERS } from './controls/interactiveControls';
import { MEDIA_BLOCK_RENDERERS } from './controls/mediaControls';
import { INTEGRATION_BLOCK_RENDERERS } from './controls/integrationControls';
import type { BlockRenderer, ContentBlockRenderContext } from '../blocks/blockContext';
import type { RegisterContentBlockOptions } from '../contentBlockStore';
import type { CordisContext, CordisPluginObject, Disposer } from '../../core/cordis/cordisPlugin';
import { registerControlContract, type ControlBlockExecutor, type ControlBlockValidator } from '../../core/runtime/controlContractRegistry';

export type CordisControlCategory = 'basic' | 'interactive' | 'media' | 'integration' | 'custom';

export interface CordisControlMeta {
  readonly pluginName: string;
  readonly blockType: string;
  readonly displayName: string;
  readonly category: CordisControlCategory;
  readonly immersive: boolean;
  readonly description?: string;
}

export interface DefineCordisControlOptions<T extends { type: string } = ContentCustomBlock> {
  /** Cordis 插件名，例如 `control:text` 或 `custom:gongwen-form` */
  readonly name: string;
  /** 对应的 `vars.contents` block.type，例如 `text` 或 `gongwen_form` */
  readonly blockType: string;
  readonly displayName?: string;
  readonly category?: CordisControlCategory;
  /** 单块展示时是否启用全铺沉浸式布局（默认 false） */
  readonly immersive?: boolean;
  readonly description?: string;
  /** 可选控件数据安全校验器（自动注册到 controlContractRegistry，供 agentOps 与房间级校验复用） */
  readonly validate?: ControlBlockValidator;
  /** 可选服务端/后台执行器（同步注册到 controlContractRegistry，供 Node Headless Peer 调度） */
  readonly execute?: ControlBlockExecutor;
  /** 控件渲染函数 `(block, ctx) => ReactNode` */
  readonly render: (block: T, ctx: ContentBlockRenderContext) => ReactNode;
}

export interface CordisControlPluginConfig {
  /** 允许在房间配置里注入替代渲染器以覆盖默认 UI */
  readonly renderer?: BlockRenderer;
  readonly immersive?: boolean;
  readonly [key: string]: unknown;
}

/**
 * 标准 Cordis 控件插件工厂：
 * - 依赖注入 `canvas.registerContentBlock`；
 * - 挂载时注册该控件渲染器与 `immersive` 布局属性，并在当前 Cordis 作用域内提供 `control.meta.<blockType>` 元数据；
 * - 卸载或切房时通过 `ctx.effect` 自动 LIFO 弹出并恢复父级控件。
 */
export function defineCordisControlPlugin<T extends { type: string } = ContentCustomBlock>(
  options: DefineCordisControlOptions<T>
): CordisPluginObject<CordisControlPluginConfig> {
  const meta: CordisControlMeta = {
    pluginName: options.name,
    blockType: options.blockType,
    displayName: options.displayName || options.blockType,
    category: options.category || 'custom',
    immersive: Boolean(options.immersive),
    description: options.description,
  };

  return {
    name: options.name,
    inject: ['canvas.registerContentBlock'],
    apply(ctx: CordisContext, config: CordisControlPluginConfig = {}) {
      const registerBlock = ctx.inject<
        (type: string, renderer: unknown, opts?: RegisterContentBlockOptions) => Disposer
      >('canvas.registerContentBlock')!;
      const roomPath = ctx.inject<string>('canvas.roomPath') || 'root';
      const immersive = config.immersive !== undefined ? Boolean(config.immersive) : meta.immersive;
      ctx.provide(`control.meta.${meta.blockType}`, {
        ...meta,
        immersive,
        roomPath,
        config,
      });
      const activeRenderer = (config.renderer ?? options.render) as BlockRenderer;
      const unregister = registerBlock(meta.blockType, activeRenderer, { immersive });
      ctx.effect(unregister);
      if (options.validate || options.execute || meta.category === 'custom') {
        const unregisterContract = registerControlContract(meta.blockType, {
          validate: options.validate,
          execute: options.execute,
          description: meta.description,
        });
        ctx.effect(unregisterContract);
      }
    },
  };
}

// ============================================================================
// 1. 基础控件组（4 个）：text / button / input / textarea
// ============================================================================
export const textControlPlugin = defineCordisControlPlugin({
  name: 'control:text',
  blockType: 'text',
  displayName: 'Text Block',
  category: 'basic',
  description: '声明式文本与等宽代码框控件',
  render: BASIC_BLOCK_RENDERERS.text,
});

export const buttonControlPlugin = defineCordisControlPlugin({
  name: 'control:button',
  blockType: 'button',
  displayName: 'Button Block',
  category: 'basic',
  description: '可触发节点事件与状态加载的按钮控件',
  render: BASIC_BLOCK_RENDERERS.button,
});

export const inputControlPlugin = defineCordisControlPlugin({
  name: 'control:input',
  blockType: 'input',
  displayName: 'Input Block',
  category: 'basic',
  description: '单行变量绑定输入框控件',
  render: BASIC_BLOCK_RENDERERS.input,
});

export const textareaControlPlugin = defineCordisControlPlugin({
  name: 'control:textarea',
  blockType: 'textarea',
  displayName: 'Textarea Block',
  category: 'basic',
  description: '自适应高度多行文本框控件',
  render: BASIC_BLOCK_RENDERERS.textarea,
});

export const basicControlsPackPlugin: CordisPluginObject = {
  name: 'controls:basic',
  inject: ['canvas.registerContentBlock'],
  apply(ctx) {
    ctx.plugin(textControlPlugin);
    ctx.plugin(buttonControlPlugin);
    ctx.plugin(inputControlPlugin);
    ctx.plugin(textareaControlPlugin);
  },
};

// ============================================================================
// 2. 交互控件组（3 个）：slider / pad2d / image_button
// ============================================================================
export const sliderControlPlugin = defineCordisControlPlugin({
  name: 'control:slider',
  blockType: 'slider',
  displayName: 'Slider Control',
  category: 'interactive',
  description: '实时数值滑块控件',
  render: CONTROL_BLOCK_RENDERERS.slider,
});

export const pad2dControlPlugin = defineCordisControlPlugin({
  name: 'control:pad2d',
  blockType: 'pad2d',
  displayName: '2D Pad Control',
  category: 'interactive',
  description: '二维坐标触控板控件',
  render: CONTROL_BLOCK_RENDERERS.pad2d,
});

export const imageButtonControlPlugin = defineCordisControlPlugin({
  name: 'control:image_button',
  blockType: 'image_button',
  displayName: 'Image Button',
  category: 'interactive',
  description: '四态图片切换/触发按钮控件',
  render: CONTROL_BLOCK_RENDERERS.image_button,
});

export const interactiveControlsPackPlugin: CordisPluginObject = {
  name: 'controls:interactive',
  inject: ['canvas.registerContentBlock'],
  apply(ctx) {
    ctx.plugin(sliderControlPlugin);
    ctx.plugin(pad2dControlPlugin);
    ctx.plugin(imageButtonControlPlugin);
  },
};

// ============================================================================
// 3. 媒体控件组（3 个）：pdf / image / video（声明式 immersive: true）
// ============================================================================
export const pdfControlPlugin = defineCordisControlPlugin({
  name: 'control:pdf',
  blockType: 'pdf',
  displayName: 'PDF Viewer',
  category: 'media',
  immersive: true,
  description: '内嵌 PDF 分页阅读与代理加载控件',
  render: MEDIA_BLOCK_RENDERERS.pdf,
});

export const imageControlPlugin = defineCordisControlPlugin({
  name: 'control:image',
  blockType: 'image',
  displayName: 'Image Block',
  category: 'media',
  immersive: true,
  description: '图片展示与适配模式切换控件',
  render: MEDIA_BLOCK_RENDERERS.image,
});

export const videoControlPlugin = defineCordisControlPlugin({
  name: 'control:video',
  blockType: 'video',
  displayName: 'Video Block',
  category: 'media',
  immersive: true,
  description: '视频播放、循环与静音控制控件',
  render: MEDIA_BLOCK_RENDERERS.video,
});

export const mediaControlsPackPlugin: CordisPluginObject = {
  name: 'controls:media',
  inject: ['canvas.registerContentBlock'],
  apply(ctx) {
    ctx.plugin(pdfControlPlugin);
    ctx.plugin(imageControlPlugin);
    ctx.plugin(videoControlPlugin);
  },
};

// ============================================================================
// 4. 集成业务控件组（5 个）：api_poller / pi_agent / git_gateway / plugin / mailbox
// ============================================================================
export const apiPollerControlPlugin = defineCordisControlPlugin({
  name: 'control:api_poller',
  blockType: 'api_poller',
  displayName: 'API Poller',
  category: 'integration',
  description: '定时轮询外部 HTTP/JSON 接口控件',
  render: INTEGRATION_BLOCK_RENDERERS.api_poller,
});

export const piAgentControlPlugin = defineCordisControlPlugin({
  name: 'control:pi_agent',
  blockType: 'pi_agent',
  displayName: 'Pi Agent',
  category: 'integration',
  description: 'Pi Coding Agent 交互与流式输出控件',
  render: INTEGRATION_BLOCK_RENDERERS.pi_agent,
});

export const gitGatewayControlPlugin = defineCordisControlPlugin({
  name: 'control:git_gateway',
  blockType: 'git_gateway',
  displayName: 'Git Gateway',
  category: 'integration',
  description: 'Git Gateway PR/CI 巡检与待办看板控件',
  render: INTEGRATION_BLOCK_RENDERERS.git_gateway,
});

export const esmPluginControlPlugin = defineCordisControlPlugin({
  name: 'control:plugin',
  blockType: 'plugin',
  displayName: 'ESM Plugin Block',
  category: 'integration',
  description: '外部同源 ESM 微前端控件容器',
  render: INTEGRATION_BLOCK_RENDERERS.plugin,
});

export const mailboxControlPlugin = defineCordisControlPlugin({
  name: 'control:mailbox',
  blockType: 'mailbox',
  displayName: 'Mailbox Block',
  category: 'integration',
  description: '节点异步收发信箱控件',
  render: INTEGRATION_BLOCK_RENDERERS.mailbox,
});

export const integrationControlsPackPlugin: CordisPluginObject = {
  name: 'controls:integrations',
  inject: ['canvas.registerContentBlock'],
  apply(ctx) {
    ctx.plugin(apiPollerControlPlugin);
    ctx.plugin(piAgentControlPlugin);
    ctx.plugin(gitGatewayControlPlugin);
    ctx.plugin(esmPluginControlPlugin);
    ctx.plugin(mailboxControlPlugin);
  },
};

/** 全部 15 个单控件 Cordis 插件清单（支持按需组合或房间级按名启用/覆盖）。 */
export const ALL_INDIVIDUAL_CONTROL_PLUGINS: readonly CordisPluginObject<CordisControlPluginConfig>[] = [
  textControlPlugin,
  buttonControlPlugin,
  inputControlPlugin,
  textareaControlPlugin,
  sliderControlPlugin,
  pad2dControlPlugin,
  imageButtonControlPlugin,
  pdfControlPlugin,
  imageControlPlugin,
  videoControlPlugin,
  apiPollerControlPlugin,
  piAgentControlPlugin,
  gitGatewayControlPlugin,
  esmPluginControlPlugin,
  mailboxControlPlugin,
];

/** 全部 4 个控件组 Cordis 插件清单。 */
export const ALL_CONTROL_PACK_PLUGINS: readonly CordisPluginObject[] = [
  basicControlsPackPlugin,
  interactiveControlsPackPlugin,
  mediaControlsPackPlugin,
  integrationControlsPackPlugin,
];

/** 组合全部 15 个内置控件的根级 Cordis 插件。 */
export const allBuiltinControlsPlugin: CordisPluginObject = {
  name: 'controls:all',
  inject: ['canvas.registerContentBlock'],
  apply(ctx) {
    ctx.plugin(basicControlsPackPlugin);
    ctx.plugin(interactiveControlsPackPlugin);
    ctx.plugin(mediaControlsPackPlugin);
    ctx.plugin(integrationControlsPackPlugin);
  },
};
