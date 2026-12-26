import { useMemo, useState, type DragEvent } from 'react';
import { BookmarkPlus, GripVertical, Layers, Plus, Search, Trash2, X } from 'lucide-react';
import type { BlueprintTemplate, TemplateGroup } from '../core/types';
import type { GroupTemplate } from '../core/templates/groupTemplates';
import { isExperimentalEnabled, setExperimentalEnabled } from '../core/runtime/featureFlags';

import { TEMPLATE_DRAG_MIME } from '../core/types';
export { TEMPLATE_DRAG_MIME };

interface TemplateDrawerProps {
  open: boolean;
  templates: BlueprintTemplate[];
  groupTemplates?: GroupTemplate[];
  onClose: () => void;
  onCreateCenter: (tpl: BlueprintTemplate) => void;
  onDeleteCustomTemplate: (id: string) => void;
  onInstantiateGroupTemplate?: (tpl: GroupTemplate) => void;
  onDeleteGroupTemplate?: (id: string) => void;
}

const GROUPS: Array<TemplateGroup | '全部'> = [
  '核心',
  '其他',
  '我的模板',
  '全部',
];

const BLOCK_TYPE_LABELS: Record<string, string> = {
  input: '输入框',
  textarea: '多行输入',
  slider: '拖动条',
  pad2d: '2D Pad',
  image_button: '图片按钮',
  image: '图片',
  video: '视频',
  pdf: 'PDF',
  mailbox: '邮件库',
  timer: '定时器',
  pi_agent: 'Pi Agent',
  progress: '进度条',
  select: '选项',
  toggle: '开关',
  divider: '分隔线',
};

function templateContentsPreview(np: BlueprintTemplate['nodePreset']): Array<{ kind: 'text'; text: string } | { kind: 'button'; label: string } | { kind: 'block'; label: string }> {
  const raw = np?.defaultVars?.contents;
  if (!Array.isArray(raw)) return [];
  const flat = raw.flatMap((item) => (Array.isArray(item) ? item : [item])).filter(Boolean) as Array<Record<string, unknown>>;
  return flat.slice(0, 5).map((b) => {
    const type = String(b.type || '');
    if (type === 'text' || type === 'markdown') return { kind: 'text' as const, text: String(b.text || '') };
    if (type === 'button') return { kind: 'button' as const, label: String(b.label || b.id || '按钮') };
    return { kind: 'block' as const, label: BLOCK_TYPE_LABELS[type] || '组件' };
  });
}

