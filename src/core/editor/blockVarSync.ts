/**
 * @file src/core/editor/blockVarSync.ts
 * @description 组件变量名（block.name）与节点层级变量（defaultVars / effectiveVars）双向同步与运行时覆写引擎。
 * 纯 core 模块：零 React、零 @xyflow/react 依赖。
 */
import type { AnyContentBlock, ContentFlowItem } from '../types';
import { fromFlowGrid, toFlowGrid, type FlowPath } from './contentFlowOps';

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const RESERVED_VAR_KEYS = new Set(['contents']);
const BLOCK_META_KEYS = new Set(['type', 'id', 'name']);

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v));
}

export function isSafeVarKey(key: string): boolean {
  const k = key.trim();
  return k.length > 0 && !FORBIDDEN_KEYS.has(k) && !RESERVED_VAR_KEYS.has(k);
}

/** 将输入框字符串智能解析为 boolean / number / null / object / array / string */
export function parseVarInputValue(raw: string): unknown {
  const trimmed = raw.trim();
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (trimmed === 'null') return null;
  if (trimmed !== '' && Number.isFinite(Number(trimmed))) {
    // 保留带前导零的字符串（如 "01:18:32" 或 "001"）不被误转为数字
    if (!/^0\d/.test(trimmed)) return Number(trimmed);
  }
  if (
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  ) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed !== null && typeof parsed === 'object') return parsed;
    } catch {
      // fall through as plain string
    }
  }
  return raw;
}

/** 拆分层级点路径（如 "text_1.fontSize" 或 "config.retry.max"） */
export function parseDotPath(key: string): string[] {
  return key
    .split('.')
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && !FORBIDDEN_KEYS.has(s));
}

/** 不可变写入任意层级路径（支持对象键与数组下标） */
export function setNestedVarPath(
  root: Record<string, unknown>,
  path: readonly (string | number)[],
  value: unknown
): Record<string, unknown> {
  if (path.length === 0) return root;
  const [head, ...rest] = path;
  const key = String(head);
  if (FORBIDDEN_KEYS.has(key)) return root;

  if (rest.length === 0) {
    return { ...root, [key]: value };
  }

  const cur = root[key];
  const nextHead = rest[0];
  if (typeof nextHead === 'number') {
    const arr = Array.isArray(cur) ? [...cur] : [];
    arr[nextHead] = setNestedAny(arr[nextHead], rest.slice(1), value);
    return { ...root, [key]: arr };
  }

  const obj = isPlainObject(cur) ? cur : {};
  return { ...root, [key]: setNestedVarPath(obj, rest, value) };
}

function setNestedAny(
  current: unknown,
  path: readonly (string | number)[],
  value: unknown
): unknown {
  if (path.length === 0) return value;
  const [head, ...rest] = path;
  if (typeof head === 'number') {
    const arr = Array.isArray(current) ? [...current] : [];
    arr[head] = setNestedAny(arr[head], rest, value);
    return arr;
  }
  const key = String(head);
  if (FORBIDDEN_KEYS.has(key)) return current;
  const obj = isPlainObject(current) ? { ...current } : {};
  obj[key] = setNestedAny(obj[key], rest, value);
  return obj;
}

/** 不可变删除任意层级路径（支持对象键与数组元素） */
export function deleteNestedVarPath(
  root: Record<string, unknown>,
  path: readonly (string | number)[]
): Record<string, unknown> {
  if (path.length === 0) return root;
  const [head, ...rest] = path;
  const key = String(head);
  if (FORBIDDEN_KEYS.has(key) || !(key in root)) return root;

  if (rest.length === 0) {
    const next = { ...root };
    delete next[key];
    return next;
  }

  const cur = root[key];
  if (Array.isArray(cur) && typeof rest[0] === 'number') {
    const idx = rest[0];
    if (rest.length === 1) {
      return { ...root, [key]: cur.filter((_, i) => i !== idx) };
    }
    const nextArr = cur.map((item, i) =>
      i === idx ? deleteNestedAny(item, rest.slice(1)) : item
    );
    return { ...root, [key]: nextArr };
  }

  if (isPlainObject(cur)) {
    return { ...root, [key]: deleteNestedVarPath(cur, rest) };
  }
  return root;
}

function deleteNestedAny(current: unknown, path: readonly (string | number)[]): unknown {
  if (path.length === 0) return current;
  const [head, ...rest] = path;
  if (Array.isArray(current) && typeof head === 'number') {
    if (rest.length === 0) return current.filter((_, i) => i !== head);
    return current.map((item, i) => (i === head ? deleteNestedAny(item, rest) : item));
  }
  if (isPlainObject(current)) {
    return deleteNestedVarPath(current, [head, ...rest]);
  }
  return current;
}

