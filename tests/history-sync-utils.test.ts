import assert from 'node:assert/strict';
import test from 'node:test';

import {
  MAX_HISTORY_ITEMS,
  canonicalizeTitle,
  compactHistoryItems,
  extractHistoryItems,
  historyItemKey,
  historyStateEqual,
  historyStateFingerprint,
  mergeHistoryItems,
  normalizeHistoryItem,
  sanitizeHistoryItems,
  truncateHistoryItemsForSize,
} from '@/lib/history/sync-utils';
import type { VideoHistoryItem } from '@/lib/types';

function makeItem(overrides: Partial<VideoHistoryItem> = {}): VideoHistoryItem {
  return {
    videoId: 'v-1',
    title: 'Example Show',
    url: 'https://example.com/playlist.m3u8',
    episodeIndex: 0,
    source: 'source-a',
    timestamp: 1000,
    playbackPosition: 120,
    duration: 3600,
    poster: undefined,
    episodes: [],
    showIdentifier: 'title:example show',
    sourceMap: {},
    ...overrides,
  };
}

test('normalizeHistoryItem accepts a well-formed item', () => {
  const item = makeItem();
  const normalized = normalizeHistoryItem(item);
  assert.ok(normalized);
  assert.equal(normalized.title, 'Example Show');
  assert.equal(normalized.showIdentifier, 'title:example show');
});

test('normalizeHistoryItem rejects invalid playback fields', () => {
  assert.equal(normalizeHistoryItem(makeItem({ duration: 0 })), null);
  assert.equal(normalizeHistoryItem(makeItem({ duration: -5 })), null);
  assert.equal(normalizeHistoryItem(makeItem({ playbackPosition: -1 })), null);
  assert.equal(normalizeHistoryItem(makeItem({ episodeIndex: -1 })), null);
  assert.equal(normalizeHistoryItem(makeItem({ episodeIndex: 1.5 })), null);
  assert.equal(normalizeHistoryItem(makeItem({ timestamp: 0 })), null);
  assert.equal(normalizeHistoryItem(makeItem({ timestamp: Number.NaN })), null);
  assert.equal(normalizeHistoryItem(makeItem({ title: '   ' })), null);
  assert.equal(normalizeHistoryItem(null), null);
});

test('sanitizeHistoryItems caps the list at MAX_HISTORY_ITEMS newest first', () => {
  const items = Array.from({ length: 70 }, (_, index) =>
    makeItem({ title: `Show ${index}`, timestamp: index, showIdentifier: `title:show ${index}` })
  );
  const sanitized = sanitizeHistoryItems(items);
  assert.equal(sanitized.length, MAX_HISTORY_ITEMS);
  assert.equal(sanitized[0].title, 'Show 69'); // newest first
  assert.deepEqual(sanitizeHistoryItems('nope'), []);
  assert.deepEqual(sanitizeHistoryItems(undefined), []);
});

test('mergeHistoryItems keeps the newer timestamp per show', () => {
  const older = makeItem({ timestamp: 100, playbackPosition: 100 });
  const newer = makeItem({ timestamp: 200, playbackPosition: 500 });
  const merged = mergeHistoryItems([older], [newer]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].playbackPosition, 500);
});

test('mergeHistoryItems unions different shows without overwriting', () => {
  const showA = makeItem({ title: 'Show A', timestamp: 100 });
  const showB = makeItem({ title: 'Show B', timestamp: 50 });
  const merged = mergeHistoryItems([showA], [showB]);
  assert.equal(merged.length, 2);
  const titles = merged.map((item) => item.title).sort();
  assert.deepEqual(titles, ['Show A', 'Show B']);
});

test('mergeHistoryItems lets a degenerate placeholder lose to real progress', () => {
  const real = makeItem({ timestamp: 100, playbackPosition: 2142, duration: 3600 });
  const degenerate = makeItem({ timestamp: 5000, playbackPosition: 0, duration: 0 });
  const merged = mergeHistoryItems([real], [degenerate]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].playbackPosition, 2142);
  assert.equal(merged[0].timestamp, 100); // real data keeps its timestamp
});

test('mergeHistoryItems preserves episodes from the older entry', () => {
  const withEpisodes = makeItem({
    timestamp: 100,
    playbackPosition: 2142,
    episodes: [{ name: '第12集', url: 'https://e/12.m3u8', index: 11 }],
  });
  const compact = makeItem({
    timestamp: 200,
    playbackPosition: 2200,
    episodes: [],
    sourceMap: {},
  });
  const merged = mergeHistoryItems([withEpisodes], [compact]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].playbackPosition, 2200);
  assert.equal(merged[0].episodes.length, 1);
  assert.equal(merged[0].episodes[0].name, '第12集');
});

test('historyStateEqual compares playback state only', () => {
  const a = makeItem({ timestamp: 100, playbackPosition: 2142 });
  const b = makeItem({ timestamp: 100, playbackPosition: 2142, episodes: [{ name: 'x', url: 'u', index: 0 }] });
  assert.equal(historyStateEqual([a], [b]), true);
  assert.equal(historyStateEqual([a], [makeItem({ timestamp: 101 })]), false);
});

