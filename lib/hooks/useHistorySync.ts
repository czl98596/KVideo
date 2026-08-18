/**
 * useHistorySync - Cross-device watch history + playback progress sync.
 *
 * Works with the existing auth/profileId + Upstash Redis setup:
 *  - pulls cloud history once per profile on mount (and on session change)
 *  - merges it with the local Zustand history using per-show timestamps,
 *    so a stale device can never overwrite a newer device's progress
 *  - pushes the local store to the server on a 15-30s debounce
 *  - flushes a compact payload on page hide / unload (sendBeacon)
 *
 * The local Zustand + localStorage store remains the primary source of
 * truth and the fallback when Redis/API is unavailable: every network
 * error is swallowed and never affects playback or history rendering.
 */

import { useCallback, useEffect, useRef } from 'react';
import { useHistoryStore } from '@/lib/store/history-store';
import { getProfileId } from '@/lib/store/auth-store';
import {
  MAX_HISTORY_ITEMS,
  compactHistoryItems,
  extractHistoryItems,
  hasUsablePlayback,
  historyStateEqual,
  historyStateFingerprint,
  mergeHistoryItems,
  truncateHistoryItemsForSize,
} from '@/lib/history/sync-utils';
import type { VideoHistoryItem } from '@/lib/types';

const PUSH_DEBOUNCE_MS = 20_000; // 20s (within the recommended 15-30s window)
const PULL_RETRY_MS = 30_000;
const MAX_PULL_RETRIES = 3;
const MAX_KEEPALIVE_BYTES = 45_000; // sendBeacon cap is ~64KB; stay under it

export function useHistorySync() {
  const profileRef = useRef('');
  const hasPulledRef = useRef(false);
  const pullRetriesRef = useRef(0);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastPushedFingerprintRef = useRef('');
  const disposedRef = useRef(false);

  /** Send a given item list to the server. Returns true on success. */
  const pushPayload = useCallback(async (items: VideoHistoryItem[]): Promise<boolean> => {
    const profileId = getProfileId();
    if (!profileId) return false;

    const filtered = items
      .filter((item) => hasUsablePlayback(item) && item.timestamp > 0)
      .slice(0, MAX_HISTORY_ITEMS);
    if (filtered.length === 0) return false;

    try {
      const response = await fetch('/api/user/history', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: filtered }),
      });
      return response.ok;
    } catch {
      // API unavailable — local store remains the fallback
      return false;
    }
  }, []);

  /** Push the current store state unless it was already pushed. */
  const pushCurrent = useCallback(async () => {
    const items = useHistoryStore.getState().viewingHistory;
    const fingerprint = historyStateFingerprint(items);
    if (fingerprint === lastPushedFingerprintRef.current) return;

    const ok = await pushPayload(items);
    if (ok && historyStateFingerprint(useHistoryStore.getState().viewingHistory) === fingerprint) {
      lastPushedFingerprintRef.current = fingerprint;
    }
  }, [pushPayload]);

  /** Debounced push triggered by every store change. */
  const schedulePush = useCallback(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      debounceRef.current = null;
      void pushCurrent();
    }, PUSH_DEBOUNCE_MS);
  }, [pushCurrent]);

  /** Pull cloud history, merge with the local store, push back when needed. */
  const pullAndMerge = useCallback(async () => {
    const profileId = getProfileId();
    if (!profileId || disposedRef.current) return;

    try {
      const response = await fetch('/api/user/history');
      if (!response.ok) throw new Error(`HTTP ${response.status}`);

      const result: unknown = await response.json();
      const serverItems = result && typeof result === 'object' && (result as { success?: unknown }).success
        ? extractHistoryItems((result as { data?: unknown }).data)
        : [];

      const localItems = useHistoryStore.getState().viewingHistory;
      const merged = mergeHistoryItems(localItems, serverItems);

      const localChanged = !historyStateEqual(localItems, merged);
      const serverChanged = !historyStateEqual(serverItems, merged);

      if (localChanged) {
        // Server has newer/extra entries — adopt them into the local store
        // (which also persists to localStorage via the Zustand middleware).
        useHistoryStore.getState().mergeHistory(serverItems);
      }

      if (serverChanged) {
        // Local has newer/extra entries — push the merged result up.
        const pushed = await pushPayload(merged);
        if (!pushed) {
          // Keep the fingerprint stale so the debounced subscription push
          // (or the page-leave flush) retries with the same state.
          return;
        }
      }

      // Mark this state as pushed so the subscription does not re-send it.
      lastPushedFingerprintRef.current = historyStateFingerprint(merged);
      pullRetriesRef.current = 0;
    } catch {
      // Redis/API error — local history keeps working untouched.
      if (
        !disposedRef.current &&
        getProfileId() === profileId &&
        pullRetriesRef.current < MAX_PULL_RETRIES
      ) {
        pullRetriesRef.current += 1;
        retryRef.current = setTimeout(() => {
          retryRef.current = null;
          void pullAndMerge();
        }, PULL_RETRY_MS);
      }
    }
  }, [pushPayload]);

  /** Best-effort compact push for page leave / tab hide. */
  const flushOnLeave = useCallback(() => {
    const profileId = getProfileId();
    if (!profileId) return;

    if (debounceRef.current) {
      clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }

    const items = useHistoryStore.getState().viewingHistory;
    const fingerprint = historyStateFingerprint(items);
    if (fingerprint === lastPushedFingerprintRef.current) return;

    const filtered = items
      .filter((item) => hasUsablePlayback(item) && item.timestamp > 0)
      .slice(0, MAX_HISTORY_ITEMS);
    if (filtered.length === 0) return;

    // Strip episodes/sourceMap and keep only what fits the keepalive budget.
    const compact = truncateHistoryItemsForSize(
      compactHistoryItems(filtered),
      MAX_KEEPALIVE_BYTES
    );
    const body = JSON.stringify({ items: compact });

    try {
      if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
        // sendBeacon only supports POST; the route aliases POST to PUT.
        navigator.sendBeacon('/api/user/history', new Blob([body], { type: 'application/json' }));
      } else {
        void fetch('/api/user/history', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body,
          keepalive: true,
        });
      }
    } catch {
      // Ignore — the next visit's pull will still converge.
    }
  }, []);

  useEffect(() => {
    disposedRef.current = false;
    profileRef.current = getProfileId();

    const runInitialPull = () => {
      const profileId = getProfileId();
      if (!profileId || hasPulledRef.current) return;
      hasPulledRef.current = true;
      void pullAndMerge();
    };

    const handleSessionChange = () => {
      const profileId = getProfileId();
      if (profileId === profileRef.current) return;

      profileRef.current = profileId;
      lastPushedFingerprintRef.current = '';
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

      if (profileId) {
        hasPulledRef.current = true;
        void pullAndMerge();
      }
    };

    const handlePageHide = () => {
      flushOnLeave();
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushOnLeave();
      }
    };

    runInitialPull();
    window.addEventListener('kvideo-session-changed', handleSessionChange);
    window.addEventListener('pagehide', handlePageHide);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    // Push on local history changes (debounced) — fires when the player's
    // saveProgress() writes to the store.
    const unsubscribe = useHistoryStore.subscribe(() => {
      schedulePush();
    });

    return () => {
      disposedRef.current = true;
      window.removeEventListener('kvideo-session-changed', handleSessionChange);
      window.removeEventListener('pagehide', handlePageHide);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      unsubscribe();
      if (debounceRef.current) clearTimeout(debounceRef.current);
      if (retryRef.current) clearTimeout(retryRef.current);
    };
  }, [flushOnLeave, pullAndMerge, schedulePush]);

  return null;
}
