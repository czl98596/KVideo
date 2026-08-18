/**
 * Client-side helpers for watch-history cloud deletion (best-effort).
 *
 * Removing an entry from the cloud lets other devices see the deletion on
 * their next pull; note that the pull merge is a union, so a stale device
 * can still "resurrect" a removed entry until it too deletes it. Full
 * cross-device deletion convergence (tombstones) is a follow-up.
 *
 * All calls are fire-and-forget: local history must keep working even when
 * the network/Redis is unavailable.
 */

/** Delete specific shows from the cloud history by their canonical keys. */
export function deleteCloudHistory(showIdentifiers: string[]): void {
  if (showIdentifiers.length === 0) return;
  try {
    void fetch('/api/user/history', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ showIdentifiers }),
    });
  } catch {
    // ignore — local store remains the source of truth
  }
}

/** Clear the whole cloud history. */
export function clearCloudHistory(): void {
  try {
    void fetch('/api/user/history', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clear: true }),
    });
  } catch {
    // ignore — local store remains the source of truth
  }
}
