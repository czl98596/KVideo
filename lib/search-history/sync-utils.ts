/**
 * Shared search-history cloud-sync helpers.
 *
 * Pure, runtime-agnostic module imported by BOTH the edge API route
 * (app/api/user/search-history/route.ts) and the client hook
 * (lib/hooks/useSearchHistorySync.ts), so validation and merge semantics
 * are identical on both sides.
 *
 * Merge rules (per query):
 *  - queries are de-duplicated case-insensitively (normalized key);
 *  - the entry with the newer `timestamp` wins (a re-searched keyword moves
 *    to the top with its fresh timestamp);
 *  - the list is sorted newest-first and capped at MAX_SEARCH_HISTORY_ITEMS.
 */

import type { SearchHistoryItem } from '@/lib/store/search-history-store';

export const MAX_SEARCH_HISTORY_ITEMS = 20;
export const SEARCH_HISTORY_PAYLOAD_VERSION = 1;

// Field caps (protect Redis from oversized payloads)
export const SEARCH_HISTORY_MAX_QUERY_LENGTH = 200;
export const SEARCH_HISTORY_MAX_RESULT_COUNT = 1_000_000_000;
export const SEARCH_HISTORY_MAX_TIMESTAMP = 4_102_444_800_000; // 2100-01-01

const SLACK_MS = 24 * 60 * 60 * 1000; // allow clock skew vs Date.now()

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** Case-insensitive dedup key for a query. */
export function searchQueryKey(query: string): string {
  return query.trim().toLowerCase();
}

function normalizeQuery(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > SEARCH_HISTORY_MAX_QUERY_LENGTH) return null;
  return trimmed;
}

function normalizeTimestamp(value: unknown): number | null {
  if (!isFiniteNumber(value) || value <= 0 || value > SEARCH_HISTORY_MAX_TIMESTAMP) {
    return null;
  }
  if (value > Date.now() + SLACK_MS) return null;
  return value;
}

function normalizeResultCount(value: unknown): number | undefined {
  if (!isFiniteNumber(value)) return undefined;
  if (!Number.isInteger(value)) return undefined;
  if (value < 0 || value > SEARCH_HISTORY_MAX_RESULT_COUNT) return undefined;
  return value;
}

/**
 * Validate + normalize a single search-history item.
 * Returns null when the item cannot safely participate in sync.
 */
export function normalizeSearchHistoryItem(value: unknown): SearchHistoryItem | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;

  const query = normalizeQuery(raw.query);
  if (query === null) return null;

  const timestamp = normalizeTimestamp(raw.timestamp);
  if (timestamp === null) return null;

  return {
    query,
    timestamp,
    resultCount: normalizeResultCount(raw.resultCount),
  };
}

/**
 * Sanitize an unknown list of search-history items: validates each entry,
 * drops malformed ones, sorts newest-first and caps at the limit.
 */
export function sanitizeSearchHistoryItems(value: unknown): SearchHistoryItem[] {
  if (!Array.isArray(value)) return [];
  const items = value
    .map(normalizeSearchHistoryItem)
    .filter((item): item is SearchHistoryItem => item !== null);
  return items
    .sort((a, b) => b.timestamp - a.timestamp)
    .slice(0, MAX_SEARCH_HISTORY_ITEMS);
}

/**
 * Extract search-history items from a stored/returned payload, tolerating
 * the current envelope { version, updatedAt, items } and a bare array.
 */
export function extractSearchHistoryItems(payload: unknown): SearchHistoryItem[] {
  if (Array.isArray(payload)) return sanitizeSearchHistoryItems(payload);
  if (payload && typeof payload === 'object') {
    const envelope = payload as Record<string, unknown>;
    if (Array.isArray(envelope.items)) return sanitizeSearchHistoryItems(envelope.items);
  }
  return [];
}

export interface SearchHistoryEnvelope {
  version: number;
  updatedAt: number;
  items: SearchHistoryItem[];
}

export function toSearchHistoryEnvelope(
  items: SearchHistoryItem[],
  updatedAt = Date.now()
): SearchHistoryEnvelope {
  return {
    version: SEARCH_HISTORY_PAYLOAD_VERSION,
    updatedAt,
    items: [...items].sort((a, b) => b.timestamp - a.timestamp).slice(0, MAX_SEARCH_HISTORY_ITEMS),
  };
}

/**
 * Merge two search-history lists into one, per query:
 *  - union of queries (never lets one device's list wipe another's);
 *  - newer timestamp wins per query (re-searched keyword takes precedence);
 *  - sorted newest-first, capped at MAX_SEARCH_HISTORY_ITEMS.
 */
export function mergeSearchHistoryItems(
  base: SearchHistoryItem[],
  incoming: SearchHistoryItem[]
): SearchHistoryItem[] {
  const merged = new Map<string, SearchHistoryItem>();

  const put = (item: SearchHistoryItem) => {
    const key = searchQueryKey(item.query);
    const existing = merged.get(key);
    if (!existing || item.timestamp >= existing.timestamp) {
      merged.set(key, item);
    }
  };

  for (const item of base) put(item);
  for (const item of incoming) put(item);

  return [...merged.values()]
    .sort((a, b) => b.timestamp - a.timestamp)
    .slice(0, MAX_SEARCH_HISTORY_ITEMS);
}

/** Deterministic fingerprint used to skip redundant pushes. */
export function searchHistoryFingerprint(items: SearchHistoryItem[]): string {
  const sorted = [...items].sort((a, b) => {
    const keyA = searchQueryKey(a.query);
    const keyB = searchQueryKey(b.query);
    if (keyA < keyB) return -1;
    if (keyA > keyB) return 1;
    return 0;
  });
  return JSON.stringify(
    sorted.map((item) => [searchQueryKey(item.query), item.timestamp, item.resultCount ?? null])
  );
}
