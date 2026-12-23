import React, { useState } from 'react';
import {
  defineCardBlockPlugin,
  type BlockEditorRenderCtx,
  type BlockPreviewRenderCtx,
  type CordisPluginObject,
} from '../core/cordis';
import { BUTTON_VARIANTS, FN_CATALOG, uid } from '../core/presets';
import type {
  ApiPollerBlock,
  ButtonBlock,
  GitGatewayBlock,
  ImageBlock,
  ImageButtonBlock,
  InputBlock,
  Pad2DBlock,
  PdfBlock,
  PiAgentBlock,
  SliderBlock,
  TextBlock,
  VideoBlock,
} from '../core/types';

const wrap = (isSelected: boolean) =>
  `cursor-pointer transition-all rounded-md ${
    isSelected ? 'ring-2 ring-blue-500 ring-offset-1' : 'hover:ring-1 hover:ring-blue-300'
  }`;

const CheckIcon: React.FC<{ color: string }> = ({ color }) => (
  <svg
    viewBox="0 0 12 12"
    className="h-3 w-3"
    fill="none"
    stroke={color}
    strokeWidth={2.2}
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M2.5 6.2 4.8 8.5 9.5 3.6" />
  </svg>
);

const ButtonEditorFields: React.FC<{ block: ButtonBlock; ctx: BlockEditorRenderCtx }> = ({
  block,
  ctx,
}) => {
  const [fnOpen, setFnOpen] = useState(false);
  const useFn = Boolean(block.fnPath && block.fnPath.trim());
  const q = (block.fnPath || '').trim().toLowerCase();
  const matches = FN_CATALOG.filter((p) => !q || p.toLowerCase().includes(q));

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-1.5">
        <input
          type="text"
          value={block.label}
          placeholder="按钮文字"
          onChange={(e) => ctx.onPatch({ label: e.target.value })}
          className="min-w-0 flex-1 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs outline-none focus:border-blue-500"
        />
        <div className="inline-flex items-center gap-1">
          {BUTTON_VARIANTS.map((v) => (
            <button
              key={v.value}
              type="button"
              onClick={() => ctx.onPatch({ variant: v.value })}
              style={{ background: v.swatch }}
              className={`inline-flex h-5 w-5 items-center justify-center rounded-full ring-1 ring-inset transition-transform hover:scale-105 ${
                v.isLight ? 'ring-slate-300' : 'ring-black/10'
              }`}
            >
              {block.variant === v.value && (
                <CheckIcon color={v.isLight ? '#334155' : '#ffffff'} />
              )}
            </button>
          ))}
        </div>
        <div className="inline-flex overflow-hidden rounded-md border border-slate-300 text-[10px] font-medium">
          <button
            type="button"
            onClick={() => ctx.onPatch({ fnPath: undefined })}
            className={`px-2 py-1 ${!useFn ? 'bg-blue-600 text-white' : 'bg-white text-slate-600'}`}
          >
            代码
          </button>
          <button
            type="button"
            onClick={() => {
              ctx.onPatch({ fnPath: block.fnPath || '/fn/' });
              setFnOpen(true);
            }}
            className={`border-l border-slate-300 px-2 py-1 ${
              useFn ? 'bg-blue-600 text-white' : 'bg-white text-slate-600'
            }`}
          >
            /fn
          </button>
        </div>
      </div>

      {useFn ? (
        <div className="relative">
          <input
            type="text"
            value={block.fnPath || ''}
            placeholder="/fn/..."
            onFocus={() => setFnOpen(true)}
            onBlur={() => setTimeout(() => setFnOpen(false), 120)}
            onChange={(e) => {
              ctx.onPatch({ fnPath: e.target.value });
              setFnOpen(true);
            }}
            className="w-full rounded-md border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-[11px] outline-none focus:border-blue-500"
          />
          {fnOpen && matches.length > 0 && (
            <div className="absolute left-0 right-0 top-full z-20 mt-1 max-h-40 overflow-y-auto rounded-md border border-slate-200 bg-white py-1 shadow-lg">
              {matches.map((path) => (
                <button
                  key={path}
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    ctx.onPatch({ fnPath: path });
                    setFnOpen(false);
                  }}
                  className="block w-full px-2.5 py-1 text-left font-mono text-[11px] text-slate-700 hover:bg-blue-50 hover:text-blue-700"
                >
                  {path}
                </button>
              ))}
            </div>
          )}
        </div>
      ) : (
        <textarea
          rows={3}
          value={block.code || ''}
          spellCheck={false}
          placeholder="vars.status = 'done';"
          onChange={(e) => ctx.onPatch({ code: e.target.value })}
          className="w-full resize-y rounded-md border border-slate-200 bg-slate-900 px-2.5 py-2 font-mono text-[11px] text-emerald-300 outline-none focus:border-blue-500"
        />
      )}
    </div>
  );
};

