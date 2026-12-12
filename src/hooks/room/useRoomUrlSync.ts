/**
 * @file useRoomUrlSync.ts
 * @description 同步浏览器地址栏房间路径与前进/后退 popstate，从 `src/App.tsx` 抽离。
 */
import { useEffect, type Dispatch, type SetStateAction } from 'react';
import { buildBrowserRoomUrl, extractRoomPathFromBrowserLocation } from '../../core/sync/roomPath';

export function useRoomUrlSync(roomName: string, setRoomName: Dispatch<SetStateAction<string>>) {
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const nextUrl = buildBrowserRoomUrl(roomName, import.meta.env.BASE_URL, window.location.search, window.location.hash);
    const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (currentUrl !== nextUrl) {
      try {
        window.history.replaceState(null, '', nextUrl);
      } catch {
        // 某些嵌入式沙箱不允许 replaceState 时静默忽略
      }
    }
  }, [roomName]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onPopState = () => {
      setRoomName(
        extractRoomPathFromBrowserLocation(window.location.pathname, import.meta.env.BASE_URL, window.location.search)
      );
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [setRoomName]);
}
