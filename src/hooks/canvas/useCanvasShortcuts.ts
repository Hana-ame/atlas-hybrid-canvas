/**
 * @file useCanvasShortcuts.ts
 * @description 画布全局快捷键 Hook：
 * - Ctrl/Cmd+K：全局搜索跳转
 * - Ctrl/Cmd+Z / Ctrl/Cmd+Y / Ctrl/Cmd+Shift+Z：撤销 / 重做
 * - Ctrl/Cmd+D：复制当前选中节点
 * - Delete / Backspace：删除当前选中节点 / 注释 / 连线（非输入态）
 * - F / 0：适配全部视图（非输入态）
 * - Escape：取消选中并关闭浮层
 */

import { useEffect } from 'react';

export interface CanvasShortcutsOptions {
  onToggleSearch: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onDuplicateSelected?: () => void;
  onDeleteSelected?: () => void;
  onFitView?: () => void;
  onEscape?: () => void;
}

export function dispatchCanvasShortcutKey(e: KeyboardEvent, options: CanvasShortcutsOptions): void {
  if (e.isComposing || e.defaultPrevented) return;
  const { onToggleSearch, onUndo, onRedo, onDuplicateSelected, onDeleteSelected, onFitView, onEscape } = options;
  const target = e.target as HTMLElement | null;
  const tag = target?.tagName;
  const isEditing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'OPTION' || target?.isContentEditable;
  const mod = e.ctrlKey || e.metaKey;
  const key = e.key.toLowerCase();

  if (key === 'escape') {
    onEscape?.();
    return;
  }

  if (mod && !e.altKey && !e.shiftKey && key === 'k') {
    e.preventDefault();
    if (!e.repeat) onToggleSearch();
    return;
  }

  if (isEditing) return;

  if (mod) {
    if (key === 'z' && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      onUndo();
    } else if ((key === 'y' || (key === 'z' && e.shiftKey)) && !e.altKey) {
      e.preventDefault();
      onRedo();
    } else if (!e.altKey && !e.shiftKey && key === 'd' && onDuplicateSelected) {
      e.preventDefault();
      if (!e.repeat) onDuplicateSelected();
    }
    return;
  }

  if (!e.altKey && (key === 'delete' || key === 'backspace') && onDeleteSelected) {
    e.preventDefault();
    if (!e.repeat) onDeleteSelected();
    return;
  }

  if (!e.altKey && !e.shiftKey && (key === 'f' || key === '0') && onFitView) {
    e.preventDefault();
    if (!e.repeat) onFitView();
  }
}

export function useCanvasShortcuts({
  onToggleSearch,
  onUndo,
  onRedo,
  onDuplicateSelected,
  onDeleteSelected,
  onFitView,
  onEscape,
}: CanvasShortcutsOptions): void {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      dispatchCanvasShortcutKey(e, {
        onToggleSearch, onUndo, onRedo, onDuplicateSelected, onDeleteSelected, onFitView, onEscape,
      });
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onToggleSearch, onUndo, onRedo, onDuplicateSelected, onDeleteSelected, onFitView, onEscape]);
}
