/**
 * @file CanvasModalsOverlay.tsx
 * @description 全局搜索、快捷添加、协同房间、保存密钥及插件浮层
 * （零 props；v155 起直接经 `useCanvasStore` 细粒度订阅弹窗与房间状态）。
 */
import React, { Suspense, lazy } from 'react';
import { QuickAddMenu } from './QuickAddMenu';
import { RoomCollabModal, SaveKeyModal } from './CanvasDialogs';
import { CanvasPluginOverlays } from './CanvasPluginOverlays';
import { OfflineConflictModal } from './OfflineConflictModal';
import { useCanvasActions, useCanvasUi } from './CanvasWorkspaceContext';
import { useCanvasStore } from '../store/canvasStore';

const SearchJumpModal = lazy(() =>
  import('./SearchJumpModal').then((m) => ({ default: m.SearchJumpModal }))
);

export const CanvasModalsOverlay: React.FC = () => {
  const searchOpen = useCanvasStore((s) => s.searchOpen);
  const quickAddPos = useCanvasStore((s) => s.quickAddPos);
  const roomModalOpen = useCanvasStore((s) => s.roomModalOpen);
  const roomName = useCanvasStore((s) => s.roomName);
  const rawRoomStatus = useCanvasStore((s) => s.roomStatus);
  const saveModalOpen = useCanvasStore((s) => s.saveModalOpen);

  const { allTemplates, roomWsUrl, saveKeyInput, saveKeyError, isSavingBase } = useCanvasUi();
  const {
    onSelectQuickAdd,
    onCloseQuickAdd,
    onCloseSearch,
    onJumpToPoint,
    onChangeRoomWsUrl,
    onChangeRoomName,
    onDisconnectRoom,
    onCloseRoomModal,
    onConnectRoom,
    onChangeSaveKey,
    onOpenHistoryFromSave,
    onCloseSaveModal,
    onSaveToBackend,
    getSearchTargets,
  } = useCanvasActions();

  const searchTargets = searchOpen ? getSearchTargets() : null;
  const roomStatus = rawRoomStatus === 'offline' ? 'disconnected' : rawRoomStatus;

  return (
    <>
      {quickAddPos && (
        <QuickAddMenu
          open={Boolean(quickAddPos)}
          screenX={quickAddPos.screenX}
          screenY={quickAddPos.screenY}
          templates={allTemplates}
          onSelect={onSelectQuickAdd}
          onClose={onCloseQuickAdd}
        />
      )}

      {searchOpen && searchTargets && (
        <Suspense fallback={null}>
          <SearchJumpModal
            open={searchOpen}
            nodes={searchTargets.nodes}
            annotations={searchTargets.annotations}
            onClose={onCloseSearch}
            onJumpToPoint={onJumpToPoint}
          />
        </Suspense>
      )}

      <RoomCollabModal
        open={roomModalOpen}
        roomWsUrl={roomWsUrl}
        roomName={roomName}
        roomStatus={roomStatus}
        onChangeWsUrl={onChangeRoomWsUrl}
        onChangeRoomName={onChangeRoomName}
        onDisconnect={onDisconnectRoom}
        onClose={onCloseRoomModal}
        onConnect={onConnectRoom}
      />

      <SaveKeyModal
        open={saveModalOpen}
        saveKeyInput={saveKeyInput}
        saveKeyError={saveKeyError}
        isSavingBase={isSavingBase}
        onChangeSaveKey={onChangeSaveKey}
        onOpenHistory={onOpenHistoryFromSave}
        onClose={onCloseSaveModal}
        onSave={onSaveToBackend}
      />

      <OfflineConflictModal />
      <CanvasPluginOverlays />
    </>
  );
};