/** 读取组件声明的变量名/组件名 */
export function getBlockVarName(block: Record<string, unknown>): string {
  return typeof block.name === 'string' ? block.name.trim() : '';
}

/** 为新组件或未命名组件生成唯一变量名（如 text_1, button_1） */
export function generateUniqueBlockName(
  items: readonly ContentFlowItem[],
  type: string,
  existingVars?: Record<string, unknown>,
  excludePath?: FlowPath
): string {
  const used = new Set<string>(RESERVED_VAR_KEYS);
  const grid = toFlowGrid(items);
  for (let r = 0; r < grid.length; r++) {
    for (let c = 0; c < grid[r].length; c++) {
      if (excludePath && excludePath[0] === r && excludePath[1] === c) continue;
      const name = getBlockVarName(grid[r][c] as unknown as Record<string, unknown>);
      if (name) used.add(name);
    }
  }
  if (existingVars) {
    for (const k of Object.keys(existingVars)) used.add(k);
  }
  const base = String(type || 'comp')
    .replace(/[^a-zA-Z0-9_]/g, '_')
    .replace(/^_+/, '') || 'comp';
  let idx = 1;
  while (used.has(`${base}_${idx}`)) idx += 1;
  return `${base}_${idx}`;
}

/** 计算组件列表的有效名称映射（已命名保留原名，未命名按顺序分配稳定默认名） */
export interface IndexedBlockVarEntry {
  path: FlowPath;
  name: string;
  hasExplicitName: boolean;
  type: string;
  block: Record<string, unknown>;
  params: Record<string, unknown>;
}

export function listIndexedBlockVars(
  items: readonly ContentFlowItem[],
  defaultVars?: Record<string, unknown>
): IndexedBlockVarEntry[] {
  const grid = toFlowGrid(items);
  const used = new Set<string>(RESERVED_VAR_KEYS);
  // 先收集显式命名
  for (let r = 0; r < grid.length; r++) {
    for (let c = 0; c < grid[r].length; c++) {
      const explicit = getBlockVarName(grid[r][c] as unknown as Record<string, unknown>);
      if (explicit) used.add(explicit);
    }
  }

  const out: IndexedBlockVarEntry[] = [];
  for (let r = 0; r < grid.length; r++) {
    for (let c = 0; c < grid[r].length; c++) {
      const raw = grid[r][c] as unknown as Record<string, unknown>;
      const type = String(raw.type ?? 'comp');
      const explicit = getBlockVarName(raw);
      let name = explicit;
      if (!name) {
        const base = type.replace(/[^a-zA-Z0-9_]/g, '_').replace(/^_+/, '') || 'comp';
        let idx = 1;
        while (used.has(`${base}_${idx}`)) idx += 1;
        name = `${base}_${idx}`;
        used.add(name);
      }
      const snapshot = extractBlockParamSnapshot(raw);
      const varVal = defaultVars?.[name];
      const mergedParams = isPlainObject(varVal) ? { ...snapshot, ...varVal } : snapshot;
      out.push({
        path: [r, c],
        name,
        hasExplicitName: Boolean(explicit),
        type,
        block: raw,
        params: mergedParams,
      });
    }
  }
  return out;
}

/** 提取组件全部可控参数（排除 type / id / name 元信息） */
export function extractBlockParamSnapshot(block: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(block)) {
    if (BLOCK_META_KEYS.has(k) || FORBIDDEN_KEYS.has(k)) continue;
    if (v !== undefined) {
      out[k] = v;
    }
  }
  return out;
}

/** 当组件在属性面板中被修改或重命名时，同步更新 defaultVars 中对应的组件变量对象 */
export function syncBlockPatchToDefaultVars(
  defaultVars: Record<string, unknown>,
  prevBlock: Record<string, unknown>,
  nextBlock: Record<string, unknown>
): Record<string, unknown> {
  const prevName = getBlockVarName(prevBlock);
  const nextName = getBlockVarName(nextBlock);
  const nextVars: Record<string, unknown> = { ...defaultVars };

  // 如果重命名了组件，迁移旧变量（含旧点路径）
  if (prevName && prevName !== nextName) {
    delete nextVars[prevName];
    const prefix = `${prevName}.`;
    for (const key of Object.keys(nextVars)) {
      if (key.startsWith(prefix)) {
        const val = nextVars[key];
        delete nextVars[key];
        if (nextName && isSafeVarKey(nextName)) {
          nextVars[`${nextName}.${key.slice(prefix.length)}`] = val;
        }
      }
    }
  }

  if (nextName && isSafeVarKey(nextName)) {
    const existing = nextVars[nextName];
    const snapshot = extractBlockParamSnapshot(nextBlock);
    nextVars[nextName] = isPlainObject(existing) ? { ...existing, ...snapshot } : snapshot;
  }

  return nextVars;
}

