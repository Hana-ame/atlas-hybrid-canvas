/**
 * @file src/core/editor/blockEditorMeta.ts
 * @description 声明式组件编辑元数据（纯无状态 Schema，位于 core 层）。
 * 统一提供 15 种内置块的中文名称、分组、默认构造器、摘要提取与可编辑字段描述，
 * 供检查器添加菜单与属性面板动态驱动，消灭硬编码 if/else。
 */
import type { AnyContentBlock } from '../types';

export type BlockEditorCategory = 'basic' | 'interactive' | 'media' | 'integration' | 'custom';

export const BLOCK_CATEGORY_LABELS: Record<BlockEditorCategory, string> = {
  basic: '基础',
  interactive: '交互',
  media: '媒体',
  integration: '集成',
  custom: '扩展',
};

export type BlockFieldControl = 'text' | 'textarea' | 'number' | 'boolean' | 'select' | 'code';

export interface BlockFieldOption {
  readonly value: string;
  readonly label: string;
}

export interface BlockFieldSpec {
  readonly key: string;
  readonly label: string;
  readonly control: BlockFieldControl;
  readonly placeholder?: string;
  readonly hint?: string;
  readonly rows?: number;
  readonly options?: readonly BlockFieldOption[];
  readonly step?: number;
  readonly min?: number;
  readonly max?: number;
}

export interface ContentBlockEditorMeta {
  readonly type: string;
  readonly label: string;
  readonly category: BlockEditorCategory;
  readonly fields: readonly BlockFieldSpec[];
  readonly createDefault: (stamp: string) => AnyContentBlock;
  readonly summarize?: (block: Record<string, unknown>) => string;
}

