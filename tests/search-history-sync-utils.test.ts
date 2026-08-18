import assert from 'node:assert/strict';
import test from 'node:test';

import {
  MAX_SEARCH_HISTORY_ITEMS,
  extractSearchHistoryItems,
  mergeSearchHistoryItems,
  normalizeSearchHistoryItem,
  sanitizeSearchHistoryItems,
  searchHistoryFingerprint,
  searchQueryKey,
  toSearchHistoryEnvelope,
} from '@/lib/search-history/sync-utils';
import type { SearchHistoryItem } from '@/lib/store/search-history-store';

function makeItem(overrides: Partial<SearchHistoryItem> = {}): SearchHistoryItem {
  return {
    query: '狂飙',
    timestamp: 1000,
    resultCount: 42,
    ...overrides,
  };
}

test('searchQueryKey is case-insensitive and trims whitespace', () => {
  assert.equal(searchQueryKey('  狂飙 '), '狂飙');
  assert.equal(searchQueryKey('Kung Fu'), searchQueryKey('kung fu'));
});

test('normalizeSearchHistoryItem accepts a well-formed item', () => {
  const item = makeItem();
  const normalized = normalizeSearchHistoryItem(item);
  assert.deepEqual(normalized, item);
});

test('normalizeSearchHistoryItem rejects invalid items', () => {
  assert.equal(normalizeSearchHistoryItem(null), null);
  assert.equal(normalizeSearchHistoryItem({ query: '  ', timestamp: 100 }), null);
  assert.equal(normalizeSearchHistoryItem({ query: 'x'.repeat(300), timestamp: 100 }), null);
  assert.equal(normalizeSearchHistoryItem({ query: '狂飙', timestamp: -5 }), null);
  assert.equal(normalizeSearchHistoryItem({ query: '狂飙', timestamp: Date.now() + 1000 * 60 * 60 * 24 * 30 }), null);
  // Optional metadata (resultCount) is silently cleaned, not fatal.
  const cleaned = normalizeSearchHistoryItem({ query: '狂飙', timestamp: 100, resultCount: -1 });
  assert.ok(cleaned);
  assert.equal(cleaned.resultCount, undefined);
});

test('sanitizeSearchHistoryItems sorts newest-first and caps at limit', () => {
  const items = Array.from({ length: MAX_SEARCH_HISTORY_ITEMS + 5 }, (_, i) =>
    makeItem({ query: `q${i}`, timestamp: i })
  );
  const sanitized = sanitizeSearchHistoryItems(items);
  assert.equal(sanitized.length, MAX_SEARCH_HISTORY_ITEMS);
  assert.equal(sanitized[0].timestamp, MAX_SEARCH_HISTORY_ITEMS + 4);
});

test('mergeSearchHistoryItems keeps the newer timestamp per query', () => {
  const a = makeItem({ query: '狂飙', timestamp: 100, resultCount: 10 });
  const b = makeItem({ query: '狂飙', timestamp: 200, resultCount: 20 });
  const merged = mergeSearchHistoryItems([a], [b]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].timestamp, 200);
  assert.equal(merged[0].resultCount, 20);
});

test('mergeSearchHistoryItems deduplicates case-insensitively', () => {
  const merged = mergeSearchHistoryItems(
    [makeItem({ query: 'Kung Fu', timestamp: 100 })],
    [makeItem({ query: 'kung fu', timestamp: 300 })]
  );
  assert.equal(merged.length, 1);
  assert.equal(merged[0].timestamp, 300);
});

test('mergeSearchHistoryItems unions different queries without overwriting', () => {
  const a = makeItem({ query: '狂飙', timestamp: 100 });
  const b = makeItem({ query: '三体', timestamp: 200 });
  const merged = mergeSearchHistoryItems([a], [b]);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].query, '三体'); // newest first
});

test('extractSearchHistoryItems handles envelopes and bare arrays', () => {
  const item = makeItem();
  const envelope = toSearchHistoryEnvelope([item]);
  assert.equal(extractSearchHistoryItems(envelope).length, 1);
  assert.equal(extractSearchHistoryItems([item]).length, 1);
  assert.equal(extractSearchHistoryItems(null).length, 0);
  assert.equal(extractSearchHistoryItems({ history: [item] }).length, 0); // unknown envelope
});

test('searchHistoryFingerprint is deterministic regardless of order', () => {
  const a = makeItem({ query: '狂飙', timestamp: 100 });
  const b = makeItem({ query: '三体', timestamp: 200 });
  const fp1 = searchHistoryFingerprint([a, b]);
  const fp2 = searchHistoryFingerprint([b, a]);
  assert.equal(fp1, fp2);
  assert.notEqual(fp1, searchHistoryFingerprint([b]));
});
