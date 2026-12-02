/**
 * @file urlSafety.ts
 * @description 前端链接与服务端返回相对路径的安全校验工具：
 * - `isSafeHttpUrl`：仅允许单斜杠同源相对路径 `/...`（排除协议相对 `//...`）或 `http:`/`https:` URL，
 *   拦截 `javascript:`、`data:`、`vbscript:` 等危险协议；
 * - `isSafeRelativePath`：仅允许单斜杠相对路径 `/...` 且排除 `//...`，防止服务端返回协议相对路径劫持请求目标。
 */

export function isSafeRelativePath(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  return raw.startsWith('/') && !raw.startsWith('//');
}

export function isSafeHttpUrl(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/')) {
    return !trimmed.startsWith('//');
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}
