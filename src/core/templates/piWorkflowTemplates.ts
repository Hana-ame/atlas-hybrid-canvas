/**
 * @file piWorkflowTemplates.ts
 * @description 独立共享状态特性模板：Mailbox 单卡（收发、持久化、按规则筛选均收口于同一张卡，依托 /fn 与状态持久化）。
 */
import type { BlueprintTemplate } from '../types';
import { MAILBOX_TEMPLATE } from './mailboxTemplate';

export const PI_FRONTEND_WORKFLOW_TEMPLATES: BlueprintTemplate[] = [
  MAILBOX_TEMPLATE,
];