export const BUILTIN_BLOCK_PLUGINS: CordisPluginObject[] = [
  defineCardBlockPlugin<TextBlock>({
    name: 'card-block:text',
    blockType: 'text',
    displayName: '文字',
    category: 'basic',
    createDefault: () => ({ type: 'text', id: uid('txt'), text: '新文本内容' }),
    summarize: (b) => (b.text || '空文本').slice(0, 18),
    renderPreview: (b, ctx) => (
      <div
        onClick={ctx.onSelect}
        className={`${wrap(ctx.isSelected)} px-1 py-0.5 text-xs leading-relaxed text-slate-700`}
      >
        {b.text}
      </div>
    ),
    renderEditor: (b, ctx) => (
      <textarea
        rows={3}
        value={b.text}
        placeholder="文本内容"
        onChange={(e) => ctx.onPatch({ text: e.target.value })}
        className="w-full resize-y rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 outline-none focus:border-blue-500"
      />
    ),
  }),

  defineCardBlockPlugin<InputBlock>({
    name: 'card-block:input',
    blockType: 'input',
    displayName: '输入框',
    category: 'interactive',
    createDefault: () => ({
      type: 'input',
      id: uid('inp'),
      bind: `field_${uid('v').slice(-4)}`,
      placeholder: '输入内容',
    }),
    summarize: (b) => b.bind || b.placeholder || '输入框',
    renderPreview: (b, ctx) => (
      <div onClick={ctx.onSelect} className={wrap(ctx.isSelected)}>
        <input
          type="text"
          value={String(ctx.card.vars[b.bind] ?? '')}
          placeholder={b.placeholder || ''}
          onChange={(e) => ctx.onVarChange(b.bind, e.target.value)}
          className="w-full rounded-md border border-slate-200 bg-slate-50/70 px-2.5 py-1.5 text-xs text-slate-800 outline-none focus:border-blue-500 focus:bg-white"
        />
      </div>
    ),
    renderEditor: (b, ctx) => (
      <div className="grid grid-cols-2 gap-1.5">
        <input
          type="text"
          value={b.bind}
          placeholder="绑定变量名"
          onChange={(e) => ctx.onPatch({ bind: e.target.value })}
          className="rounded-md border border-slate-200 bg-white px-2 py-1.5 font-mono text-[11px] outline-none focus:border-blue-500"
        />
        <input
          type="text"
          value={b.placeholder || ''}
          placeholder="占位提示"
          onChange={(e) => ctx.onPatch({ placeholder: e.target.value })}
          className="rounded-md border border-slate-200 bg-white px-2 py-1.5 text-[11px] outline-none focus:border-blue-500"
        />
      </div>
    ),
  }),

  defineCardBlockPlugin<SliderBlock>({
    name: 'card-block:slider',
    blockType: 'slider',
    displayName: '拖动条',
    category: 'interactive',
    createDefault: () => ({
      type: 'slider',
      id: uid('sld'),
      bind: 'ratio',
      label: '权重',
      min: 0,
      max: 100,
      step: 1,
      unit: '%',
    }),
    summarize: (b) => b.label || b.bind || '拖动条',
    renderPreview: (b, ctx) => {
      const raw = ctx.card.vars[b.bind];
      const val = typeof raw === 'number' ? raw : Number(raw ?? b.min ?? 0);
      const stepVal = Number(b.step) > 0 ? b.step : 1;
      return (
        <div onClick={ctx.onSelect} className={`${wrap(ctx.isSelected)} space-y-1 px-1 py-0.5`}>
          <div className="flex items-center justify-between text-[11px] text-slate-600">
            <span>{b.label || b.bind || '数值'}</span>
            <span className="font-mono font-medium text-slate-900">
              {val}
              {b.unit || ''}
            </span>
          </div>
          <input
            type="range"
            min={b.min ?? 0}
            max={b.max ?? 100}
            step={stepVal}
            value={Number.isFinite(val) ? val : 0}
            onChange={(e) => ctx.onVarChange(b.bind, Number(e.target.value))}
            className="h-1.5 w-full cursor-pointer rounded-lg accent-blue-600"
          />
        </div>
      );
    },
    renderEditor: (b, ctx) => (
      <div className="space-y-1.5">
        <div className="grid grid-cols-2 gap-1.5">
          <input
            type="text"
            value={b.label || ''}
            placeholder="标题"
            onChange={(e) => ctx.onPatch({ label: e.target.value })}
            className="rounded-md border border-slate-200 bg-white px-2 py-1.5 text-[11px] outline-none focus:border-blue-500"
          />
          <input
            type="text"
            value={b.bind}
            placeholder="绑定变量"
            onChange={(e) => ctx.onPatch({ bind: e.target.value })}
            className="rounded-md border border-slate-200 bg-white px-2 py-1.5 font-mono text-[11px] outline-none focus:border-blue-500"
          />
        </div>
        <div className="grid grid-cols-4 gap-1.5">
          <input
            type="number"
            step="any"
            value={b.min}
            placeholder="min"
            onChange={(e) => ctx.onPatch({ min: Number(e.target.value) })}
            className="min-w-0 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] outline-none focus:border-blue-500"
          />
          <input
            type="number"
            step="any"
            value={b.max}
            placeholder="max"
            onChange={(e) => ctx.onPatch({ max: Number(e.target.value) })}
            className="min-w-0 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] outline-none focus:border-blue-500"
          />
          <input
            type="number"
            step="any"
            min={0}
            value={b.step}
            placeholder="步长"
            onChange={(e) => ctx.onPatch({ step: Number(e.target.value) })}
            className="min-w-0 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] outline-none focus:border-blue-500"
          />
          <input
            type="text"
            value={b.unit || ''}
            placeholder="单位"
            onChange={(e) => ctx.onPatch({ unit: e.target.value })}
            className="min-w-0 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] outline-none focus:border-blue-500"
          />
        </div>
      </div>
    ),
  }),

  defineCardBlockPlugin<ButtonBlock>({
    name: 'card-block:button',
    blockType: 'button',
    displayName: '按钮',
    category: 'interactive',
    createDefault: () => ({
      type: 'button',
      id: uid('btn'),
      label: '新按钮',
      variant: 'primary',
      fnPath: '/fn/canvas/form-trigger',
      code: '',
    }),
    summarize: (b) => b.label || '按钮',
    renderPreview: (b, ctx: BlockPreviewRenderCtx) => {
      const v = BUTTON_VARIANTS.find((x) => x.value === b.variant) || BUTTON_VARIANTS[0];
      const useFn = Boolean(b.fnPath && b.fnPath.trim());
      return (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            ctx.onSelect();
            ctx.onDispatch(
              useFn
                ? {
                    cardId: ctx.card.id,
                    target: 'fn',
                    action: b.fnPath!.trim(),
                    payload: { buttonId: b.id, label: b.label },
                  }
                : {
                    cardId: ctx.card.id,
                    target: 'card',
                    action: 'button.code',
                    payload: {
                      buttonId: b.id,
                      code: b.code || '',
                      varsPatch: { lastClicked: b.label },
                      message: `已触发「${b.label}」`,
                    },
                  }
            );
          }}
          className={`${wrap(ctx.isSelected)} ${v.cls} w-full px-3 py-1.5 text-xs font-medium`}
        >
          {b.label || '按钮'}
        </button>
      );
    },
    renderEditor: (b, ctx) => <ButtonEditorFields block={b} ctx={ctx} />,
  }),

  defineCardBlockPlugin<ImageBlock>({
    name: 'card-block:image',
    blockType: 'image',
    displayName: '图片',
    category: 'media',
    createDefault: () => ({ type: 'image', id: uid('img'), src: '', alt: '图片' }),
    summarize: (b) => b.alt || b.src || '图片',
    renderPreview: (b, ctx) => (
      <div
        onClick={ctx.onSelect}
        className={`${wrap(ctx.isSelected)} overflow-hidden border border-slate-200 bg-slate-50`}
      >
        {b.src ? (
          <img src={b.src} alt={b.alt || ''} className="max-h-48 w-full object-cover" />
        ) : (
          <div className="flex h-24 items-center justify-center text-[11px] text-slate-400">
            暂无图片 URL（可通过 assistant / s3 上传）
          </div>
        )}
      </div>
    ),
    renderEditor: (b, ctx) => (
      <div className="grid grid-cols-2 gap-1.5">
        <input
          type="text"
          value={b.src}
          placeholder="图片 URL / s3 路径"
          onChange={(e) => ctx.onPatch({ src: e.target.value })}
          className="rounded-md border border-slate-200 bg-white px-2 py-1.5 font-mono text-[11px] outline-none focus:border-blue-500"
        />
        <input
          type="text"
          value={b.alt || ''}
          placeholder="说明"
          onChange={(e) => ctx.onPatch({ alt: e.target.value })}
          className="rounded-md border border-slate-200 bg-white px-2 py-1.5 text-[11px] outline-none focus:border-blue-500"
        />
      </div>
    ),
  }),

  defineCardBlockPlugin<VideoBlock>({
    name: 'card-block:video',
    blockType: 'video',
    displayName: '视频',
    category: 'media',
    createDefault: () => ({ type: 'video', id: uid('vid'), src: '' }),
    summarize: (b) => b.src || '视频',
    renderPreview: (b, ctx) => (
      <div
        onClick={ctx.onSelect}
        className={`${wrap(ctx.isSelected)} overflow-hidden border border-slate-200 bg-slate-900`}
      >
        {b.src ? (
          <video src={b.src} controls className="max-h-48 w-full" />
        ) : (
          <div className="flex h-20 items-center justify-center text-[11px] text-slate-400">
            视频源未配置
          </div>
        )}
      </div>
    ),
    renderEditor: (b, ctx) => (
      <input
        type="text"
        value={b.src}
        placeholder="视频 URL / s3 路径"
        onChange={(e) => ctx.onPatch({ src: e.target.value })}
        className="w-full rounded-md border border-slate-200 bg-white px-2 py-1.5 font-mono text-[11px] outline-none focus:border-blue-500"
      />
    ),
  }),

  defineCardBlockPlugin<PdfBlock>({
    name: 'card-block:pdf',
    blockType: 'pdf',
    displayName: 'PDF',
    category: 'media',
    createDefault: () => ({ type: 'pdf', id: uid('pdf'), src: '', title: '文档预览' }),
    summarize: (b) => b.title || b.src || 'PDF',
    renderPreview: (b, ctx) => (
      <div
        onClick={ctx.onSelect}
        className={`${wrap(ctx.isSelected)} flex items-center justify-between border border-slate-200 bg-slate-50 px-2.5 py-2 text-[11px]`}
      >
        <span className="truncate font-medium text-slate-700">{b.title || 'PDF 文档'}</span>
        <span className="font-mono text-[10px] text-slate-400">{b.src ? '已绑定' : '未绑定'}</span>
      </div>
    ),
    renderEditor: (b, ctx) => (
      <div className="grid grid-cols-2 gap-1.5">
        <input
          type="text"
          value={b.title || ''}
          placeholder="文档名"
          onChange={(e) => ctx.onPatch({ title: e.target.value })}
          className="rounded-md border border-slate-200 bg-white px-2 py-1.5 text-[11px] outline-none focus:border-blue-500"
        />
        <input
          type="text"
          value={b.src}
          placeholder="PDF URL"
          onChange={(e) => ctx.onPatch({ src: e.target.value })}
          className="rounded-md border border-slate-200 bg-white px-2 py-1.5 font-mono text-[11px] outline-none focus:border-blue-500"
        />
      </div>
    ),
  }),

  defineCardBlockPlugin<ImageButtonBlock>({
    name: 'card-block:image_button',
    blockType: 'image_button',
    displayName: '图文按钮',
    category: 'interactive',
    createDefault: () => ({
      type: 'image_button',
      id: uid('ibtn'),
      src: '',
      label: '触发动作',
      fnPath: '/fn/canvas/form-trigger',
    }),
    summarize: (b) => b.label || '图文按钮',
    renderPreview: (b, ctx) => (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          ctx.onSelect();
          ctx.onDispatch({
            cardId: ctx.card.id,
            target: b.fnPath ? 'fn' : 'card',
            action: b.fnPath || 'image_button.click',
            payload: { label: b.label },
          });
        }}
        className={`${wrap(ctx.isSelected)} flex w-full items-center gap-2 border border-slate-200 bg-white p-1.5 text-left hover:bg-slate-50`}
      >
        <div className="h-8 w-8 shrink-0 overflow-hidden rounded bg-slate-100">
          {b.src && <img src={b.src} alt="" className="h-full w-full object-cover" />}
        </div>
        <span className="truncate text-xs font-medium text-slate-800">{b.label || '图文按钮'}</span>
      </button>
    ),
    renderEditor: (b, ctx) => (
      <div className="grid grid-cols-2 gap-1.5">
        <input
          type="text"
          value={b.label || ''}
          placeholder="标题"
          onChange={(e) => ctx.onPatch({ label: e.target.value })}
          className="rounded-md border border-slate-200 bg-white px-2 py-1.5 text-[11px] outline-none focus:border-blue-500"
        />
        <input
          type="text"
          value={b.fnPath || ''}
          placeholder="/fn/..."
          onChange={(e) => ctx.onPatch({ fnPath: e.target.value })}
          className="rounded-md border border-slate-200 bg-white px-2 py-1.5 font-mono text-[11px] outline-none focus:border-blue-500"
        />
      </div>
    ),
  }),

  defineCardBlockPlugin<Pad2DBlock>({
    name: 'card-block:pad_2d',
    blockType: 'pad_2d',
    displayName: '二维板',
    category: 'interactive',
    createDefault: () => ({
      type: 'pad_2d',
      id: uid('pad'),
      bindX: 'posX',
      bindY: 'posY',
      label: 'XY 坐标',
    }),
    summarize: (b) => b.label || `${b.bindX}/${b.bindY}`,
    renderPreview: (b, ctx) => {
      const x = Number(ctx.card.vars[b.bindX] ?? 0.5);
      const y = Number(ctx.card.vars[b.bindY] ?? 0.5);
      return (
        <div
          onClick={(e) => {
            ctx.onSelect();
            const rect = e.currentTarget.getBoundingClientRect();
            const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
            const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
            ctx.onVarChange(b.bindX, Number(nx.toFixed(2)));
            ctx.onVarChange(b.bindY, Number(ny.toFixed(2)));
          }}
          className={`${wrap(ctx.isSelected)} relative h-24 w-full border border-slate-200 bg-slate-50`}
        >
          <span
            style={{ left: `${x * 100}%`, top: `${y * 100}%` }}
            className="absolute h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-blue-600 shadow"
          />
          <span className="absolute bottom-1 right-1.5 font-mono text-[10px] text-slate-500">
            {x}, {y}
          </span>
        </div>
      );
    },
    renderEditor: (b, ctx) => (
      <div className="grid grid-cols-3 gap-1.5">
        <input
          type="text"
          value={b.label || ''}
          placeholder="标题"
          onChange={(e) => ctx.onPatch({ label: e.target.value })}
          className="rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] outline-none"
        />
        <input
          type="text"
          value={b.bindX}
          placeholder="bindX"
          onChange={(e) => ctx.onPatch({ bindX: e.target.value })}
          className="rounded-md border border-slate-200 bg-white px-2 py-1 font-mono text-[11px] outline-none"
        />
        <input
          type="text"
          value={b.bindY}
          placeholder="bindY"
          onChange={(e) => ctx.onPatch({ bindY: e.target.value })}
          className="rounded-md border border-slate-200 bg-white px-2 py-1 font-mono text-[11px] outline-none"
        />
      </div>
    ),
  }),

  defineCardBlockPlugin<GitGatewayBlock>({
    name: 'card-block:git_gateway',
    blockType: 'git_gateway',
    displayName: '代码仓库',
    category: 'integration',
    createDefault: () => ({
      type: 'git_gateway',
      id: uid('git'),
      selectedRepo: 'Hana-ame/atlas-hybrid-canvas',
      activeTab: 'prs',
    }),
    summarize: (b) => b.selectedRepo || 'git',
    renderPreview: (b, ctx) => (
      <div
        onClick={ctx.onSelect}
        className={`${wrap(ctx.isSelected)} space-y-1.5 border border-slate-200 bg-slate-50/80 p-2 text-[11px]`}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="truncate font-mono font-medium text-slate-800">
            {b.selectedRepo || '未选仓库'}
          </span>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              ctx.onDispatch({
                cardId: ctx.card.id,
                target: 'git',
                action: '/repos/sync',
                payload: { repo: b.selectedRepo, tab: b.activeTab },
              });
            }}
            className="shrink-0 rounded bg-slate-200 px-1.5 py-0.5 text-[10px] text-slate-700 hover:bg-slate-300"
          >
            {b.activeTab === 'todo' ? 'TODO' : 'PRs'}
          </button>
        </div>
        <div className="flex items-center justify-between rounded border border-slate-100 bg-white px-2 py-1">
          <span className="truncate text-slate-700">
            {typeof ctx.card.vars.lastPrTitle === 'string'
              ? ctx.card.vars.lastPrTitle
              : '#142 统一单份 state + vars'}
          </span>
          <span className="shrink-0 rounded-full bg-emerald-50 px-1.5 py-0.5 text-[10px] text-emerald-700">
            CI 通过
          </span>
        </div>
      </div>
    ),
    renderEditor: (b, ctx) => (
      <div className="grid grid-cols-2 gap-1.5">
        <input
          type="text"
          value={b.selectedRepo}
          placeholder="owner/repo"
          onChange={(e) => ctx.onPatch({ selectedRepo: e.target.value })}
          className="rounded-md border border-slate-200 bg-white px-2 py-1.5 font-mono text-[11px] outline-none focus:border-blue-500"
        />
        <select
          value={b.activeTab}
          onChange={(e) => ctx.onPatch({ activeTab: e.target.value === 'todo' ? 'todo' : 'prs' })}
          className="rounded-md border border-slate-200 bg-white px-2 py-1.5 text-[11px] outline-none focus:border-blue-500"
        >
          <option value="prs">PRs</option>
          <option value="todo">TODO</option>
        </select>
      </div>
    ),
  }),

  defineCardBlockPlugin<PiAgentBlock>({
    name: 'card-block:pi_agent',
    blockType: 'pi_agent',
    displayName: '智能助手',
    category: 'integration',
    createDefault: () => ({
      type: 'pi_agent',
      id: uid('pi'),
      model: 'pi-runner',
      promptTemplate: '',
    }),
    summarize: (b) => b.model || '/pi',
    renderPreview: (b, ctx) => (
      <div
        onClick={ctx.onSelect}
        className={`${wrap(ctx.isSelected)} space-y-1 border border-violet-200 bg-violet-50/40 p-2 text-[11px]`}
      >
        <div className="flex items-center justify-between">
          <span className="flex items-center gap-1 font-medium text-violet-900">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
            {b.model || 'pi-runner'}
          </span>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              ctx.onDispatch({
                cardId: ctx.card.id,
                target: 'pi',
                action: '/pi',
                payload: { model: b.model, promptTemplate: b.promptTemplate },
              });
            }}
            className="font-mono text-[10px] text-violet-600 hover:underline"
          >
            /pi
          </button>
        </div>
        <div className="leading-relaxed text-slate-600">
          {typeof ctx.card.vars.piOutput === 'string'
            ? ctx.card.vars.piOutput
            : b.promptTemplate || '等待上下文触发…'}
        </div>
      </div>
    ),
    renderEditor: (b, ctx) => (
      <div className="space-y-1.5">
        <input
          type="text"
          value={b.model}
          placeholder="model / pi-runner"
          onChange={(e) => ctx.onPatch({ model: e.target.value })}
          className="w-full rounded-md border border-slate-200 bg-white px-2 py-1.5 font-mono text-[11px] outline-none focus:border-blue-500"
        />
        <textarea
          rows={2}
          value={b.promptTemplate || ''}
          placeholder="提示词模板"
          onChange={(e) => ctx.onPatch({ promptTemplate: e.target.value })}
          className="w-full resize-y rounded-md border border-slate-200 bg-white px-2 py-1.5 text-[11px] outline-none focus:border-blue-500"
        />
      </div>
    ),
  }),

  defineCardBlockPlugin<ApiPollerBlock>({
    name: 'card-block:api_poller',
    blockType: 'api_poller',
    displayName: '接口轮询',
    category: 'integration',
    createDefault: () => ({
      type: 'api_poller',
      id: uid('poll'),
      url: '/api/health',
      method: 'GET',
      intervalSec: 30,
    }),
    summarize: (b) => b.url || '/api',
    renderPreview: (b, ctx) => (
      <div
        onClick={ctx.onSelect}
        className={`${wrap(ctx.isSelected)} flex items-center justify-between border border-amber-200 bg-amber-50/40 p-2 text-[11px]`}
      >
        <span className="truncate font-mono text-slate-800">
          <strong className="text-amber-700">{b.method || 'GET'}</strong> {b.url || '/api/health'}
        </span>
        <span className="shrink-0 font-mono text-[10px] text-slate-500">
          {b.intervalSec || 30}s
        </span>
      </div>
    ),
    renderEditor: (b, ctx) => (
      <div className="grid grid-cols-4 gap-1.5">
        <select
          value={b.method}
          onChange={(e) => ctx.onPatch({ method: e.target.value === 'POST' ? 'POST' : 'GET' })}
          className="rounded-md border border-slate-200 bg-white px-1.5 py-1 text-[11px] outline-none"
        >
          <option value="GET">GET</option>
          <option value="POST">POST</option>
        </select>
        <input
          type="text"
          value={b.url}
          placeholder="/api/..."
          onChange={(e) => ctx.onPatch({ url: e.target.value })}
          className="col-span-2 rounded-md border border-slate-200 bg-white px-2 py-1 font-mono text-[11px] outline-none focus:border-blue-500"
        />
        <input
          type="number"
          min={1}
          value={b.intervalSec}
          placeholder="秒"
          onChange={(e) => ctx.onPatch({ intervalSec: Number(e.target.value) || 30 })}
          className="rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] outline-none focus:border-blue-500"
        />
      </div>
    ),
  }),
];
