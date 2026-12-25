/**
 * @file src/core/graph/varsDelta.ts
 * @description 比较节点 vars 补丁前后值，过滤没有实际变化的 key，避免 live 输入后的 commit 重复触发脚本并覆盖派生结果。
 */

export function varsValuesEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    try {
      return JSON.stringify(a) === JSON.stringify(b);
    } catch {
      return false;
    }
  }
  return false;
}

/** 返回 patch 中相对 prevVars 真正发生变化的 key（按传入顺序）。 */
export function changedPatchKeys(
  prevVars: Record<string, unknown>,
  nextVars: Record<string, unknown>,
  keys: string[]
): string[] {
  return keys.filter((k) => !varsValuesEqual(prevVars[k], nextVars[k]));
}