export const BUILTIN_BLOCK_EDITOR_METAS: readonly ContentBlockEditorMeta[] = [
  {
    type: 'text',
    label: '文字',
    category: 'basic',
    createDefault: () => ({ type: 'text', text: '新内容' }),
    summarize: (b) => String(b.text ?? '').trim().slice(0, 24) || '空文本',
    fields: [
      { key: 'text', label: '文本内容', control: 'textarea', rows: 3, placeholder: '输入内容，支持 {{var}} 模板' },
      {
        key: 'align',
        label: '对齐方式',
        control: 'select',
        options: [
          { value: 'left', label: '左对齐' },
          { value: 'center', label: '居中' },
          { value: 'right', label: '右对齐' },
        ],
      },
      { key: 'fontSize', label: '字号 (px)', control: 'number', min: 10, max: 36, step: 1, placeholder: '12' },
      { key: 'bold', label: '加粗', control: 'boolean' },
      { key: 'mono', label: '等宽字体', control: 'boolean' },
      { key: 'box', label: '边框底纹', control: 'boolean' },
    ],
  },
  {
    type: 'button',
    label: '按钮',
    category: 'basic',
    createDefault: (stamp) => ({
      type: 'button',
      id: `btn-${stamp}`,
      label: '新按钮',
      variant: 'primary',
      code: 'vars.clickedAt = lib.now();',
    }),
    summarize: (b) => String(b.label ?? '').trim() || '未命名按钮',
    fields: [
      { key: 'label', label: '按钮文字', control: 'text', placeholder: '按钮文字' },
      { key: 'id', label: '按钮 ID', control: 'text', placeholder: 'btn-xxx' },
      { key: 'disabled', label: '禁用状态', control: 'boolean' },
    ],
  },
  {
    type: 'input',
    label: '输入框',
    category: 'basic',
    createDefault: (stamp) => ({
      type: 'input',
      id: `input-${stamp}`,
      bind: `field_${stamp}`,
      placeholder: '请输入',
    }),
    summarize: (b) => String(b.bind || b.placeholder || '输入框'),
    fields: [
      { key: 'bind', label: '绑定变量名', control: 'text', placeholder: '例如 query / title', hint: '输入内容实时写入节点变量 vars[bind]' },
      { key: 'placeholder', label: '输入提示文字', control: 'text', placeholder: '请输入' },
      { key: 'maxLength', label: '最大长度', control: 'number', min: 1, step: 1 },
      { key: 'mono', label: '等宽字体', control: 'boolean' },
      { key: 'readOnly', label: '只读', control: 'boolean' },
      { key: 'disabled', label: '禁用', control: 'boolean' },
    ],
  },
  {
    type: 'textarea',
    label: '多行输入',
    category: 'basic',
    createDefault: (stamp) => ({
      type: 'textarea',
      id: `textarea-${stamp}`,
      bind: `note_${stamp}`,
      placeholder: '请输入多行内容',
      rows: 3,
      autoGrow: true,
    }),
    summarize: (b) => String(b.bind || b.placeholder || '多行输入'),
    fields: [
      { key: 'bind', label: '绑定变量名', control: 'text', placeholder: '例如 comment / body' },
      { key: 'placeholder', label: '输入提示文字', control: 'text', placeholder: '请输入多行内容' },
      { key: 'rows', label: '默认行数', control: 'number', min: 1, max: 30, step: 1 },
      { key: 'autoGrow', label: '自动增高', control: 'boolean' },
      { key: 'mono', label: '等宽字体', control: 'boolean' },
      { key: 'readOnly', label: '只读', control: 'boolean' },
    ],
  },
  {
    type: 'slider',
    label: '拖动条',
    category: 'interactive',
    createDefault: (stamp) => ({
      type: 'slider',
      id: `slider-${stamp}`,
      bind: `value_${stamp}`,
      label: '数值',
      min: 0,
      max: 100,
      step: 1,
      value: 50,
      showValue: true,
    }),
    summarize: (b) => String(b.label || b.bind || '拖动条'),
    fields: [
      { key: 'label', label: '标签', control: 'text', placeholder: '例如 温度 / 权重' },
      { key: 'bind', label: '绑定变量名', control: 'text', placeholder: '例如 limit' },
      { key: 'min', label: '最小值', control: 'number', step: 1 },
      { key: 'max', label: '最大值', control: 'number', step: 1 },
      { key: 'step', label: '步长', control: 'number', step: 0.1 },
      { key: 'unit', label: '单位', control: 'text', placeholder: '例如 % / ms' },
      { key: 'showValue', label: '显示当前数值', control: 'boolean' },
    ],
  },
  {
    type: 'pad2d',
    label: '二维面板',
    category: 'interactive',
    createDefault: (stamp) => ({
      type: 'pad2d',
      id: `pad2d-${stamp}`,
      label: '二维控制',
      bindX: `x_${stamp}`,
      bindY: `y_${stamp}`,
      minX: 0,
      maxX: 100,
      minY: 0,
      maxY: 100,
    }),
    summarize: (b) => String(b.label || `${b.bindX ?? 'x'}, ${b.bindY ?? 'y'}`),
    fields: [
      { key: 'label', label: '面板标题', control: 'text' },
      { key: 'bindX', label: 'X 绑定变量', control: 'text' },
      { key: 'bindY', label: 'Y 绑定变量', control: 'text' },
      { key: 'minX', label: 'X 最小值', control: 'number' },
      { key: 'maxX', label: 'X 最大值', control: 'number' },
      { key: 'minY', label: 'Y 最小值', control: 'number' },
      { key: 'maxY', label: 'Y 最大值', control: 'number' },
      { key: 'height', label: '高度 (px)', control: 'number', min: 80, max: 400 },
    ],
  },
  {
    type: 'image_button',
    label: '图像按钮',
    category: 'interactive',
    createDefault: (stamp) => ({
      type: 'image_button',
      id: `imgbtn-${stamp}`,
      bind: `toggle_${stamp}`,
      label: '开关',
      toggle: true,
      showStateBadge: true,
    }),
    summarize: (b) => String(b.label || b.bind || '图像按钮'),
    fields: [
      { key: 'label', label: '按钮标签', control: 'text' },
      { key: 'bind', label: '绑定变量名', control: 'text' },
      { key: 'toggle', label: '切换开关模式', control: 'boolean' },
      { key: 'offImage', label: '关闭态图片 URL', control: 'text', placeholder: 'https://...' },
      { key: 'onImage', label: '开启态图片 URL', control: 'text', placeholder: 'https://...' },
      { key: 'showStateBadge', label: '显示状态徽标', control: 'boolean' },
    ],
  },
  {
    type: 'image',
    label: '图片',
    category: 'media',
    createDefault: (stamp) => ({
      type: 'image',
      id: `img-${stamp}`,
      url: '',
      caption: '',
      fit: 'contain',
    }),
    summarize: (b) => String(b.caption || b.url || '未设置图片').slice(0, 24),
    fields: [
      { key: 'url', label: '图片地址', control: 'text', placeholder: 'https://... 或 s3 代理路径' },
      { key: 'caption', label: '图片说明', control: 'text', placeholder: '可选图注' },
      {
        key: 'fit',
        label: '填充方式',
        control: 'select',
        options: [
          { value: 'contain', label: '完整包含 (contain)' },
          { value: 'cover', label: '铺满裁剪 (cover)' },
        ],
      },
      { key: 'bindUrl', label: '绑定 URL 变量', control: 'text', placeholder: '可选：vars 键名' },
    ],
  },
  {
    type: 'video',
    label: '视频',
    category: 'media',
    createDefault: (stamp) => ({
      type: 'video',
      id: `video-${stamp}`,
      url: '',
      loop: false,
      muted: true,
    }),
    summarize: (b) => String(b.url || '未设置视频').slice(0, 24),
    fields: [
      { key: 'url', label: '视频地址', control: 'text', placeholder: 'https://...' },
      { key: 'poster', label: '封面图地址', control: 'text', placeholder: '可选封面 URL' },
      { key: 'loop', label: '循环播放', control: 'boolean' },
      { key: 'muted', label: '默认静音', control: 'boolean' },
      { key: 'bindUrl', label: '绑定 URL 变量', control: 'text' },
    ],
  },
  {
    type: 'pdf',
    label: '文档',
    category: 'media',
    createDefault: (stamp) => ({
      type: 'pdf',
      id: `pdf-${stamp}`,
      url: '',
      page: 1,
      height: 360,
    }),
    summarize: (b) => String(b.url || '未设置 PDF').slice(0, 24),
    fields: [
      { key: 'url', label: 'PDF 地址', control: 'text', placeholder: 'https://...' },
      { key: 'page', label: '初始页码', control: 'number', min: 1, step: 1 },
      { key: 'height', label: '视图高度 (px)', control: 'number', min: 160, max: 900, step: 20 },
      { key: 'useProxy', label: '通过后端代理加载', control: 'boolean' },
    ],
  },
  {
    type: 'api_poller',
    label: '接口轮询',
    category: 'integration',
    createDefault: (stamp) => ({
      type: 'api_poller',
      id: `poller-${stamp}`,
      url: '/api/health',
      method: 'GET',
      intervalSec: 30,
      useProxy: true,
      enabled: false,
    }),
    summarize: (b) => (b.url ? `${String(b.method || 'GET')} ${String(b.url)}` : `接口轮询 · ${String(b.method || 'GET')}`).trim().slice(0, 24),
    fields: [
      { key: 'url', label: '请求地址', control: 'text', placeholder: 'https://... 或 /api/...' },
      {
        key: 'method',
        label: '请求方法',
        control: 'select',
        options: [
          { value: 'GET', label: 'GET' },
          { value: 'POST', label: 'POST' },
        ],
      },
      { key: 'intervalSec', label: '轮询间隔 (秒)', control: 'number', min: 1, max: 3600, step: 1 },
      { key: 'jsonPath', label: 'JSON 提取路径', control: 'text', placeholder: '例如 data.status' },
      { key: 'useProxy', label: '通过后端代理', control: 'boolean' },
      { key: 'enabled', label: '启用轮询', control: 'boolean' },
    ],
  },
  {
    type: 'mailbox',
    label: '信箱',
    category: 'integration',
    createDefault: (stamp) => ({
      type: 'mailbox',
      id: `mailbox-${stamp}`,
      bindBox: 'mailboxBox',
      bindOutput: 'mailboxOutput',
      pollIntervalMs: 5000,
    }),
    summarize: (b) => String(b.bindBox || '信箱'),
    fields: [
      { key: 'bindBox', label: '信箱名变量', control: 'text', placeholder: 'mailboxBox' },
      { key: 'bindIncoming', label: '收件变量', control: 'text' },
      { key: 'bindOutput', label: '输出变量', control: 'text' },
      { key: 'pollIntervalMs', label: '轮询间隔 (ms)', control: 'number', min: 1000, step: 500 },
    ],
  },
  {
    type: 'pi_agent',
    label: '智能助手',
    category: 'integration',
    createDefault: (stamp) => ({
      type: 'pi_agent',
      id: `pi-${stamp}`,
      baseUrl: '',
      promptTemplate: '',
    }),
    summarize: (b) => String(b.model || b.baseUrl || 'pi-runner 同源').slice(0, 24),
    fields: [
      { key: 'baseUrl', label: 'pi-runner 地址', control: 'text', placeholder: '留空默认同源 /pi/*' },
      { key: 'provider', label: '模型提供商', control: 'text', placeholder: '可选' },
      { key: 'model', label: '模型名称', control: 'text', placeholder: '可选' },
      { key: 'toolProfile', label: '工具档位', control: 'text', placeholder: '可选' },
      { key: 'promptTemplate', label: '提示词模板', control: 'textarea', rows: 3, placeholder: '可选系统提示词' },
      { key: 'publicEnabled', label: '允许公开触发', control: 'boolean' },
    ],
  },
  {
    type: 'git_gateway',
    label: '代码仓库',
    category: 'integration',
    createDefault: (stamp) => ({
      type: 'git_gateway',
      id: `git-${stamp}`,
      baseUrl: '',
      selectedRepo: '',
      activeTab: 'prs',
      autoRefreshSec: 60,
    }),
    summarize: (b) => String(b.selectedRepo || 'git-gateway').slice(0, 24),
    fields: [
      { key: 'baseUrl', label: 'git-gateway 地址', control: 'text', placeholder: '留空默认同源代理' },
      { key: 'selectedRepo', label: '仓库名', control: 'text', placeholder: 'owner/repo' },
      {
        key: 'activeTab',
        label: '默认视图',
        control: 'select',
        options: [
          { value: 'prs', label: 'Pull Requests' },
          { value: 'todo', label: 'TODO 清单' },
        ],
      },
      { key: 'autoRefreshSec', label: '自动刷新 (秒)', control: 'number', min: 0, max: 3600, step: 10 },
    ],
  },
  {
    type: 'plugin',
    label: '扩展控件',
    category: 'integration',
    createDefault: (stamp) => ({
      type: 'plugin',
      id: `plugin-${stamp}`,
      pluginId: `custom-${stamp}`,
      title: '扩展控件',
      entryUrl: '',
    }),
    summarize: (b) => String(b.title || b.pluginId || '扩展控件').slice(0, 24),
    fields: [
      { key: 'title', label: '显示标题', control: 'text' },
      { key: 'pluginId', label: '插件 ID', control: 'text' },
      { key: 'entryUrl', label: 'ESM 入口地址', control: 'text', placeholder: 'https://...' },
      { key: 'baseUrl', label: '接口前缀', control: 'text' },
      { key: 'apiPath', label: 'API 路径', control: 'text' },
    ],
  },
];

const BUILTIN_META_MAP = new Map<string, ContentBlockEditorMeta>(
  BUILTIN_BLOCK_EDITOR_METAS.map((m) => [m.type, m])
);

export function getBuiltinBlockEditorMeta(type: string): ContentBlockEditorMeta | undefined {
  return BUILTIN_META_MAP.get(type);
}

export function getBlockDisplayLabel(type: string, customMeta?: ContentBlockEditorMeta): string {
  return customMeta?.label ?? BUILTIN_META_MAP.get(type)?.label ?? type;
}

export function summarizeBlock(block: Record<string, unknown>, meta?: ContentBlockEditorMeta): string {
  const resolved = meta ?? BUILTIN_META_MAP.get(String(block.type ?? ''));
  if (resolved?.summarize) return resolved.summarize(block);
  const label = typeof block.label === 'string' && block.label.trim() ? block.label.trim() : '';
  const text = typeof block.text === 'string' && block.text.trim() ? block.text.trim() : '';
  const title = typeof block.title === 'string' && block.title.trim() ? block.title.trim() : '';
  return (label || title || text || String(block.id ?? block.type ?? '组件')).slice(0, 24);
}
