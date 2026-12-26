/**
 * @file featureFlags.ts
 * @description 实验功能开关：核心路径（交互控件画布 / Agent 协作看板）默认可见，其余集成卡与实验模板需显式开启。
 * 可通过 URL `?experimental=1`、localStorage `atlas:experimental=1` 或构建变量 `VITE_ATLAS_EXPERIMENTAL=true` 开启。
 */

const STORAGE_KEY = 'atlas:experimental';
let runtimeOverride: boolean | null = null;

export function parseExperimentalFlag(raw: unknown): boolean {
  const norm = String(raw ?? '').trim().toLowerCase();
  return norm === 'true' || norm === '1' || norm === 'on' || norm === 'yes';
}

export function isExperimentalEnabled(): boolean {
  if (runtimeOverride !== null) return runtimeOverride;
  try {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      if (parseExperimentalFlag(params.get('experimental'))) return true;
      if (window.localStorage && parseExperimentalFlag(window.localStorage.getItem(STORAGE_KEY))) return true;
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
      if (enabled) window.localStorage.setItem(STORAGE_KEY, '1');
      else window.localStorage.removeItem(STORAGE_KEY);
    }
  } catch {
    runtimeOverride = enabled;
  }
}

/** 测试/调试用：强制覆盖或恢复环境判定。 */
export function setExperimentalOverride(value: boolean | null): void {
  runtimeOverride = value;
}