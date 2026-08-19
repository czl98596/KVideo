import assert from 'node:assert/strict';
import test from 'node:test';

import { groupVideosByCanonicalTitle } from '@/lib/utils/group-videos';
import type { Video } from '@/lib/types';

function makeVideo(overrides: Partial<Video> = {}): Video {
  return {
    vod_id: 1,
    vod_name: 'Test Show',
    vod_pic: '',
    source: 'source-a',
    sourceName: 'Source A',
    ...overrides,
  };
}

test('groups cross-source title variants into one canonical group', () => {
  const videos = [
    makeVideo({ vod_id: 1, vod_name: '狂飙', source: 'zuida' }),
    makeVideo({ vod_id: 2, vod_name: '狂飙(2023)', source: 'feifan' }),
    makeVideo({ vod_id: 3, vod_name: '狂飙 4K', source: 'wolong' }),
  ];
  const groups = groupVideosByCanonicalTitle(videos);
  assert.equal(groups.size, 1);
  assert.equal(groups.get('狂飙')?.length, 3);
});

test('groups episode-progress title variants into one group', () => {
  const videos = [
    makeVideo({ vod_id: 1, vod_name: '狂飙', source: 'zuida' }),
    makeVideo({ vod_id: 2, vod_name: '狂飙 全39集', source: 'feifan' }),
    makeVideo({ vod_id: 3, vod_name: '狂飙(更新至39集)', source: 'wolong' }),
    makeVideo({ vod_id: 4, vod_name: '狂飙 全集', source: 'renren' }),
  ];
  const groups = groupVideosByCanonicalTitle(videos);
  assert.equal(groups.size, 1);
  assert.equal(groups.get('狂飙')?.length, 4);
});

test('keeps distinct shows separate even with shared keywords', () => {
  const videos = [
    makeVideo({ vod_name: '权力的游戏 第1季' }),
    makeVideo({ vod_name: '权力的游戏 第2季' }),
    makeVideo({ vod_name: '流浪地球2' }),
  ];
  const groups = groupVideosByCanonicalTitle(videos);
  assert.equal(groups.size, 3);
});

test('empty list yields empty groups', () => {
  assert.equal(groupVideosByCanonicalTitle([]).size, 0);
});
