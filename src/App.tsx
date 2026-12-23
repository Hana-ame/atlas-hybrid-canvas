import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CanvasView } from './canvas/CanvasView';
import { CardEditor } from './components/CardEditor';
import { CardPreview } from './components/CardPreview';
import { RoomItemsAndHistoryDrawer } from './components/RoomItemsAndHistoryDrawer';
import { TemplateDrawer } from './components/TemplateDrawer';
import { AssistantBus, type AssistantLogEntry } from './core/assistant';
import { toGrid } from './core/contentFlowOps';
import type { CordisContext } from './core/cordis';
import { uid } from './core/presets';
import { CanvasStore } from './core/store';
import { loadRoomFromIndexedDb, saveRoomToIndexedDb } from './core/sync/idb';
import { RoomClient, type RoomHistoryItem } from './core/sync/roomClient';
import type { CardRecord, RoomSnapshot } from './core/types';
import { createAtlasCordisContext, createInitialCardsFromCordis } from './plugins/bootstrap';

type ViewMode = 'canvas' | 'preview' | 'editor';

const DEFAULT_ROOM_ID = 'main';

export const App: React.FC = () => {
  const cordisRef = useRef<CordisContext | null>(null);
  const storeRef = useRef<CanvasStore | null>(null);
  const assistantRef = useRef<AssistantBus | null>(null);
  const roomClientRef = useRef<RoomClient | null>(null);

  if (!cordisRef.current) {
    cordisRef.current = createAtlasCordisContext();
  }
  if (!storeRef.current) {
    storeRef.current = new CanvasStore({
      roomId: DEFAULT_ROOM_ID,
      title: 'Atlas Canvas v2',
      cards: createInitialCardsFromCordis(cordisRef.current),
      edges: [
        {
          id: 'edge-init-1',
          source: 'card-approval',
          sourcePort: 'out-1',
          target: 'card-pi',
          targetPort: 'in-1',
        },
      ],
      updatedAt: new Date().toISOString(),
    });
  }
  if (!assistantRef.current) {
    assistantRef.current = new AssistantBus(storeRef.current);
  }
  if (!roomClientRef.current) {
    roomClientRef.current = new RoomClient();
  }

  const cordis = cordisRef.current;
  const store = storeRef.current;
  const assistant = assistantRef.current;
  const roomClient = roomClientRef.current;

  const [snapshot, setSnapshot] = useState<RoomSnapshot>(() => store.getSnapshot());
  const [logs, setLogs] = useState<AssistantLogEntry[]>([]);
  const [toast, setToast] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>('canvas');
  const [selectedCardId, setSelectedCardId] = useState<string>('card-approval');
  const [selectedBlockId, setSelectedBlockId] = useState<string | null>('b-ok');
  const [templateOpen, setTemplateOpen] = useState(false);
  const [customTemplates, setCustomTemplates] = useState<CardRecord[]>([]);
  const [rightDrawer, setRightDrawer] = useState<'items' | 'history' | null>(null);
  const [history, setHistory] = useState<RoomHistoryItem[]>([]);
  const [dark, setDark] = useState<boolean>(() => {
    try {
      return localStorage.getItem('atlas-v2-theme') === 'dark';
    } catch {
      return false;
    }
  });

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 2400);
  };

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    try {
      localStorage.setItem('atlas-v2-theme', dark ? 'dark' : 'light');
    } catch {
      // ignore
    }
  }, [dark]);

  useEffect(() => {
    let saveTimer: ReturnType<typeof setTimeout> | null = null;
    const roomId = snapshot.roomId;

    void (async () => {
      const local = await loadRoomFromIndexedDb(roomId);
      if (local && Object.keys(local.cards).length > 0) {
        store.replaceSnapshot(local);
      }
      try {
        const remote = await roomClient.loadRoom(roomId);
        if (remote && Object.keys(remote.cards).length > 0) {
          store.replaceSnapshot(remote);
        }
      } catch {
        // 离线或无后端时继续用本地内存 + IndexedDB
      }
    })();

    const unsubStore = store.subscribe((next) => {
      setSnapshot(next);
      void saveRoomToIndexedDb(next);
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        void roomClient.saveRoom(next).catch(() => {});
      }, 300);
    });

    const unsubAssistant = assistant.subscribe((nextLogs, latest) => {
      setLogs(nextLogs);
      if (latest) {
        showToast(latest.ok ? latest.message || `已完成 ${latest.action}` : latest.error || '请求失败');
      }
    });

    roomClient.connectWs(roomId, (remoteSnap) => {
      store.replaceSnapshot(remoteSnap);
    });

    return () => {
      if (saveTimer) clearTimeout(saveTimer);
      unsubStore();
      unsubAssistant();
      roomClient.disconnectWs();
    };
  }, [store, assistant, roomClient, snapshot.roomId]);

  const activeCard = useMemo(() => {
    return snapshot.cards[selectedCardId] ?? Object.values(snapshot.cards)[0] ?? null;
  }, [snapshot.cards, selectedCardId]);

  const handleSelectCard = (cardId: string) => {
    setSelectedCardId(cardId);
    const c = snapshot.cards[cardId];
    if (c) {
      const first = toGrid(c.state.contents).flat()[0];
      setSelectedBlockId(first?.id ?? null);
    }
  };

  const handleCloneRoom = async () => {
    const newId = `${snapshot.roomId}-copy-${Date.now().toString(36).slice(-4)}`;
    try {
      await roomClient.saveRoom(snapshot);
      const cloned = await roomClient.cloneRoom(snapshot.roomId, newId);
      store.replaceSnapshot(cloned);
      showToast(`已克隆到房间 ${cloned.roomId}`);
    } catch {
      const localClone: RoomSnapshot = {
        ...structuredClone(snapshot),
        roomId: newId,
        title: `${snapshot.title} (副本)`,
        updatedAt: new Date().toISOString(),
      };
      store.replaceSnapshot(localClone);
      showToast(`已在本地克隆到房间 ${newId}`);
    }
  };

  const handleDownloadRoom = () => {
    const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${snapshot.roomId}.atlas.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast(`已下载 ${snapshot.roomId}.atlas.json`);
  };

  const handleOpenHistory = async () => {
    setRightDrawer('history');
    const items = await roomClient.getHistory(snapshot.roomId);
    setHistory(items);
  };

  const handleRollback = async (rev: number, cardId?: string) => {
    try {
      const rolled = await roomClient.rollbackRoom(snapshot.roomId, rev, cardId);
      store.replaceSnapshot(rolled);
      setHistory(await roomClient.getHistory(snapshot.roomId));
      showToast(cardId ? `已将卡片回滚至 rev#${rev}` : `已将房间回滚至 rev#${rev}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '回滚失败');
    }
  };

  return (
    <div className="flex h-screen flex-col bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-4 py-2 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center gap-2">
          <span className="h-2.5 w-2.5 rounded-full bg-blue-600" />
          <span className="text-sm font-semibold">Atlas Canvas v2</span>
          <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-500 dark:bg-slate-800 dark:text-slate-400">
            room: {snapshot.roomId}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <button
            type="button"
            onClick={() => setTemplateOpen((v) => !v)}
            className="rounded-md border border-slate-200 bg-white px-2.5 py-1 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700"
          >
            模板抽屉
          </button>
          <button
            type="button"
            onClick={() => setRightDrawer((d) => (d === 'items' ? null : 'items'))}
            className="rounded-md border border-slate-200 bg-white px-2.5 py-1 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700"
          >
            组件条目
          </button>
          <button
            type="button"
            onClick={() => void handleOpenHistory()}
            className="rounded-md border border-slate-200 bg-white px-2.5 py-1 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700"
          >
            历史/回滚
          </button>
          <button
            type="button"
            onClick={() => void handleCloneRoom()}
            className="rounded-md border border-slate-200 bg-white px-2.5 py-1 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700"
          >
            克隆房间
          </button>
          <button
            type="button"
            onClick={handleDownloadRoom}
            className="rounded-md border border-slate-200 bg-white px-2.5 py-1 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700"
          >
            下载房间
          </button>
          <button
            type="button"
            onClick={() => setDark((d) => !d)}
            className="rounded-md border border-slate-200 bg-white px-2.5 py-1 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700"
          >
            {dark ? '浅色' : '暗黑'}
          </button>

          <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 dark:border-slate-700 dark:bg-slate-800">
            {(
              [
                ['canvas', '画布 + 编辑'],
                ['preview', '仅预览'],
                ['editor', '仅编辑'],
              ] as const
            ).map(([mode, label]) => (
              <button
                key={mode}
                type="button"
                onClick={() => setViewMode(mode)}
                className={`rounded-md px-2 py-1 ${
                  viewMode === mode
                    ? 'bg-white font-medium text-slate-900 shadow-xs dark:bg-slate-700 dark:text-white'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </header>

      <main className="flex min-h-0 flex-1">
        {viewMode === 'canvas' && (
          <>
            <div className="min-w-0 flex-1">
              <CanvasView
                cards={snapshot.cards}
                edges={snapshot.edges}
                cordis={cordis}
                selectedCardId={activeCard?.id ?? null}
                selectedBlockId={selectedBlockId}
                onSelectCard={handleSelectCard}
                onSelectBlock={(cid, bid) => {
                  setSelectedCardId(cid);
                  setSelectedBlockId(bid);
                }}
                onMoveCard={(cid, x, y) => store.patchCardState(cid, { x, y })}
                onConnectEdge={(edge) => store.setEdges([...snapshot.edges, edge])}
                onVarChange={(cid, k, v) => store.patchCardVars(cid, { [k]: v })}
                onDispatch={(req) => void assistant.dispatch(req)}
              />
            </div>
            {activeCard && (
              <aside className="w-[380px] shrink-0 overflow-y-auto border-l border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-900/70">
                <CardEditor
                  card={activeCard}
                  cordis={cordis}
                  selectedBlockId={selectedBlockId}
                  assistantLogs={logs}
                  onSelectBlock={setSelectedBlockId}
                  onPatchState={(patch) => store.patchCardState(activeCard.id, patch)}
                  onPatchVars={(patch, rm) => store.patchCardVars(activeCard.id, patch, rm)}
                />
              </aside>
            )}
          </>
        )}

        {viewMode === 'preview' && activeCard && (
          <div className="dot-grid flex flex-1 items-center justify-center p-8">
            <div className="w-full max-w-[360px]">
              <CardPreview
                card={activeCard}
                cordis={cordis}
                selectedBlockId={selectedBlockId}
                showPortDots
                onSelectBlock={setSelectedBlockId}
                onVarChange={(k, v) => store.patchCardVars(activeCard.id, { [k]: v })}
                onDispatch={(req) => void assistant.dispatch(req)}
              />
            </div>
          </div>
        )}

        {viewMode === 'editor' && activeCard && (
          <div className="flex flex-1 items-start justify-center overflow-y-auto bg-slate-50 p-6 dark:bg-slate-950">
            <div className="w-full max-w-[420px]">
              <CardEditor
                card={activeCard}
                cordis={cordis}
                selectedBlockId={selectedBlockId}
                assistantLogs={logs}
                onSelectBlock={setSelectedBlockId}
                onPatchState={(patch) => store.patchCardState(activeCard.id, patch)}
                onPatchVars={(patch, rm) => store.patchCardVars(activeCard.id, patch, rm)}
              />
            </div>
          </div>
        )}
      </main>

      <TemplateDrawer
        open={templateOpen}
        cordis={cordis}
        customTemplates={customTemplates}
        activeCard={activeCard}
        onClose={() => setTemplateOpen(false)}
        onInsertCard={(card) => {
          store.upsertCard(card);
          handleSelectCard(card.id);
          setTemplateOpen(false);
          showToast(`已插入「${card.state.title}」`);
        }}
        onSaveCurrentAsTemplate={() => {
          if (!activeCard) return;
          setCustomTemplates((prev) => [
            { ...structuredClone(activeCard), id: uid('tpl') },
            ...prev,
          ]);
          showToast(`已保存模板「${activeCard.state.title}」`);
        }}
        onDeleteCustomTemplate={(id) =>
          setCustomTemplates((prev) => prev.filter((x) => x.id !== id))
        }
      />

      <RoomItemsAndHistoryDrawer
        mode={rightDrawer}
        cards={snapshot.cards}
        cordis={cordis}
        activeCardId={activeCard?.id ?? null}
        history={history}
        onClose={() => setRightDrawer(null)}
        onSelectBlock={(cid, bid) => {
          setSelectedCardId(cid);
          setSelectedBlockId(bid);
          setRightDrawer(null);
        }}
        onRollback={(rev, cid) => void handleRollback(rev, cid)}
      />

      {toast && (
        <div className="pointer-events-none fixed bottom-5 left-1/2 z-50 -translate-x-1/2 rounded-full bg-slate-900 px-3.5 py-1.5 text-xs text-white shadow-lg dark:bg-slate-100 dark:text-slate-900">
          {toast}
        </div>
      )}
    </div>
  );
};
