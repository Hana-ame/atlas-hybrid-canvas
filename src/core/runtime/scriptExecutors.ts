/**
 * @file scriptExecutors.ts
 * @description 画布 JS 的非沙箱执行器（原生 Web Worker / 主线程直跑），
 * 仅在 `VITE_ATLAS_CANVAS_JS_MODE=worker` 或 `unrestricted`（或 `VITE_ATLAS_CANVAS_JS_UNRESTRICTED=true`）时启用。
 * 与 `scriptSandbox.ts` 共用同一份控件运行时协议（`vars`/`on`/`onChange`/`emit`/`widgets`/`edges`/`canvas`）。
 */

import type { SandboxExecutionResult } from '../scriptSandbox';

function removeApiStripLoop(bootstrapCode: string): string {
  const startIdx = bootstrapCode.indexOf('const _blockedApis =');
  const endIdx = bootstrapCode.indexOf('self.onmessage =');
  if (startIdx >= 0 && endIdx > startIdx) {
    return bootstrapCode.slice(0, startIdx) + bootstrapCode.slice(endIdx);
  }
  return bootstrapCode;
}

function normalizeResult(
  data: Partial<SandboxExecutionResult> | null | undefined,
  initialVars: Record<string, unknown>,
  isSafeVarKey: (key: string) => boolean
): SandboxExecutionResult {
  if (!data || typeof data !== 'object') {
    return {
      ok: false,
      updatedVars: initialVars,
      annotationOps: [],
      widgetOps: [],
      emitOps: [],
      edgeOps: [],
      logs: [],
      error: '脚本未返回有效结果',
    };
  }
  const sanitized: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data.updatedVars || {})) {
    if (isSafeVarKey(k)) sanitized[k] = v;
  }
  return {
    ok: Boolean(data.ok),
    updatedVars: sanitized,
    annotationOps: Array.isArray(data.annotationOps) ? data.annotationOps : [],
    widgetOps: Array.isArray(data.widgetOps) ? data.widgetOps : [],
    emitOps: Array.isArray(data.emitOps) ? data.emitOps : [],
    edgeOps: Array.isArray(data.edgeOps) ? data.edgeOps : [],
    logs: Array.isArray(data.logs) ? data.logs : [],
    connectValidation: data.connectValidation,
    error: data.error,
  };
}

/**
 * 主线程直跑执行器（`unrestricted` 模式）：
 * 不做 iframe 隔离、不做 API 剥离，脚本可自由访问完整 JS/DOM/网络。
 */
export function executeBootstrapInMainThread(
  bootstrapCode: string,
  payload: Record<string, unknown>,
  initialVars: Record<string, unknown>,
  isSafeVarKey: (key: string) => boolean,
  timeoutMs = 5000
): Promise<SandboxExecutionResult> {
  return new Promise<SandboxExecutionResult>((resolve) => {
    let settled = false;
    const finish = (res: SandboxExecutionResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(res);
    };

    const timer = setTimeout(() => {
      finish({
        ok: false,
        updatedVars: initialVars,
        annotationOps: [],
        widgetOps: [],
        emitOps: [],
        edgeOps: [],
        logs: [],
        error: `脚本执行超时（超过 ${timeoutMs / 1000}s）`,
      });
    }, timeoutMs);

    try {
      const shim: {
        postMessage: (msg: Partial<SandboxExecutionResult>) => void;
        onmessage: ((ev: { data: Record<string, unknown> }) => Promise<void> | void) | null;
      } = {
        postMessage: (msg) => finish(normalizeResult(msg, initialVars, isSafeVarKey)),
        onmessage: null,
      };
      const initFn = new Function('self', removeApiStripLoop(bootstrapCode));
      initFn(shim);
      if (typeof shim.onmessage !== 'function') {
        finish({
          ok: false,
          updatedVars: initialVars,
          annotationOps: [],
          widgetOps: [],
          emitOps: [],
          edgeOps: [],
          logs: [],
          error: '执行器未注册 onmessage 处理函数',
        });
        return;
      }
      Promise.resolve(shim.onmessage({ data: payload })).catch((err: unknown) => {
        finish({
          ok: false,
          updatedVars: initialVars,
          annotationOps: [],
          widgetOps: [],
          emitOps: [],
          edgeOps: [],
          logs: [],
          error: err instanceof Error ? err.message : String(err),
        });
      });
    } catch (err) {
      finish({
        ok: false,
        updatedVars: initialVars,
        annotationOps: [],
        widgetOps: [],
        emitOps: [],
        edgeOps: [],
        logs: [],
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });
}

/**
 * 原生 Web Worker 执行器（`worker` 模式）：
 * 不起 iframe 沙箱、不剥离 Worker 原生 API（支持多线程与网络），在无 Worker 环境（如 Node 单测）自动降级到主线程执行器。
 *
 * [AUDIT-NOTE / INTENTIONAL DESIGN]
 * 本执行器是有意设计的非沙箱多线程全权限通道（仅当显式配置 `VITE_ATLAS_CANVAS_JS_MODE=worker` 时启用）：
 * 刻意调用 `removeApiStripLoop` 并通过同源 `blob:` Worker 运行，以允许受信任的画布脚本在独立线程中
 * 直接访问同源 `/api/*` 与 `IndexedDB` 而不阻塞主线程 UI。这不是安全绕过或遗漏，不可信脚本请使用默认 `sandbox` 模式。
 */
export function executeBootstrapInDirectWorker(
  bootstrapCode: string,
  payload: Record<string, unknown>,
  initialVars: Record<string, unknown>,
  isSafeVarKey: (key: string) => boolean,
  timeoutMs = 5000
): Promise<SandboxExecutionResult> {
  if (typeof Worker === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return executeBootstrapInMainThread(bootstrapCode, payload, initialVars, isSafeVarKey, timeoutMs);
  }

  return new Promise<SandboxExecutionResult>((resolve) => {
    let settled = false;
    let blobUrl = '';
    let worker: Worker | null = null;

    const cleanup = () => {
      clearTimeout(timer);
      if (worker) {
        try { worker.terminate(); } catch { /* ignore */ }
        worker = null;
      }
      if (blobUrl) {
        try { URL.revokeObjectURL(blobUrl); } catch { /* ignore */ }
        blobUrl = '';
      }
    };

    const finish = (res: SandboxExecutionResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(res);
    };

    const timer = setTimeout(() => {
      finish({
        ok: false,
        updatedVars: initialVars,
        annotationOps: [],
        widgetOps: [],
        emitOps: [],
        edgeOps: [],
        logs: [],
        error: `Worker 脚本执行超时（超过 ${timeoutMs / 1000}s 已终止）`,
      });
    }, timeoutMs);

    try {
      const blob = new Blob([removeApiStripLoop(bootstrapCode)], { type: 'application/javascript' });
      blobUrl = URL.createObjectURL(blob);
      worker = new Worker(blobUrl);
      worker.onmessage = (ev: MessageEvent) => {
        finish(normalizeResult(ev.data as Partial<SandboxExecutionResult>, initialVars, isSafeVarKey));
      };
      worker.onerror = (ev: ErrorEvent) => {
        finish({
          ok: false,
          updatedVars: initialVars,
          annotationOps: [],
          widgetOps: [],
          emitOps: [],
          edgeOps: [],
          logs: [],
          error: ev.message || 'Worker 执行异常',
        });
      };
      worker.postMessage(payload);
    } catch (err) {
      finish({
        ok: false,
        updatedVars: initialVars,
        annotationOps: [],
        widgetOps: [],
        emitOps: [],
        edgeOps: [],
        logs: [],
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });
}
