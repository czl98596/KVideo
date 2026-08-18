import { useState, useCallback } from 'react';
import { useFavoritesStore, usePremiumFavoritesStore } from '@/lib/store/favorites-store';
import { keepRenderableFavorites } from '@/lib/utils/sync-records';
import { getProfileId } from '@/lib/store/auth-store';

/**
 * Cloud sync for favorites via /api/user/sync.
 *
 * Watch history is NOT synced here anymore — it is handled by
 * useHistorySync + /api/user/history with proper per-show timestamp
 * merging. Syncing it here too would let a stale device's full list
 * blindly overwrite newer progress on the server.
 */
export function useCloudSync(isPremium = false) {
  const [isSyncing, setIsSyncing] = useState(false);

  const favoritesStore = isPremium ? usePremiumFavoritesStore : useFavoritesStore;

  const pullFromCloud = useCallback(async () => {
    const profileId = getProfileId();
    if (!profileId) return;

    setIsSyncing(true);
    try {
      const response = await fetch('/api/user/sync');
      const result = await response.json();

      if (result.success && result.data) {
        const favorites = keepRenderableFavorites(result.data.favorites);

        if (favorites.length > 0) {
          favoritesStore.getState().importFavorites(favorites);
        }
      }
    } catch (error) {
      console.error('Failed to pull from cloud:', error);
    } finally {
      setIsSyncing(false);
    }
  }, [favoritesStore]);

  const pushToCloud = useCallback(async () => {
    const profileId = getProfileId();
    if (!profileId) return;

    setIsSyncing(true);
    try {
      const currentFavorites = favoritesStore.getState().favorites;

      await fetch('/api/user/sync', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          favorites: currentFavorites
        })
      });
    } catch (error) {
      console.error('Failed to push to cloud:', error);
    } finally {
      setIsSyncing(false);
    }
  }, [favoritesStore]);

  return { pushToCloud, pullFromCloud, isSyncing };
}
