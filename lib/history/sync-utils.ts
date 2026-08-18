/**
 * Shared watch-history cloud-sync helpers.
 *
 * Pure, runtime-agnostic module imported by BOTH the edge API route
 * (app/api/user/history/route.ts) and the client hook
 * (lib/hooks/useHistorySync.ts), so the validation and merge semantics
 * are identical on both sides.
 *
 * Merge rules (per show, keyed by normalized title):
 *  - A "degenerate" entry (duration <= 0 or playbackPosition < 0, e.g. the
 *    placeholder written when a video page opens before playback starts)
 *    NEVER wins over an entry that carries real playback data, even if its
 *    timestamp is newer. This prevents "just opened the page" from wiping a
 *    device's real progress.
 *  - Otherwise the entry with the newer `timestamp` wins; different shows
 *    never overwrite each other.
 *  - Episodes / sourceMap / poster from the losing entry are preserved so a
 *    compact (episode-stripped) push does not erase display metadata.
 */

import type { Episode, VideoHistoryItem } from '@/lib/types';

export const MAX_HISTORY_ITEMS = 50;
export const HISTORY_PAYLOAD_VERSION = 1;

// Field length caps (protect Redis from oversized payloads)
export const HISTORY_MAX_TITLE_LENGTH = 300;
export const HISTORY_MAX_URL_LENGTH = 2048;
export const HISTORY_MAX_SOURCE_LENGTH = 128;
export const HISTORY_MAX_POSTER_LENGTH = 2048;
export const HISTORY_MAX_VIDEO_ID_LENGTH = 128;
export const HISTORY_MAX_SHOW_IDENTIFIER_LENGTH = 320;
export const HISTORY_MAX_EPISODES = 500;
export const HISTORY_MAX_EPISODE_NAME_LENGTH = 200;
export const HISTORY_MAX_EPISODE_URL_LENGTH = 1024;
export const HISTORY_MAX_SOURCEMAP_ENTRIES = 64;
export const HISTORY_MAX_EPISODE_INDEX = 100_000;
export const HISTORY_MAX_PLAYBACK = 1_000_000_000; // seconds-ish upper bound
export const HISTORY_MAX_TIMESTAMP = 4_102_444_800_000; // 2100-01-01

const SLACK_MS = 24 * 60 * 60 * 1000; // allow clock skew vs Date.now()

function clampString(value: string, max: number): string {
  return value.length > max ? value.slice(0, max) : value;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function normalizeVideoId(value: unknown): string | number | null {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > HISTORY_MAX_VIDEO_ID_LENGTH) return null;
    return trimmed;
  }
  if (isFiniteNumber(value) && value >= 0 && value <= HISTORY_MAX_PLAYBACK) {
    return value;
  }
  return null;
}

function normalizeEpisodeIndex(value: unknown): number | null {
  if (!isFiniteNumber(value)) return null;
  if (!Number.isInteger(value)) return null;
  if (value < 0 || value > HISTORY_MAX_EPISODE_INDEX) return null;
  return value;
}

function normalizeTimestamp(value: unknown): number | null {
  if (!isFiniteNumber(value) || value <= 0 || value > HISTORY_MAX_TIMESTAMP) {
    return null;
  }
  // Reject timestamps that are impossibly far in the future
  if (value > Date.now() + SLACK_MS) return null;
  return value;
}

function normalizeEpisode(value: unknown): Episode | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;

  const url = typeof raw.url === 'string' ? raw.url.trim() : '';
  if (!url || url.length > HISTORY_MAX_EPISODE_URL_LENGTH) return null;

  const name = typeof raw.name === 'string'
    ? clampString(raw.name.trim(), HISTORY_MAX_EPISODE_NAME_LENGTH)
    : '';

  const index = isFiniteNumber(raw.index) && raw.index >= 0 ? raw.index : 0;

  return { name, url, index };
}

function normalizeSourceMap(value: unknown): Record<string, string | number> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};

  const result: Record<string, string | number> = {};
  let count = 0;

  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (count >= HISTORY_MAX_SOURCEMAP_ENTRIES) break;
    const sourceKey = key.trim();
    if (!sourceKey || sourceKey.length > HISTORY_MAX_SOURCE_LENGTH) continue;
    const videoId = normalizeVideoId(entry);
    if (videoId === null) continue;
    result[sourceKey] = videoId;
    count += 1;
  }

  return result;
}

/**
 * Derive the stable cross-device merge key for a history item.
 * Always derived from the title so devices with different
 * `showIdentifier` encodings still merge into the same entry.
 */
export function historyItemKey(item: Pick<VideoHistoryItem, 'title'>): string {
  const normalized = item.title.trim().toLowerCase();
  return `title:${normalized}`;
}

/**
 * Validate + normalize a single history item. Returns null when the item
 * cannot safely participate in sync (missing identity, bad numbers, etc.).
 */
