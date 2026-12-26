/**
 * @file textBlockBinding.ts
 * @description 文字组件变量绑定与 {{路径}} 模板插值（纯函数，供画布与脚本 peer 快照复用）。
 */

const FORBIDDEN_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);

export function resolveVarPath(vars: Record<string, unknown> | undefined, path: string): unknown {
  if (!vars) return undefined;
  const trimmed = path.trim();
  if (!trimmed) return undefined;
  if (Object.prototype.hasOwnProperty.call(vars, trimmed)) return vars[trimmed];
  const segments = trimmed.split('.').map((s) => s.trim()).filter(Boolean);
  let cur: unknown = vars;
  for (const seg of segments) {
    if (FORBIDDEN_SEGMENTS.has(seg) || cur === null || cur === undefined || typeof cur !== 'object') {
      return undefined;
    }
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur;
}

export function stringifyTextValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    const text = JSON.stringify(value);
    return text === undefined ? String(value) : text;
  } catch {
    return String(value);
  }
}

/**
 * 解析文字组件最终显示内容：
 * - block.bind 存在时直接读取 vars[bind]（支持点路径），空值显示空串；
 * - 否则对 block.text 里的 {{变量名/点路径}} 做模板替换，未定义变量显示空串。
 */
export function formatTextBlock(
  block: { bind?: string; text?: string },
  vars?: Record<string, unknown>
): string {
  const bindPath = typeof block.bind === 'string' ? block.bind.trim() : '';
  if (bindPath) {
    return stringifyTextValue(resolveVarPath(vars, bindPath));
  }
  const template = typeof block.text === 'string' ? block.text : '';
  if (!template.includes('{{')) return template;
  return template.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (_match, rawPath: string) =>
    stringifyTextValue(resolveVarPath(vars, rawPath))
  );
}