/**
 * History State Store using Zustand
 * Manages viewing history with localStorage persistence
 */

import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { VideoHistoryItem, Episode } from '@/lib/types';
import { clearSegmentsForUrl, clearAllCache } from '@/lib/utils/cacheManager';
import { profiledKey } from '@/lib/utils/profile-storage';
import {
  MAX_HISTORY_ITEMS,
  hasUsablePlayback,
  historyItemKey,
  historyStateEqual,
  mergeHistoryItems,
} from '@/lib/history/sync-utils';

interface HistoryState {
  viewingHistory: VideoHistoryItem[];
}

interface HistoryActions {
  addToHistory: (
    videoId: string | number,
    title: string,
    url: string,
    episodeIndex: number,
    source: string,
    playbackPosition: number,
    duration: number,
    poster?: string,
    episodes?: Episode[],
    metadata?: { vod_actor?: string; type_name?: string; vod_area?: string }
  ) => void;

  removeFromHistory: (showIdentifier: string) => void;
  clearHistory: () => void;
  importHistory: (history: VideoHistoryItem[]) => void;
  /**
   * Read the full current history (needed by the cloud sync hook).
   */
  getHistory: () => VideoHistoryItem[];
  /**
   * Merge a batch of history items into the existing store (per-show,
   * newer timestamp wins, capped at MAX_HISTORY_ITEMS). Used when pulling
   * cloud history. Does not replace the local list wholesale.
   */
  mergeHistory: (history: VideoHistoryItem[]) => void;
  /**
   * Newest item timestamp in the store (0 when empty).
   */
  getHistoryUpdatedAt: () => number;
}

interface HistoryStore extends HistoryState, HistoryActions { }

/**
 * Generate unique identifier for deduplication (source-agnostic).
 * Derived from the canonical title so title variants across sources
 * (year / quality / language suffixes) collapse into the same entry.
 */
function generateShowIdentifier(title: string): string {
  return historyItemKey({ title });
}

/**
 * Migrate legacy history entries: re-key by canonical title and collapse
 * same-show duplicates (placeholder entries never overwrite real progress).
 * Reuses the shared merge so migration semantics match cloud merge exactly.
 */
function migrateHistory(history: VideoHistoryItem[]): VideoHistoryItem[] {
  return mergeHistoryItems([], history);
}

const createHistoryStore = (name: string) =>
  create<HistoryStore>()(
    persist(
      (set, get) => ({
        viewingHistory: [],

        addToHistory: (
          videoId,
          title,
          url,
          episodeIndex,
          source,
          playbackPosition,
          duration,
          poster,
          episodes = [],
          metadata
        ) => {
          const showIdentifier = generateShowIdentifier(title);
          const timestamp = Date.now();

          set((state) => {
            // Check if item already exists (by normalized title)
            const existingIndex = state.viewingHistory.findIndex(
              (item) => item.showIdentifier === showIdentifier
            );

            let newHistory: VideoHistoryItem[];

            if (existingIndex !== -1) {
              const existing = state.viewingHistory[existingIndex];
              // Merge sourceMap
              const mergedSourceMap = {
                ...(existing.sourceMap || { [existing.source]: existing.videoId }),
                [source]: videoId,
              };

              // Placeholder protection (mirrors the cloud merge rule): a
              // "page just opened" write (duration <= 0) must never wipe the
              // real playback state already stored under the same canonical
              // title. Source/videoId/url still advance to the current source
              // (the "single memory point follows the current source" rule).
              const isPlaceholder = duration <= 0;
              const keepExistingPlayback = isPlaceholder && hasUsablePlayback(existing);

              // Update existing item and move to top
              const updatedItem: VideoHistoryItem = {
                ...existing,
                videoId,
                source,
                url,
                episodeIndex: keepExistingPlayback ? existing.episodeIndex : episodeIndex,
                playbackPosition: keepExistingPlayback ? existing.playbackPosition : playbackPosition,
                duration: keepExistingPlayback ? existing.duration : duration,
                timestamp: keepExistingPlayback ? existing.timestamp : timestamp,
                sourceMap: mergedSourceMap,
                episodes: episodes.length > 0 ? episodes : existing.episodes,
                poster: poster || existing.poster,
                vod_actor: metadata?.vod_actor ?? existing.vod_actor,
                type_name: metadata?.type_name ?? existing.type_name,
                vod_area: metadata?.vod_area ?? existing.vod_area,
              };

              newHistory = [
                updatedItem,
                ...state.viewingHistory.filter((_, index) => index !== existingIndex),
              ];
            } else {
              // Add new item at the top
              const newItem: VideoHistoryItem = {
                videoId,
                title,
                url,
                episodeIndex,
                source,
                timestamp,
                playbackPosition,
                duration,
                poster,
                episodes,
                showIdentifier,
                sourceMap: { [source]: videoId },
                vod_actor: metadata?.vod_actor,
                type_name: metadata?.type_name,
                vod_area: metadata?.vod_area,
              };

              newHistory = [newItem, ...state.viewingHistory];
            }

            // Limit history size
            if (newHistory.length > MAX_HISTORY_ITEMS) {
              newHistory = newHistory.slice(0, MAX_HISTORY_ITEMS);
            }

            return { viewingHistory: newHistory };
          });
        },

        removeFromHistory: (showIdentifier) => {
          const state = get();
          const itemToRemove = state.viewingHistory.find(
            (item) => item.showIdentifier === showIdentifier
          );

          if (itemToRemove) {
            // Clear cache for this video
            clearSegmentsForUrl(itemToRemove.url);
          }

          set((state) => ({
            viewingHistory: state.viewingHistory.filter(
              (item) => item.showIdentifier !== showIdentifier
            ),
          }));
        },

        clearHistory: () => {
          // Clear all cached segments
          clearAllCache();
          set({ viewingHistory: [] });
        },

        importHistory: (history) => {
          set({ viewingHistory: history });
        },

        getHistory: () => get().viewingHistory,

        mergeHistory: (history) => {
          const current = get().viewingHistory;
          const merged = mergeHistoryItems(current, history);
          if (!historyStateEqual(current, merged)) {
            set({ viewingHistory: merged });
          }
        },

        getHistoryUpdatedAt: () => {
          let newest = 0;
          for (const item of get().viewingHistory) {
            if (item.timestamp > newest) newest = item.timestamp;
          }
          return newest;
        },
      }),
      {
        name,
        version: 3,
        migrate: (persistedState, version: number) => {
          if (version < 3) {
            // Migrate from v1/v2: re-key by canonical title and collapse
            // same-show duplicates (e.g. "狂飙" + "狂飙(2023)").
            const rawHistory = (persistedState as { viewingHistory?: unknown } | null)?.viewingHistory;
            const oldHistory = Array.isArray(rawHistory) ? rawHistory as VideoHistoryItem[] : [];
            return {
              ...(persistedState as object),
              viewingHistory: migrateHistory(oldHistory),
            } as HistoryStore;
          }
          return persistedState as HistoryStore;
        },
      }
    )
  );

export const useHistoryStore = createHistoryStore(profiledKey('kvideo-history-store'));
export const usePremiumHistoryStore = createHistoryStore(profiledKey('kvideo-premium-history-store'));

/**
 * Helper hook to get the appropriate history store
 */
export function useHistory(isPremium = false) {
  const normalStore = useHistoryStore();
  const premiumStore = usePremiumHistoryStore();
  return isPremium ? premiumStore : normalStore;
}
