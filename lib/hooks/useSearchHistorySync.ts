/**
 * useSearchHistorySync - Cross-device search history sync.
 *
 * Server-authoritative model (same as MoonTVPlus):
 *  - pulls the cloud list once per profile on mount / session change and
 *    REPLACES the local store with it (so deletions on one device converge
 *    on every other device);
 *  - watches local store changes and pushes the *diff* (added/updated
 *    queries via POST, removed queries via DELETE) on a short debounce —
 *    never a blind full-list overwrite;
 *  - every network error is swallowed: the local Zustand + localStorage
 *    store keeps working and the next pull converges.
 *
 * Trade-off (mirrors MoonTVPlus): a query typed while offline/unsynced can
 * be dropped by the next server-authoritative pull. Search keywords are
 * low-value and small (max 20), so this is acceptable.
 */

import { useCallback, useEffect, useRef } from 'react';
import { useSearchHistoryStore } from '@/lib/store/search-history-store';
import { getProfileId } from '@/lib/store/auth-store';
import {
  extractSearchHistoryItems,
  searchQueryKey,
} from '@/lib/search-history/sync-utils';
import type { SearchHistoryItem } from '@/lib/store/search-history-store';

const PUSH_DEBOUNCE_MS = 3_000;
const PULL_RETRY_MS = 30_000;
const MAX_PULL_RETRIES = 2;

export function useSearchHistorySync() {
  const prevRef = useRef<Map<string, SearchHistoryItem>>(new Map());
  const hasPulledRef = useRef(false);
  const pullRetriesRef = useRef(0);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const profileRef = useRef('');
  const disposedRef = useRef(false);

  /** Pull the server-authoritative list and replace the local store. */
  const pullFromCloud = useCallback(async () => {
    const profileId = getProfileId();
    if (!profileId || disposedRef.current) return;

    try {
      const response = await fetch('/api/user/search-history');
      if (!response.ok) throw new Error(`HTTP ${response.status}`);

      const result: unknown = await response.json();
      const items =
        result && typeof result === 'object' && (result as { success?: unknown }).success
          ? extractSearchHistoryItems((result as { data?: unknown }).data)
          : [];

      useSearchHistoryStore.getState().importSearchHistory(items);
      prevRef.current = new Map(items.map((item) => [searchQueryKey(item.query), item]));
      pullRetriesRef.current = 0;
    } catch {
      // API/Redis error — local history keeps working untouched.
      if (
        !disposedRef.current &&
        getProfileId() === profileId &&
        pullRetriesRef.current < MAX_PULL_RETRIES
      ) {
        pullRetriesRef.current += 1;
        retryRef.current = setTimeout(() => {
          retryRef.current = null;
          void pullFromCloud();
        }, PULL_RETRY_MS);
      }
    }
  }, []);

  /** Push the local diff (added/updated vs removed) to the server. */
  const syncDiff = useCallback(async () => {
    const profileId = getProfileId();
    if (!profileId || disposedRef.current) return;

    const current = useSearchHistoryStore.getState().searchHistory;
    const curMap = new Map(current.map((item) => [searchQueryKey(item.query), item]));
    const prevMap = prevRef.current;

    const added: SearchHistoryItem[] = [];
    for (const [key, item] of curMap) {
      const prev = prevMap.get(key);
      if (!prev || prev.timestamp !== item.timestamp) added.push(item);
    }
    const removed: string[] = [];
    for (const key of prevMap.keys()) {
      if (!curMap.has(key)) removed.push(key);
    }

    if (added.length === 0 && removed.length === 0) return;

    try {
      if (removed.length > 0) {
        const response = await fetch('/api/user/search-history', {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ queries: removed }),
        });
        if (!response.ok) return;
      }
      if (added.length > 0) {
        const response = await fetch('/api/user/search-history', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ items: added }),
        });
        if (!response.ok) return;
      }
      // Only mark as synced when every request succeeded, so a failure keeps
      // the diff pending for the next debounce tick / pull.
      prevRef.current = curMap;
    } catch {
      // network failure — local history keeps working; next pull converges
    }
  }, []);

  /** Debounced diff push triggered by every store change. */
  const scheduleSync = useCallback(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      debounceRef.current = null;
      void syncDiff();
    }, PUSH_DEBOUNCE_MS);
  }, [syncDiff]);

  useEffect(() => {
    disposedRef.current = false;
    profileRef.current = getProfileId();
    prevRef.current = new Map(
      useSearchHistoryStore.getState().searchHistory.map((item) => [searchQueryKey(item.query), item])
    );

    const runInitialPull = () => {
      const profileId = getProfileId();
      if (!profileId || hasPulledRef.current) return;
      hasPulledRef.current = true;
      void pullFromCloud();
    };

    const handleSessionChange = () => {
      const profileId = getProfileId();
      if (profileId === profileRef.current) return;

      profileRef.current = profileId;
      hasPulledRef.current = false;
      pullRetriesRef.current = 0;

      if (debounceRef.current) {
        clearTimeout(debounceRef.current);
        debounceRef.current = null;
      }
      if (retryRef.current) {
        clearTimeout(retryRef.current);
        retryRef.current = null;
      }

      prevRef.current = new Map(
        useSearchHistoryStore.getState().searchHistory.map((item) => [searchQueryKey(item.query), item])
      );

      if (profileId) {
        hasPulledRef.current = true;
        void pullFromCloud();
      }
    };

    runInitialPull();
    window.addEventListener('kvideo-session-changed', handleSessionChange);

    const unsubscribe = useSearchHistoryStore.subscribe(() => {
      scheduleSync();
    });

    return () => {
      disposedRef.current = true;
      window.removeEventListener('kvideo-session-changed', handleSessionChange);
      unsubscribe();
      if (debounceRef.current) clearTimeout(debounceRef.current);
      if (retryRef.current) clearTimeout(retryRef.current);
    };
  }, [pullFromCloud, scheduleSync]);

  return null;
}
