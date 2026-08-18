/**
 * User Search History Sync API Route (Edge Runtime)
 *
 * Cross-device search keyword sync, backed by Upstash Redis under
 * `user:searchHistory:<profileId>`.
 *
 * GET    — read the profile's cloud search history.
 * POST   — merge incoming items (per-query, newest-timestamp-wins) into the
 *          stored list and return the merged result.
 * DELETE — remove specific queries (body { queries: string[] }) or clear the
 *          whole list (body { clear: true }), then return the updated result.
 *
 * Session/profileId come exclusively from the signed server cookie — the
 * client can never pick another profile's key.
 */

import { NextRequest, NextResponse } from 'next/server';
import { authenticationRequiredResponse } from '@/lib/server/api-responses';
import { getServerSession } from '@/lib/server/auth';
import { getRedisClient } from '@/lib/server/redis';
import {
  extractSearchHistoryItems,
  mergeSearchHistoryItems,
  sanitizeSearchHistoryItems,
  searchQueryKey,
  toSearchHistoryEnvelope,
} from '@/lib/search-history/sync-utils';
import type { SearchHistoryItem } from '@/lib/store/search-history-store';

export const runtime = 'edge';

const MAX_REQUEST_BYTES = 1024 * 1024; // 1MB cap against absurd payloads

function searchHistoryKey(profileId: string): string {
  const safe = profileId.replace(/[^a-zA-Z0-9_-]/g, '');
  return `user:searchHistory:${safe}`;
}

function syncUnavailableResponse() {
  return NextResponse.json(
    { error: 'Server-side sync is not configured on this deployment' },
    { status: 503 }
  );
}

async function readItems(profileId: string): Promise<SearchHistoryItem[]> {
  const redis = getRedisClient();
  if (!redis) return [];
  const stored = await redis.get(searchHistoryKey(profileId));
  return extractSearchHistoryItems(stored);
}

export async function GET(request: NextRequest) {
  const session = await getServerSession(request);
  const profileId = session?.profileId;

  if (!profileId) {
    return authenticationRequiredResponse();
  }

  const redis = getRedisClient();
  if (!redis) {
    return syncUnavailableResponse();
  }

  try {
    const items = await readItems(profileId);

    if (items.length === 0) {
      return NextResponse.json({ success: true, data: null });
    }

    const stored = await redis.get(searchHistoryKey(profileId));
    const storedUpdatedAt = (stored as { updatedAt?: unknown } | null)?.updatedAt;
    const updatedAt = typeof storedUpdatedAt === 'number' ? storedUpdatedAt : Date.now();

    return NextResponse.json({
      success: true,
      data: toSearchHistoryEnvelope(items, updatedAt),
    });
  } catch (error) {
    console.error('Search history read error:', error);
    return NextResponse.json({ error: 'Failed to read search history' }, { status: 500 });
  }
}

async function handleMerge(request: NextRequest): Promise<NextResponse> {
  const session = await getServerSession(request);
  const profileId = session?.profileId;

  if (!profileId) {
    return authenticationRequiredResponse();
  }

  const contentLength = request.headers.get('content-length');
  if (contentLength && Number(contentLength) > MAX_REQUEST_BYTES) {
    return NextResponse.json({ error: 'Payload too large' }, { status: 413 });
  }

  const redis = getRedisClient();
  if (!redis) {
    return syncUnavailableResponse();
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const rawItems =
    body && typeof body === 'object' && Array.isArray((body as Record<string, unknown>).items)
      ? (body as Record<string, unknown>).items
      : body;

  const incoming = sanitizeSearchHistoryItems(rawItems);
  const key = searchHistoryKey(profileId);

  try {
    const existing = await readItems(profileId);
    const merged = mergeSearchHistoryItems(existing, incoming);

    const now = Date.now();
    await redis.set(key, toSearchHistoryEnvelope(merged, now));

    return NextResponse.json({
      success: true,
      data: { updatedAt: now, count: merged.length },
    });
  } catch (error) {
    console.error('Search history write error:', error);
    return NextResponse.json({ error: 'Failed to save search history' }, { status: 500 });
  }
}

async function handleDelete(request: NextRequest): Promise<NextResponse> {
  const session = await getServerSession(request);
  const profileId = session?.profileId;

  if (!profileId) {
    return authenticationRequiredResponse();
  }

  const redis = getRedisClient();
  if (!redis) {
    return syncUnavailableResponse();
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const record = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const clear = record.clear === true;
  const rawQueries = Array.isArray(record.queries) ? record.queries : [];

  const queries = rawQueries
    .filter((q): q is string => typeof q === 'string')
    .map((q) => q.trim())
    .filter((q) => q.length > 0)
    .map(searchQueryKey);

  if (!clear && queries.length === 0) {
    return NextResponse.json(
      { error: 'Provide queries to delete or clear: true' },
      { status: 400 }
    );
  }

  const key = searchHistoryKey(profileId);

  try {
    const existing = await readItems(profileId);
    const remaining = clear
      ? []
      : existing.filter((item) => !queries.includes(searchQueryKey(item.query)));

    const now = Date.now();
    await redis.set(key, toSearchHistoryEnvelope(remaining, now));

    return NextResponse.json({
      success: true,
      data: { updatedAt: now, count: remaining.length },
    });
  } catch (error) {
    console.error('Search history delete error:', error);
    return NextResponse.json({ error: 'Failed to delete search history' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  return handleMerge(request);
}

export async function DELETE(request: NextRequest) {
  return handleDelete(request);
}
