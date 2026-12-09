/**
 * @file CanvasModalsOverlay.tsx
 * @description 全局搜索、快捷添加、脚本信任锁、协同房间、保存密钥及插件浮层（零 props，消费双层 Context）。
 */
import React, { Suspense, lazy } from 'react';
import { QuickAddMenu } from './QuickAddMenu';
import { RoomCollabModal, SaveKeyModal } from './CanvasDialogs';
import { CanvasPluginOverlays } from './CanvasPluginOverlays';
import { useCanvasActions, useCanvasUi } from './CanvasWorkspaceContext';

const SearchJumpModal = lazy(() =>
  import('./SearchJumpModal').then((m) => ({ default: m.SearchJumpModal }))
);
const ScriptTrustModal = lazy(() =>
  import('./ScriptTrustModal').then((m) => ({ default: m.ScriptTrustModal }))
);

export const CanvasModalsOverlay: React.FC = () => {
  const {
    searchOpen,
    quickAddPos,
    allTemplates,
    trustModalState,
    roomModalOpen,
    roomWsUrl,
    roomName,
    roomStatus,
    saveModalOpen,
    saveKeyInput,
    saveKeyError,
    isSavingBase,
  } = useCanvasUi();
  const {
    onSelectQuickAdd,
    onCloseQuickAdd,
    onCloseSearch,
    onJumpToPoint,
    onKeepScriptsLocked,
    onTrustAllScripts,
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

  return (
    <>
      {searchOpen && searchTargets && (
        <Suspense fallback={null}>
          <QuickAddMenu
            open={Boolean(quickAddPos)}
            screenX={quickAddPos?.screenX ?? 120}
            screenY={quickAddPos?.screenY ?? 120}
            templates={allTemplates}
            onSelect={onSelectQuickAdd}
            onClose={onCloseQuickAdd}
          />
          <SearchJumpModal
            open={searchOpen}
            nodes={searchTargets.nodes}
            annotations={searchTargets.annotations}
            onClose={onCloseSearch}
            onJumpToPoint={onJumpToPoint}
          />
        </Suspense>
      )}

      {trustModalState.open && (
        <Suspense fallback={null}>
          <ScriptTrustModal
            open={trustModalState.open}
            sourceLabel={trustModalState.sourceLabel}
            entries={trustModalState.entries}
            onKeepLocked={onKeepScriptsLocked}
            onTrustAll={onTrustAllScripts}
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

      <CanvasPluginOverlays />
    </>
  );
};
