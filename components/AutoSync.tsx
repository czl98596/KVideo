'use client';

import { useEffect } from 'react';
import { useFavoritesStore } from '@/lib/store/favorites-store';
import { useCloudSync } from '@/lib/hooks/useCloudSync';
import { useConfigSync } from '@/lib/hooks/useConfigSync';
import { useHistorySync } from '@/lib/hooks/useHistorySync';
import { useSearchHistorySync } from '@/lib/hooks/useSearchHistorySync';
import { getSession } from '@/lib/store/auth-store';

// 防抖函数，防止频繁请求
function debounce<Args extends unknown[]>(fn: (...args: Args) => void, delay: number) {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  return (...args: Args) => {
    if (timeoutId) clearTimeout(timeoutId);
    timeoutId = setTimeout(() => fn(...args), delay);
  };
}

export function AutoSync() {
  const { pushToCloud, pullFromCloud } = useCloudSync();

  // Config sync (sources, settings) — works without Redis, file-based
  useConfigSync();

  // Watch history + playback progress sync — per-show timestamp merge,
  // debounced push, page-leave flush (see lib/hooks/useHistorySync.ts)
  useHistorySync();

  // Search history sync — server-authoritative pull + incremental diff push
  // (see lib/hooks/useSearchHistorySync.ts)
  useSearchHistorySync();

  useEffect(() => {
    const session = getSession();
    if (!session) return; // 未登录不进行同步

    // 1. 刚打开网页时，主动从云端拉取一次最新收藏
    pullFromCloud();

    // 2. 监听收藏数据的变化，如果数据变了，延迟 5 秒后推送到云端
    const debouncedPush = debounce(pushToCloud, 5000);

    // 注意：观看历史不再在这里同步（旧逻辑会整表覆盖云端历史），
    // 由 useHistorySync 按时间戳合并同步。
    const unsubFavorites = useFavoritesStore.subscribe(() => {
      debouncedPush();
    });

    return () => {
      unsubFavorites();
    };
  }, [pushToCloud, pullFromCloud]);

  return null; // 这是一个静默组件，不需要渲染任何UI
}
