/**
 * useAutoSourceSelection - Automatically pick the lowest-latency source when
 * entering the player with multiple grouped sources.
 *
 * Inspired by MoonTVPlus's `preferBestSource`: instead of forcing the user to
 * play the URL-specified source and manually switch, we re-measure every
 * source once on entry (parallel `/api/ping` against each source baseUrl,
 * resolving baseUrls from the settings configs like EpisodeList does) and
 * redirect to the fastest one — preserving episode / gs / premium params.
 *
 * Guards:
 *  - runs at most once per page instance;
 *  - single-source pages are untouched;
 *  - the current source is kept when it is already the fastest (or within
 *    SWITCH_THRESHOLD_MS of it);
 *  - when every probe fails, nothing happens and the URL source plays.
 */

import { useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { settingsStore } from '@/lib/store/settings-store';
import type { SourceInfo } from '@/components/player/EpisodeList';

const PING_TIMEOUT_MS = 8_000;
const SWITCH_THRESHOLD_MS = 200;

interface UseAutoSourceSelectionOptions {
  /** All known sources for the current show (grouped/gs list). */
  sources: SourceInfo[];
  /** The source id currently loaded from the URL. */
  currentSource: string;
  title: string;
  episode: number;
  gsKey?: string | null;
  isPremium?: boolean;
}

export function useAutoSourceSelection({
  sources,
  currentSource,
  title,
  episode,
  gsKey,
  isPremium = false,
}: UseAutoSourceSelectionOptions) {
  const router = useRouter();
  const ranRef = useRef(false);

  useEffect(() => {
    if (ranRef.current) return;
    if (sources.length <= 1) return;
    ranRef.current = true;

    let cancelled = false;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;

    const run = async () => {
      const settings = settingsStore.getSettings();
      const allConfigs = [...settings.sources, ...settings.premiumSources];
      const baseUrlById = new Map(allConfigs.map((config) => [config.id, config.baseUrl]));

      const results = await Promise.allSettled(
        sources.map(async (source) => {
          const baseUrl = baseUrlById.get(source.source);
          if (!baseUrl) return { source: source.source, latency: Number.POSITIVE_INFINITY };

          const controller = new AbortController();
          timeoutId = setTimeout(() => controller.abort(), PING_TIMEOUT_MS);
          try {
            const response = await fetch('/api/ping', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ url: baseUrl }),
              signal: controller.signal,
            });
            if (!response.ok) {
              return { source: source.source, latency: Number.POSITIVE_INFINITY };
            }
            const data: unknown = await response.json();
            const latency =
              data && typeof data === 'object' && typeof (data as { latency?: unknown }).latency === 'number'
                ? (data as { latency: number }).latency
                : Number.POSITIVE_INFINITY;
            return { source: source.source, latency };
          } catch {
            return { source: source.source, latency: Number.POSITIVE_INFINITY };
          } finally {
            if (timeoutId) clearTimeout(timeoutId);
          }
        })
      );

      if (cancelled) return;

      const measured = results
        .filter(
          (result): result is PromiseFulfilledResult<{ source: string; latency: number }> =>
            result.status === 'fulfilled'
        )
        .map((result) => result.value)
        .filter((result) => Number.isFinite(result.latency));

      if (measured.length === 0) return;

      const best = measured.reduce((a, b) => (b.latency < a.latency ? b : a));
      if (best.source === currentSource) return;

      const currentMeasured = measured.find((result) => result.source === currentSource);
      // Keep the current source unless a probe failed for it or the best one
      // is meaningfully faster (beyond the threshold).
      if (currentMeasured && best.latency - currentMeasured.latency >= -SWITCH_THRESHOLD_MS) {
        return;
      }

      const bestSourceInfo = sources.find((source) => source.source === best.source);
      if (!bestSourceInfo) return;

      const params = new URLSearchParams();
      params.set('id', String(bestSourceInfo.id));
      params.set('source', best.source);
      if (title) params.set('title', title);
      params.set('episode', String(episode));
      if (gsKey) params.set('gs', gsKey);
      if (isPremium) params.set('premium', '1');
      router.replace(`/player?${params.toString()}`, { scroll: false });
    };

    void run();

    return () => {
      cancelled = true;
      if (timeoutId) clearTimeout(timeoutId);
    };
  }, [sources, currentSource, title, episode, gsKey, isPremium, router]);
}
