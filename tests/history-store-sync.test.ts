/**
 * History store sync behavior tests.
 *
 * Covers the cross-source unification rules implemented in the store:
 *  - a "page just opened" placeholder write (duration <= 0) never wipes the
 *    real playback state already stored under the same canonical title
 *    (mirrors the cloud `mergeHistoryItems` placeholder rule);
 *  - source title variants ("狂飙" / "狂飙(2023)" / "狂飙 4K") collapse into
 *    a single entry, so cross-device sync works across different sources;
 *  - season markers ("第X季") stay separate.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { useHistoryStore } from '@/lib/store/history-store';

function reset() {
  useHistoryStore.setState({ viewingHistory: [] });
}

test('placeholder write does not wipe real progress across sources', () => {
  reset();
  const store = useHistoryStore.getState();

  // Device A watched episode 3 (index 2) on source X up to 500s.
  store.addToHistory('vid-x', '狂飙', 'https://src-x/3.m3u8', 2, 'sourceX', 500, 1800);
  const first = useHistoryStore.getState().viewingHistory[0];
  assert.equal(first.showIdentifier, 'title:狂飙');

  // Device B opens the same show from source Y under a title variant; the
  // detail page writes the placeholder (position 0, duration 0).
  store.addToHistory('vid-y', '狂飙(2023)', 'https://src-y/3.m3u8', 2, 'sourceY', 0, 0);

  const after = useHistoryStore.getState().viewingHistory;
  assert.equal(after.length, 1, 'title variants must collapse into one entry');
  assert.equal(after[0].playbackPosition, 500, 'placeholder must not wipe progress');
  assert.equal(after[0].duration, 1800);
  assert.equal(after[0].timestamp, first.timestamp, 'placeholder must not refresh the timestamp');
  // The memory point still follows the current source (source identity advances).
  assert.equal(after[0].source, 'sourceY');
  assert.equal(after[0].videoId, 'vid-y');
  assert.equal(after[0].url, 'https://src-y/3.m3u8');
});

test('real progress write updates playback state and timestamp', () => {
  reset();
  const store = useHistoryStore.getState();

  store.addToHistory('vid-x', '狂飙', 'https://src-x/3.m3u8', 2, 'sourceX', 500, 1800);
  const before = useHistoryStore.getState().viewingHistory[0];

  // A genuine saveProgress write (not a placeholder) overwrites progress.
  store.addToHistory('vid-x', '狂飙 4K', 'https://src-x/3.m3u8', 2, 'sourceX', 800, 1800);

  const after = useHistoryStore.getState().viewingHistory;
  assert.equal(after.length, 1);
  assert.equal(after[0].playbackPosition, 800);
  assert.ok(after[0].timestamp >= before.timestamp);
});

test('placeholder write on an empty entry still creates the entry', () => {
  reset();
  const store = useHistoryStore.getState();

  // First ever visit: placeholder entry is created (nothing to protect).
  store.addToHistory('vid-z', '漫长的季节', 'https://src-z/1.m3u8', 0, 'sourceZ', 0, 0);

  const after = useHistoryStore.getState().viewingHistory;
  assert.equal(after.length, 1);
  assert.equal(after[0].playbackPosition, 0);
  assert.equal(after[0].duration, 0);
});

test('different seasons never merge', () => {
  reset();
  const store = useHistoryStore.getState();

  store.addToHistory('s1', '权力的游戏 第1季', 'https://s1/1.m3u8', 0, 'sourceX', 100, 1800);
  store.addToHistory('s2', '权力的游戏 第2季', 'https://s2/1.m3u8', 0, 'sourceX', 50, 1800);

  assert.equal(useHistoryStore.getState().viewingHistory.length, 2);
});
