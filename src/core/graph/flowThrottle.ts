/**
 * @file flowThrottle.ts
 * @description 画布流光动画的全局节流器：单一低频时钟替代多条并行的无限 CSS 动画。
 *
 * 背景：React Flow 自带样式对 `.react-flow__edge.animated path` 施加
 * `animation: dashdraw 0.5s linear infinite`，`src/index.css` 的 `.atlas-wire-flowing`
 * 也是无限动画。只要有一条 `animated: true`（显式开启 / 悬停高亮）或待签收令牌连线
 * 出现在可视区，浏览器就会以屏幕刷新率（约 60fps）无限重绘这些 SVG 路径，页面永不
 * 空闲——实测单条虚线边即可把渲染进程 + GPU 进程长期顶在 20%~30% CPU，软件光栅化
 * 环境下更高。
 *
 * 方案：`src/index.css` 关闭上述原生无限动画，把 `stroke-dashoffset` 改成读取 CSS
 * 变量 `--atlas-flow-offset`；本模块只维护一个全局 `setInterval` 时钟，按
 * `FLOW_THROTTLE_FPS`（默认 8fps）统一推进这个变量，所有流光路径共用同一相位：
 *
 * - 全局唯一：无论可视区有多少条连线，重绘频率上限都是 8fps（60fps → 8fps）；
 * - 无流光元素（`.react-flow__edge.animated` 等）时不写变量 → 零重绘、零开销；
 * - 变量只写在承载流光路径的最近 `<svg>` 容器上（不是 documentElement）：自定义属性
 *   会继承，写在根元素上每次变化都会让整页样式重算，而写在这几棵 SVG 上只重算连线子树；
 * - 标签页不可见时跳过写入（后台定时器本身也会被浏览器降频）；
 * - 系统开启「减弱动态效果」（prefers-reduced-motion: reduce）时不安装，虚线保持静止。
 */

/** 全局流光帧率上限（fps）：故意取低值，只为保留「流动」的视觉提示，不追求顺滑。 */
export const FLOW_THROTTLE_FPS = 8;

/** 全局时钟的定时间隔（ms），由 FLOW_THROTTLE_FPS 推出。 */
export const FLOW_TICK_INTERVAL_MS = Math.round(1000 / FLOW_THROTTLE_FPS);

/** 每一拍推进的虚线偏移（px）：8fps × 3px ≈ 24px/s，与原先 20~34px/s 的流速接近。 */
export const FLOW_OFFSET_STEP_PX = 3;

/**
 * 偏移量回绕周期（px）：取 5 / 6 / 10 / 11 / 12 的公倍数——对应 React Flow 的
 * `stroke-dasharray: 5`、`.atlas-wire-flowing` 的 `6 6`（周期 12）以及
 * `resolveEdgeStrokeDasharray()` 可能给出的 `7 4`（周期 11）、`6 4`（周期 10）、`2 4`（周期 6）。
 * 回绕时偏移量的跳变恰好是各虚线周期的整数倍，视觉上不会出现相位跳变。
 */
export const FLOW_OFFSET_WRAP_PX = 2640;

/** 流光偏移写入的 CSS 自定义属性名（写在 SVG 宿主上，由其中的流光路径继承）。 */
export const FLOW_OFFSET_CSS_VAR = '--atlas-flow-offset';

/**
 * 判定「当前页面存在流光元素」的选择器。与 `src/index.css` 中关闭原生动画的三组选择器一一对应：
 * - `.react-flow__edge.animated path`：React Flow 给 `animated: true`（显式开启、悬停高亮或待签收）的边加的类；
 * - `.react-flow__connection .animated`：拖拽连线时的连接线（React Flow 自带样式同款选择器）；
 * - `.atlas-wire-flowing`：`ControllableEdge` 在选中/悬停或待签收令牌时的白色流光层。
 */
export const FLOW_ANIMATED_SELECTOR =
  '.react-flow__edge.animated path, .react-flow__connection .animated, .atlas-wire-flowing';

/**
 * 第 `tick` 拍对应的 `stroke-dashoffset` 值（px，恒 ≤ 0：负偏移让虚线沿连线方向前进）。
 *
 * 非法或非正输入一律回 0，避免把 NaN / Infinity 写进 CSS 变量。
 * 按 `FLOW_OFFSET_WRAP_PX` 取模，长时间运行不会把数值攒成天文数字。
 */
export function calcFlowOffsetPx(tick: number): number {
  if (!Number.isFinite(tick) || tick <= 0) return 0;
  const wrapped = (Math.floor(tick) * FLOW_OFFSET_STEP_PX) % FLOW_OFFSET_WRAP_PX;
  return wrapped === 0 ? 0 : -wrapped;
}

/**
 * 收集当前承载流光路径的 `<svg>` 宿主（去重）。没有流光元素时返回空数组。
 * 变量写在这些宿主上而不是 documentElement：只让连线所在的 SVG 子树重算样式。
 */
function collectFlowSvgHosts(): SVGElement[] {
  const hosts = new Set<SVGElement>();
  const animated = document.querySelectorAll(FLOW_ANIMATED_SELECTOR);
  for (const el of animated) {
    const host = el.closest('svg');
    if (host) hosts.add(host as SVGElement);
  }
  return Array.from(hosts);
}

let activeTimer: ReturnType<typeof setInterval> | null = null;

/**
 * 安装全局流光节流时钟（幂等：重复调用只保留第一个时钟）。
 *
 * 返回卸载函数；SSR / 非浏览器环境 / 开启减弱动态效果时为空操作。
 * 应在应用入口（`src/main.tsx`）调用一次。
 */
export function installFlowThrottle(): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return () => {};
  if (activeTimer !== null) return () => {};

  try {
    if (typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return () => {};
    }
  } catch {
    // matchMedia 在某些嵌入式 WebView 下会抛错：当作未开启减弱动效，继续安装。
  }

  let tick = 0;
  const timer = setInterval(() => {
    // 标签页不可见时跳过：省掉无意义的样式写入，回到前台自动续上相位。
    if (typeof document.visibilityState === 'string' && document.visibilityState === 'hidden') return;
    // 页面里没有任何流光元素：不写 CSS 变量 → 不触发任何重绘，页面彻底静止。
    const hosts = collectFlowSvgHosts();
    if (hosts.length === 0) return;
    tick += 1;
    const offset = `${calcFlowOffsetPx(tick)}px`;
    for (const host of hosts) host.style.setProperty(FLOW_OFFSET_CSS_VAR, offset);
  }, FLOW_TICK_INTERVAL_MS);

  activeTimer = timer;
  return () => {
    if (activeTimer === timer) {
      clearInterval(timer);
      activeTimer = null;
    }
  };
}