test('historyStateFingerprint is deterministic regardless of order', () => {
  const a = makeItem({ title: 'A', timestamp: 10 });
  const b = makeItem({ title: 'B', timestamp: 20 });
  assert.equal(
    historyStateFingerprint([a, b]),
    historyStateFingerprint([b, a])
  );
});

test('extractHistoryItems handles envelopes and bare arrays', () => {
  const item = makeItem();
  const normalized = normalizeHistoryItem(item);
  assert.ok(normalized);
  assert.deepEqual(extractHistoryItems({ version: 1, updatedAt: 5, items: [item] }), [normalized]);
  assert.deepEqual(extractHistoryItems({ history: [item] }), [normalized]);
  assert.deepEqual(extractHistoryItems([item]), [normalized]);
  assert.deepEqual(extractHistoryItems(null), []);
});

test('compactHistoryItems strips episodes and sourceMap', () => {
  const item = makeItem({ episodes: [{ name: 'x', url: 'u', index: 0 }], sourceMap: { a: 'v' } });
  const compact = compactHistoryItems([item]);
  assert.equal(compact.length, 1);
  assert.deepEqual(compact[0].episodes, []);
  assert.equal(compact[0].sourceMap, undefined);
  assert.equal(compact[0].playbackPosition, 120);
});

test('truncateHistoryItemsForSize keeps newest items within budget', () => {
  const items = [
    makeItem({ title: 'Old', timestamp: 100 }),
    makeItem({ title: 'New', timestamp: 200 }),
    makeItem({ title: 'Newer', timestamp: 300 }),
  ];
  const truncated = truncateHistoryItemsForSize(items, JSON.stringify([items[2]]).length + 40);
  assert.ok(truncated.length >= 1);
  assert.equal(truncated[0].title, 'Newer');
});

test('canonicalizeTitle collapses cross-source title variants', () => {
  const base = canonicalizeTitle('狂飙');
  assert.equal(canonicalizeTitle('狂飙(2023)'), base);
  assert.equal(canonicalizeTitle('狂飙 4K'), base);
  assert.equal(canonicalizeTitle('狂飙[国语]'), base);
  assert.equal(canonicalizeTitle('狂飙 1080P'), base);
  assert.equal(canonicalizeTitle('狂飙（2023）'), base); // full-width parens
  assert.equal(canonicalizeTitle('　狂飙　高清　'), base); // ideographic spaces
});

test('canonicalizeTitle keeps seasons and in-title numbers', () => {
  assert.equal(canonicalizeTitle('权力的游戏 第1季'), '权力的游戏 第1季');
  assert.equal(canonicalizeTitle('权力的游戏 S1'), '权力的游戏 s1');
  assert.notEqual(
    canonicalizeTitle('权力的游戏 第1季'),
    canonicalizeTitle('权力的游戏 第2季')
  );
  assert.equal(canonicalizeTitle('流浪地球2'), '流浪地球2');
  assert.equal(canonicalizeTitle('战狼2'), '战狼2');
  assert.equal(canonicalizeTitle('银翼杀手2049'), '银翼杀手2049');
});

test('historyItemKey merges title variants into one key', () => {
  assert.equal(historyItemKey({ title: '狂飙' }), historyItemKey({ title: '狂飙(2023)' }));
  assert.equal(historyItemKey({ title: '狂飙 4K' }), historyItemKey({ title: '狂飙[国语]' }));
  assert.notEqual(
    historyItemKey({ title: '权力的游戏 第1季' }),
    historyItemKey({ title: '权力的游戏 第2季' })
  );
});

test('mergeHistoryItems collapses title-variant entries into one record', () => {
  const a = makeItem({ title: '狂飙', timestamp: 100, playbackPosition: 500 });
  const b = makeItem({ title: '狂飙(2023)', timestamp: 200, playbackPosition: 800 });
  const merged = mergeHistoryItems([a], [b]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].playbackPosition, 800);
  assert.equal(merged[0].showIdentifier, 'title:狂飙');
});

test('canonicalizeTitle strips composite and glued noise suffixes', () => {
  const base = canonicalizeTitle('狂飙');
  assert.equal(canonicalizeTitle('狂飙(国语中字)'), base);
  assert.equal(canonicalizeTitle('狂飙 1080P国语'), base);
  assert.equal(canonicalizeTitle('狂飙4K'), base); // glued ASCII quality
  assert.equal(canonicalizeTitle('三体高清'), '三体'); // glued CJK quality
});

test('canonicalizeTitle strips episode-count / progress markers', () => {
  const base = canonicalizeTitle('狂飙');
  assert.equal(canonicalizeTitle('狂飙 全39集'), base);
  assert.equal(canonicalizeTitle('狂飙(更新至39集)'), base);
  assert.equal(canonicalizeTitle('狂飙 39集全'), base);
  assert.equal(canonicalizeTitle('狂飙 全集'), base);
  assert.equal(canonicalizeTitle('狂飙 已完结'), base);
  assert.equal(canonicalizeTitle('狂飙 完结'), base);
  // In-title numbers are still preserved.
  assert.equal(canonicalizeTitle('流浪地球2'), '流浪地球2');
});
