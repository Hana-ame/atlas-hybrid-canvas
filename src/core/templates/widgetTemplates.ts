/**
 * @file widgetTemplates.ts
 * @description 模板库统一导出入口（内部按速查脚本、内置模板集、自定义模板持久化拆分）。
 */
export {
  USAGE_CHEATSHEET_SCRIPT,
  USAGE_CHEATSHEET_DEFAULT_VARS,
  REACTIVE_ONCHANGE_SCRIPT,
  REACTIVE_ONCHANGE_DEFAULT_VARS,
} from './cheatsheetScript';
export { BUILTIN_TEMPLATES } from './builtinTemplates';
export {
  loadCustomTemplates,
  saveCustomTemplates,
  nodeToCustomTemplate,
} from './customTemplatesStore';