export function normalizeHistoryItem(value: unknown): VideoHistoryItem | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;

  const title = typeof raw.title === 'string' ? raw.title.trim() : '';
  if (!title || title.length > HISTORY_MAX_TITLE_LENGTH) return null;

  const videoId = normalizeVideoId(raw.videoId);
  if (videoId === null) return null;

  const url = typeof raw.url === 'string' ? raw.url.trim() : '';
  if (!url || url.length > HISTORY_MAX_URL_LENGTH) return null;

  const source = typeof raw.source === 'string' ? raw.source.trim() : '';
  if (!source || source.length > HISTORY_MAX_SOURCE_LENGTH) return null;

  const episodeIndex = normalizeEpisodeIndex(raw.episodeIndex);
  if (episodeIndex === null) return null;

  const timestamp = normalizeTimestamp(raw.timestamp);
  if (timestamp === null) return null;

  const playbackPosition = isFiniteNumber(raw.playbackPosition)
    ? raw.playbackPosition
    : null;
  if (playbackPosition === null || playbackPosition < 0 || playbackPosition > HISTORY_MAX_PLAYBACK) {
    return null;
  }

  const duration = isFiniteNumber(raw.duration) ? raw.duration : null;
  if (duration === null || duration <= 0 || duration > HISTORY_MAX_PLAYBACK) {
    return null;
  }

  const poster = typeof raw.poster === 'string'
    ? clampString(raw.poster.trim(), HISTORY_MAX_POSTER_LENGTH)
    : undefined;

  const episodes = Array.isArray(raw.episodes)
    ? raw.episodes
        .slice(0, HISTORY_MAX_EPISODES)
        .map(normalizeEpisode)
        .filter((episode): episode is Episode => episode !== null)
    : [];

  const showIdentifier = historyItemKey({ title });
  const sourceMap = normalizeSourceMap(raw.sourceMap);

  const vod_actor = typeof raw.vod_actor === 'string' ? raw.vod_actor : undefined;
  const type_name = typeof raw.type_name === 'string' ? raw.type_name : undefined;
  const vod_area = typeof raw.vod_area === 'string' ? raw.vod_area : undefined;

  return {
    videoId,
    title,
    url,
    episodeIndex,
    source,
    timestamp,
    playbackPosition,
    duration,
    poster: poster || undefined,
    episodes,
    showIdentifier,
    sourceMap,
    vod_actor: vod_actor || undefined,
    type_name: type_name || undefined,
    vod_area: vod_area || undefined,
  };
}

/**
 * Sanitize an unknown list of items: validates each entry, drops anything
 * malformed, sorts newest-first and caps at MAX_HISTORY_ITEMS.
 */
export function sanitizeHistoryItems(value: unknown): VideoHistoryItem[] {
  if (!Array.isArray(value)) return [];
  const items = value
    .map(normalizeHistoryItem)
    .filter((item): item is VideoHistoryItem => item !== null);
  return items
    .sort((a, b) => b.timestamp - a.timestamp)
    .slice(0, MAX_HISTORY_ITEMS);
}

/**
 * Extract history items from a stored/returned payload, tolerating:
 *  - the current envelope { version, updatedAt, items }
 *  - the legacy { history: [...] } envelope
 *  - a bare array
 */
export function extractHistoryItems(payload: unknown): VideoHistoryItem[] {
  if (Array.isArray(payload)) return sanitizeHistoryItems(payload);
  if (payload && typeof payload === 'object') {
    const envelope = payload as Record<string, unknown>;
    if (Array.isArray(envelope.items)) return sanitizeHistoryItems(envelope.items);
    if (Array.isArray(envelope.history)) return sanitizeHistoryItems(envelope.history);
  }
  return [];
}

export interface HistoryEnvelope {
  version: number;
  updatedAt: number;
  items: VideoHistoryItem[];
}

export function toHistoryEnvelope(items: VideoHistoryItem[], updatedAt = Date.now()): HistoryEnvelope {
  return {
    version: HISTORY_PAYLOAD_VERSION,
    updatedAt,
    items: [...items].sort((a, b) => b.timestamp - a.timestamp).slice(0, MAX_HISTORY_ITEMS),
  };
}

/** True when the item carries real playback data (not the "page just opened" placeholder). */
export function hasUsablePlayback(item: VideoHistoryItem): boolean {
  return item.duration > 0 && item.playbackPosition >= 0;
}

function mergeItemFields(winner: VideoHistoryItem, loser: VideoHistoryItem | undefined): VideoHistoryItem {
  const winnerSourceMap = winner.sourceMap && Object.keys(winner.sourceMap).length > 0
    ? winner.sourceMap
    : winner.videoId !== undefined ? { [winner.source]: winner.videoId } : {};
  const loserSourceMap = loser?.sourceMap && Object.keys(loser.sourceMap).length > 0
    ? loser.sourceMap
    : loser?.videoId !== undefined ? { [loser.source]: loser.videoId } : {};

  return {
    ...winner,
    showIdentifier: historyItemKey(winner),
    sourceMap: { ...loserSourceMap, ...winnerSourceMap },
    episodes: winner.episodes.length > 0 ? winner.episodes : (loser?.episodes || []),
    poster: winner.poster || loser?.poster,
    vod_actor: winner.vod_actor ?? loser?.vod_actor,
    type_name: winner.type_name ?? loser?.type_name,
    vod_area: winner.vod_area ?? loser?.vod_area,
  };
}

