import type { CardRecord, CardState, EdgeRecord, RoomSnapshot } from './types';

export type StoreListener = (snapshot: RoomSnapshot) => void;

/**
 * Canvas 内存唯一真值 Store：
 * - 单份 cards(state + vars) + edges
 * - 无 defaultVars / runtimeVars / overlay 三层拆分
 * - 状态变更统一通知渲染层与持久化通道（IndexedDB + Room API）
 */
export class CanvasStore {
  private snapshot: RoomSnapshot;
  private listeners = new Set<StoreListener>();

  constructor(initial: RoomSnapshot) {
    this.snapshot = structuredClone(initial);
  }

  getSnapshot(): RoomSnapshot {
    return this.snapshot;
  }

  getCard(cardId: string): CardRecord | undefined {
    return this.snapshot.cards[cardId];
  }

  subscribe(listener: StoreListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    this.snapshot = {
      ...this.snapshot,
      updatedAt: new Date().toISOString(),
    };
    for (const listener of this.listeners) {
      listener(this.snapshot);
    }
  }

  replaceSnapshot(next: RoomSnapshot): void {
    this.snapshot = structuredClone(next);
    this.emit();
  }

  upsertCard(card: CardRecord): void {
    this.snapshot = {
      ...this.snapshot,
      cards: {
        ...this.snapshot.cards,
        [card.id]: {
          ...structuredClone(card),
          updatedAt: new Date().toISOString(),
        },
      },
    };
    this.emit();
  }

  deleteCard(cardId: string): void {
    const nextCards = { ...this.snapshot.cards };
    delete nextCards[cardId];
    const nextEdges = this.snapshot.edges.filter(
      (e) => e.source !== cardId && e.target !== cardId
    );
    this.snapshot = {
      ...this.snapshot,
      cards: nextCards,
      edges: nextEdges,
    };
    this.emit();
  }

  patchCardState(cardId: string, patch: Partial<CardState>): void {
    const cur = this.snapshot.cards[cardId];
    if (!cur) return;
    this.snapshot = {
      ...this.snapshot,
      cards: {
        ...this.snapshot.cards,
        [cardId]: {
          ...cur,
          state: { ...cur.state, ...patch },
          updatedAt: new Date().toISOString(),
        },
      },
    };
    this.emit();
  }

  /**
   * 写入单份 vars；若 vars 内包含保留外观键（title/color/category），同步映射回 state。
   */
  patchCardVars(cardId: string, patch: Record<string, unknown>, removeKeys?: string[]): void {
    const cur = this.snapshot.cards[cardId];
    if (!cur) return;

    const nextVars: Record<string, unknown> = { ...cur.vars, ...patch };
    if (removeKeys) {
      for (const k of removeKeys) delete nextVars[k];
    }

    const statePatch: Partial<CardState> = {};
    if (typeof patch.title === 'string') statePatch.title = patch.title;
    if (typeof patch.category === 'string') statePatch.category = patch.category;
    if (typeof patch.color === 'string' && patch.color.trim()) statePatch.color = patch.color.trim();

    this.snapshot = {
      ...this.snapshot,
      cards: {
        ...this.snapshot.cards,
        [cardId]: {
          ...cur,
          state: Object.keys(statePatch).length > 0 ? { ...cur.state, ...statePatch } : cur.state,
          vars: nextVars,
          updatedAt: new Date().toISOString(),
        },
      },
    };
    this.emit();
  }

  setEdges(edges: EdgeRecord[]): void {
    this.snapshot = {
      ...this.snapshot,
      edges: structuredClone(edges),
    };
    this.emit();
  }

  /** 获取下游开启自动重算的卡片 ID 列表 */
  getAutoRecomputeDownstreamIds(sourceCardId: string): string[] {
    const ids = new Set<string>();
    for (const edge of this.snapshot.edges) {
      if (edge.source !== sourceCardId) continue;
      const target = this.snapshot.cards[edge.target];
      if (target?.state.autoRecompute) {
        ids.add(target.id);
      }
    }
    return [...ids];
  }
}