/** 当组件被删除时，清理其在 defaultVars 中的专属变量 */
export function removeBlockVarFromDefaultVars(
  defaultVars: Record<string, unknown>,
  removedBlock: Record<string, unknown>
): Record<string, unknown> {
  const name = getBlockVarName(removedBlock);
  if (!name || !(name in defaultVars)) return defaultVars;
  const next = { ...defaultVars };
  delete next[name];
  return next;
}

/** 根据块类型推断基本类型简写对应的主字段 */
function getPrimaryParamKey(type: string): string {
  switch (type) {
    case 'text':
      return 'text';
    case 'button':
      return 'label';
    case 'slider':
      return 'value';
    case 'image':
    case 'video':
    case 'pdf':
    case 'timer':
      return 'intervalSec';
    case 'api_poller':
      return 'url';
    case 'image_button':
      return 'on';
    case 'input':
    case 'textarea':
      return 'placeholder';
    case 'pi_agent':
      return 'promptTemplate';
    case 'git_gateway':
      return 'selectedRepo';
    default:
      return 'value';
  }
}

/**
 * 当节点变量（defaultVars[rootKey]）被修改时，将变量值回写到对应组件（contents）中。
 * 支持：
 * - 完整对象（控制该组件全部参数）
 * - 原始值简写（自动映射到主字段，如 text_1 = "新标题" -> text）
 * - 显式命名组件 & 尚未落盘 name 的默认名组件（自动补齐 block.name）
 */
export function syncVarChangeToContents(
  items: readonly ContentFlowItem[],
  nextVars: Record<string, unknown>,
  changedRootKey: string
): ContentFlowItem[] {
  if (!changedRootKey || RESERVED_VAR_KEYS.has(changedRootKey)) return [...items];
  const entries = listIndexedBlockVars(items);
  const matched = entries.find((e) => e.name === changedRootKey);
  if (!matched) return [...items];

  const varVal = nextVars[changedRootKey];
  const grid = toFlowGrid(items);
  const [r, c] = matched.path;
  const target = grid[r]?.[c];
  if (!target) return [...items];

  const merged: Record<string, unknown> = {
    ...(target as unknown as Record<string, unknown>),
    name: changedRootKey,
  };

  if (isPlainObject(varVal)) {
    for (const [k, v] of Object.entries(varVal)) {
      if (BLOCK_META_KEYS.has(k) || FORBIDDEN_KEYS.has(k)) continue;
      if (v === undefined) delete merged[k];
      else merged[k] = v;
    }
  } else if (varVal !== undefined) {
    const primaryKey = getPrimaryParamKey(String(merged.type ?? ''));
    merged[primaryKey] = varVal;
  }

  const nextGrid = grid.map((row) => [...row]);
  nextGrid[r][c] = merged as unknown as AnyContentBlock;
  return fromFlowGrid(nextGrid);
}

/**
 * 运行时渲染解析：将节点 effectiveVars 中以组件名（或 "组件名.参数名"）声明的变量覆写到组件上。
 * 优先级：组件静态声明 < vars[name] 对象/简写 < vars["name.param"] 点路径覆写。
 */
export function resolveBlockWithNodeVars<T extends AnyContentBlock>(
  block: T,
  vars?: Record<string, unknown>
): T {
  if (!block || typeof block !== 'object' || !vars) return block;
  const raw = block as unknown as Record<string, unknown>;
  const name = getBlockVarName(raw);
  if (!name) return block;

  let merged: Record<string, unknown> | null = null;
  const directVal = vars[name];
  if (isPlainObject(directVal)) {
    merged = { ...raw };
    for (const [k, v] of Object.entries(directVal)) {
      if (BLOCK_META_KEYS.has(k) || FORBIDDEN_KEYS.has(k)) continue;
      if (v !== undefined) merged[k] = v;
    }
  } else if (directVal !== undefined && directVal !== null) {
    merged = { ...raw };
    merged[getPrimaryParamKey(String(raw.type ?? ''))] = directVal;
  }

  // 支持扁平点路径覆写：如 vars["text_1.fontSize"] = 18 或 vars["plugin_1.config.theme"] = "dark"
  const prefix = `${name}.`;
  for (const [k, v] of Object.entries(vars)) {
    if (!k.startsWith(prefix)) continue;
    const subPath = parseDotPath(k.slice(prefix.length));
    if (subPath.length === 0 || BLOCK_META_KEYS.has(subPath[0])) continue;
    if (!merged) merged = { ...raw };
    merged = setNestedVarPath(merged, subPath, v);
  }

  return (merged ?? block) as T;
}
