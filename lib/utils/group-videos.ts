/**
 * Group search-result videos by their canonical title so cross-source title
 * variants ("狂飙" / "狂飙(2023)" / "狂飙 4K") collapse into a single group.
 * Pure helper used by the search grid (components/search/VideoGrid.tsx).
 */

import { canonicalizeTitle } from '@/lib/history/sync-utils';
import type { Video } from '@/lib/types';

export function groupVideosByCanonicalTitle(videos: Video[]): Map<string, Video[]> {
  const groups = new Map<string, Video[]>();

  for (const video of videos) {
    const name = canonicalizeTitle(video.vod_name) || video.vod_name.toLowerCase().trim();
    const bucket = groups.get(name);
    if (bucket) {
      bucket.push(video);
    } else {
      groups.set(name, [video]);
    }
  }

  return groups;
}
