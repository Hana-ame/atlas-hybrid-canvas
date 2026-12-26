/**
 * @file featureFlags.ts
 * @description 实验功能开关：核心路径（交互控件画布 / Agent 协作看板）默认可见，其余集成卡与实验模板需显式开启。
 * 可通过 URL `?experimental=1`、localStorage `atlas:experimental=1` 或构建变量 `VITE_ATLAS_EXPERIMENTAL=true` 开启；
 * 用户在界面关闭后写入 localStorage `0`，会覆盖 URL/构建变量的默认开启。
 */

const STORAGE_KEY = 'atlas:experimental';
let runtimeOverride: boolean | null = null;

export function parseExperimentalFlag(raw: unknown): boolean {
  return parseOptionalExperimentalFlag(raw) === true;
}

function parseOptionalExperimentalFlag(raw: unknown): boolean | null {
  if (raw === null || raw === undefined) return null;
  const norm = String(raw).trim().toLowerCase();
  if (norm === 'true' || norm === '1' || norm === 'on' || norm === 'yes') return true;
  if (norm === 'false' || norm === '0' || norm === 'off' || norm === 'no') return false;
  return null;
}

export function isExperimentalEnabled(): boolean {
  if (runtimeOverride !== null) return runtimeOverride;
  try {
    if (typeof window !== 'undefined') {
      if (window.localStorage) {
        const stored = parseOptionalExperimentalFlag(window.localStorage.getItem(STORAGE_KEY));
        if (stored !== null) return stored;
      }
      const params = new URLSearchParams(window.location.search);
      if (parseExperimentalFlag(params.get('experimental'))) return true;
    }
  } catch {
    /* 隐私模式或非浏览器环境忽略 */
  }
  return parseExperimentalFlag((import.meta.env as Record<string, unknown> | undefined)?.VITE_ATLAS_EXPERIMENTAL);
}

export function setExperimentalEnabled(enabled: boolean): void {
  runtimeOverride = null;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(STORAGE_KEY, enabled ? '1' : '0');
    }
  } catch {
    runtimeOverride = enabled;
  }
}

/** 测试/调试用：强制覆盖或恢复环境判定。 */
export function setExperimentalOverride(value: boolean | null): void {
  runtimeOverride = value;
}