function pickNewer(existing: VideoHistoryItem, incoming: VideoHistoryItem): VideoHistoryItem {
  const existingPlayable = hasUsablePlayback(existing);
  const incomingPlayable = hasUsablePlayback(incoming);

  if (existingPlayable && !incomingPlayable) {
    return mergeItemFields(existing, incoming);
  }
  if (incomingPlayable && !existingPlayable) {
    return mergeItemFields(incoming, existing);
  }
  if (existing.timestamp >= incoming.timestamp) {
    return mergeItemFields(existing, incoming);
  }
  return mergeItemFields(incoming, existing);
}

/**
 * Merge two history lists into one, per show:
 *  - union of keys (never lets one device's full list wipe another's)
 *  - newer timestamp wins per key (degenerate entries always lose)
 *  - sorted newest-first, capped at MAX_HISTORY_ITEMS
 */
export function mergeHistoryItems(base: VideoHistoryItem[], incoming: VideoHistoryItem[]): VideoHistoryItem[] {
  const merged = new Map<string, VideoHistoryItem>();

  const put = (item: VideoHistoryItem) => {
    const key = historyItemKey(item);
    const existing = merged.get(key);
    if (!existing) {
      merged.set(key, item);
      return;
    }
    merged.set(key, pickNewer(existing, item));
  };

  for (const item of base) put(item);
  for (const item of incoming) put(item);

  return [...merged.values()]
    .sort((a, b) => b.timestamp - a.timestamp)
    .slice(0, MAX_HISTORY_ITEMS);
}

interface HistoryFingerprint {
  timestamp: number;
  episodeIndex: number;
  playbackPosition: number;
  duration: number;
}

export function historyStateMap(items: VideoHistoryItem[]): Map<string, HistoryFingerprint> {
  const map = new Map<string, HistoryFingerprint>();
  for (const item of items) {
    const key = historyItemKey(item);
    const existing = map.get(key);
    if (!existing || item.timestamp >= existing.timestamp) {
      map.set(key, {
        timestamp: item.timestamp,
        episodeIndex: item.episodeIndex,
        playbackPosition: item.playbackPosition,
        duration: item.duration,
      });
    }
  }
  return map;
}

/** True when both lists hold the same per-show playback state (ignoring display metadata). */
export function historyStateEqual(a: VideoHistoryItem[], b: VideoHistoryItem[]): boolean {
  const mapA = historyStateMap(a);
  const mapB = historyStateMap(b);
  if (mapA.size !== mapB.size) return false;

  for (const [key, fingerprintA] of mapA) {
    const fingerprintB = mapB.get(key);
    if (!fingerprintB) return false;
    if (
      fingerprintA.timestamp !== fingerprintB.timestamp ||
      fingerprintA.episodeIndex !== fingerprintB.episodeIndex ||
      fingerprintA.playbackPosition !== fingerprintB.playbackPosition ||
      fingerprintA.duration !== fingerprintB.duration
    ) {
      return false;
    }
  }
  return true;
}

/** Deterministic fingerprint used to skip redundant pushes. */
export function historyStateFingerprint(items: VideoHistoryItem[]): string {
  const map = historyStateMap(items);
  const entries = [...map.entries()].sort(([keyA], [keyB]) => (keyA < keyB ? -1 : keyA > keyB ? 1 : 0));
  return JSON.stringify(
    entries.map(([key, fp]) => [key, fp.timestamp, fp.episodeIndex, fp.playbackPosition, fp.duration])
  );
}

/**
 * Strip display-only metadata (episodes, sourceMap) so a page-leave
 * keepalive payload stays well under the ~64KB sendBeacon limit.
 * The server-side merge preserves the older entry's episodes/sourceMap,
 * so this does not erase episode names on other devices.
 */
export function compactHistoryItems(items: VideoHistoryItem[]): VideoHistoryItem[] {
  return items.map((item) => ({
    videoId: item.videoId,
    title: item.title,
    url: item.url,
    episodeIndex: item.episodeIndex,
    source: item.source,
    timestamp: item.timestamp,
    playbackPosition: item.playbackPosition,
    duration: item.duration,
    poster: item.poster,
    episodes: [] as Episode[],
    showIdentifier: item.showIdentifier,
    sourceMap: undefined,
    vod_actor: item.vod_actor,
    type_name: item.type_name,
    vod_area: item.vod_area,
  }));
}

/**
 * Keep only the newest items that fit within `maxBytes` when serialized.
 * Always keeps at least the single newest item.
 */
export function truncateHistoryItemsForSize(items: VideoHistoryItem[], maxBytes: number): VideoHistoryItem[] {
  const sorted = [...items].sort((a, b) => b.timestamp - a.timestamp);
  const result: VideoHistoryItem[] = [];
  let size = JSON.stringify({ items: [] }).length;

  for (const item of sorted) {
    const itemSize = JSON.stringify([item]).length;
    if (result.length > 0 && size + itemSize > maxBytes) break;
    result.push(item);
    size += itemSize;
  }

  return result;
}