export function TemplateDrawer({
  open,
  templates,
  groupTemplates = [],
  onClose,
  onCreateCenter,
  onDeleteCustomTemplate,
  onInstantiateGroupTemplate,
  onDeleteGroupTemplate,
}: TemplateDrawerProps) {
  const [group, setGroup] = useState<TemplateGroup | '全部'>('核心');
  const [query, setQuery] = useState('');
  const [showExperimental, setShowExperimental] = useState<boolean>(() => isExperimentalEnabled());

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return templates.filter((t) => {
      if (t.experimental && !showExperimental) return false;
      if (group !== '全部' && t.group !== group) return false;
      if (!q) return true;
      return (
        t.name.toLowerCase().includes(q) ||
        t.description.toLowerCase().includes(q) ||
        t.group.toLowerCase().includes(q)
      );
    });
  }, [templates, group, query, showExperimental]);

  const handleDragStart = (e: DragEvent<HTMLDivElement>, tpl: BlueprintTemplate) => {
    e.dataTransfer.setData(TEMPLATE_DRAG_MIME, tpl.id);
    e.dataTransfer.setData('text/plain', tpl.id);
    e.dataTransfer.effectAllowed = 'copy';
  };

  if (!open) return null;

  return (
    <aside className="pointer-events-auto absolute top-3 left-3 bottom-16 z-30 flex w-80 flex-col rounded-xl border border-slate-200 bg-white/95 shadow-xl backdrop-blur max-md:top-auto max-md:right-2 max-md:left-2 max-md:bottom-2 max-md:h-[56vh] max-md:w-auto max-md:rounded-2xl">
      <div className="flex items-center justify-between border-b border-slate-100 px-3.5 py-2.5">
        <div className="flex items-center gap-1.5">
          <BookmarkPlus className="h-4 w-4 text-blue-700" />
          <span className="text-sm font-bold text-slate-900">控件模板（直接拖入画布）</span>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="border-b border-slate-100 px-3 py-2">
        <div className="relative">
          <Search className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-slate-400" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索模板（拖到画布任意位置即可创建）"
            className="w-full rounded-md border border-slate-200 bg-slate-50 py-1.5 pr-2.5 pl-8 text-xs text-slate-800 outline-none focus:border-blue-500 focus:bg-white"
          />
        </div>
        <div className="mt-2 flex flex-wrap gap-1">
          {GROUPS.map((g) => (
            <button
              key={g}
              type="button"
              onClick={() => setGroup(g)}
              className={`rounded-full px-2 py-0.5 text-[11px] font-medium transition ${
                group === g
                  ? 'bg-slate-900 text-white'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              {g}
            </button>
          ))}
        </div>
        <button
          type="button"
          aria-pressed={showExperimental}
          onClick={() => {
            const next = !showExperimental;
            setShowExperimental(next);
            setExperimentalEnabled(next);
          }}
          className={`mt-2 inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium transition ${
            showExperimental
              ? 'border-violet-300 bg-violet-50 text-violet-700'
              : 'border-slate-200 bg-white text-slate-400 hover:text-slate-600'
          }`}
        >
          {showExperimental ? '已显示实验功能' : '显示实验功能'}
        </button>
      </div>

      <div className="flex-1 space-y-2.5 overflow-y-auto p-3">
        {(group === '全部' || group === '我的模板') && groupTemplates.length > 0 && (
          <div className="space-y-1.5 border-b border-slate-100 pb-2.5">
            <div className="flex items-center gap-1 text-[11px] font-semibold text-slate-600">
              <Layers className="h-3.5 w-3.5 text-sky-600" />
              <span>组合大模板 ({groupTemplates.length})</span>
            </div>
            {groupTemplates
              .filter((g) => {
                const q = query.trim().toLowerCase();
                return !q || g.name.toLowerCase().includes(q);
              })
              .map((gt) => (
                <div
                  key={gt.id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-sky-200 bg-sky-50/70 px-2.5 py-2"
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-bold text-slate-900">{gt.name}</div>
                    <div className="text-[10px] text-slate-500">
                      {gt.nodes.length} 个组件 · {gt.edges.length} 条内部连线
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-0.5">
                    {onInstantiateGroupTemplate && (
                      <button
                        type="button"
                        title="插入到当前视口中央"
                        onClick={() => onInstantiateGroupTemplate(gt)}
                        className="rounded p-1 text-sky-700 hover:bg-sky-100"
                      >
                        <Plus className="h-3.5 w-3.5" />
                      </button>
                    )}
                    {onDeleteGroupTemplate && (
                      <button
                        type="button"
                        title="删除大模板"
                        onClick={() => onDeleteGroupTemplate(gt.id)}
                        className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
          </div>
        )}

        {filtered.length === 0 && groupTemplates.length === 0 && (
          <div className="py-8 text-center text-xs text-slate-400">没有匹配的模板</div>
        )}

        {filtered.map((tpl) => {
          const isAnn = tpl.kind === 'annotation';
          const np = tpl.nodePreset;
          const ap = tpl.annotationPreset;
          const contentsPreview = templateContentsPreview(np);

          return (
            <div
              key={tpl.id}
              draggable
              onDragStart={(e) => handleDragStart(e, tpl)}
              className={`group cursor-grab rounded-lg transition active:cursor-grabbing ${
                isAnn
                  ? 'border-2 border-dashed border-teal-500/60 bg-teal-50/40 p-2.5 hover:border-teal-600 hover:bg-teal-50/80'
                  : 'border border-slate-200 bg-white shadow-sm hover:shadow-md'
              }`}
              style={!isAnn ? { borderTopColor: tpl.color, borderTopWidth: 4 } : undefined}
            >
              {/* WYSIWYG 控件预览头部 */}
              <div className={`flex items-center justify-between gap-1.5 ${isAnn ? '' : 'border-b border-slate-100 px-2.5 py-1.5'}`}>
                <div className="flex min-w-0 flex-1 items-center gap-1.5">
                  <GripVertical className="h-3.5 w-3.5 shrink-0 text-slate-300 group-hover:text-slate-500" />
                  {!isAnn && np?.category && (
                    <span
                      className="shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold text-white"
                      style={{ backgroundColor: tpl.color }}
                    >
                      {np.category}
                    </span>
                  )}
                  <span className="truncate text-xs font-bold text-slate-900">
                    {isAnn ? tpl.name : np?.title || tpl.name}
                  </span>
                </div>

                <div className="flex shrink-0 items-center gap-0.5">
                  <button
                    type="button"
                    title="直接添加到画布中央"
                    onClick={(e) => {
                      e.stopPropagation();
                      onCreateCenter(tpl);
                    }}
                    className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-blue-700"
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </button>
                  {tpl.group === '我的模板' && (
                    <button
                      type="button"
                      title="删除自定义模板"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteCustomTemplate(tpl.id);
                      }}
                      className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {/* WYSIWYG 控件预览正文与按钮 */}
              {isAnn ? (
                ap?.kind === 'image' && ap.imageUrl ? (
                  <div className="mt-1.5 flex h-24 w-full items-center justify-center overflow-hidden rounded bg-white/80 p-1">
                    <img
                      src={ap.imageUrl}
                      alt={tpl.name}
                      draggable={false}
                      className="pointer-events-none h-full w-full object-contain"
                    />
                  </div>
                ) : (
                  <div
                    className={`mt-1.5 whitespace-pre-line font-bold ${
                      ap?.shape === 'circle'
                        ? 'mx-auto flex h-16 w-16 items-center justify-center rounded-full p-2 text-center leading-tight'
                        : 'line-clamp-2 rounded px-2 py-1'
                    }`}
                    style={{
                      color: ap?.color || '#0F766E',
                      backgroundColor: ap?.bgColor && ap.bgColor !== 'transparent' ? ap.bgColor : 'transparent',
                      fontSize: Math.min(14, Math.max(11, (ap?.fontSize || 16) * 0.68)),
                    }}
                  >
                    {ap?.text || tpl.description}
                  </div>
                )
              ) : (
                <div className="px-2.5 py-2">
                  <div className="line-clamp-2 whitespace-pre-line text-[11px] leading-relaxed text-slate-500">
                    {np?.body || tpl.description}
                  </div>

                  {contentsPreview.length > 0 && (
                    <div className="mt-1.5 flex flex-col gap-1">
                      {contentsPreview.map((p, i) =>
                        p.kind === 'text' ? (
                          <div key={i} className="line-clamp-1 rounded bg-slate-50 px-1.5 py-0.5 text-[11px] text-slate-600">
                            {p.text || '…'}
                          </div>
                        ) : p.kind === 'button' ? (
                          <span
                            key={i}
                            className="inline-flex w-fit items-center rounded bg-blue-600 px-2 py-0.5 text-[10px] font-medium text-white"
                          >
                            {p.label}
                          </span>
                        ) : (
                          <span
                            key={i}
                            className="inline-flex w-fit items-center rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] text-slate-500"
                          >
                            {p.label}
                          </span>
                        ),
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </aside>
  );
}
