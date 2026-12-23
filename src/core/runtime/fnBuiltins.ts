/**
 * @file fnBuiltins.ts
 * @description pi-runner `/fn` 自带函数清单与纯中文说明（已核对仓库 elyfn-functions 目录与线上 GET /fn/catalog）。
 *
 * 已核对的自带函数：
 * - POST /fn/setup/check-pi-env  ：宿主运行环境自检（Node / pi / bwrap / gh），入参可传 { dryRun: true }
 * - POST /fn/setup/install-pi    ：安装智能助手命令行（有副作用：会执行 npm install -g），界面不提供一键选择
 * - POST /fn/atlas-canvas/smoke  ：回声测试，把入参原样作为 result 返回
 * - POST /fn/atlas-test/probe    ：连通性探测，读取入参 x 返回 ping = x + 1 与一条日志
 *
 * 按钮块选中这里的任意一项后，点击按钮统一以 POST 请求调用 `POST /fn/<folder>/<name>` 执行。
 */

import { resolveNativeFnEndpoint } from './backendScriptClient';

export interface FnBuiltinPreset {
  /** 规范化后的 /fn 路径，例如 /fn/setup/check-pi-env */
  path: string;
  /** 界面按钮上的纯中文短标签 */
  label: string;
  /** 完整中文说明（入参、行为与返回） */
  hint: string;
}

export const FN_BUILTIN_PRESETS: FnBuiltinPreset[] = [
  {
    path: '/fn/setup/check-pi-env',
    label: '环境自检',
    hint: '检查 Node、智能助手、沙箱与代码仓库命令行是否就绪，并返回各项是否可用及版本号',
  },
  {
    path: '/fn/atlas-canvas/smoke',
    label: '回声测试',
    hint: '把请求内容原样放进结果返回，用于确认后端函数链路是否通畅',
  },
  {
    path: '/fn/atlas-test/probe',
    label: '连通性探测',
    hint: '读取节点变量 x，返回加一后的结果与一条日志，用于快速确认运行链路',
  },
];

export function findFnBuiltinPreset(fnPath: unknown): FnBuiltinPreset | undefined {
  const normalized = resolveNativeFnEndpoint(fnPath);
  if (!normalized) return undefined;
  return FN_BUILTIN_PRESETS.find((preset) => preset.path === normalized);
}