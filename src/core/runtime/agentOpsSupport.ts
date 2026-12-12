/**
 * @file agentOpsSupport.ts
 * @description Cohesive layout, script-safety, and template helpers for agentOps.
 */
export { findNonOverlappingPosition, type RectBox } from '../graph/placement';
export { validateScriptSafety, validateSingleEdgePerPort } from '../scriptSandbox';
export { BUILTIN_TEMPLATES } from '../templates/widgetTemplates';
