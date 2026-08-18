/**
 * User Watch History Sync API Route (Edge Runtime)
 *
 * Cross-device viewing history + playback progress storage, backed by
 * Upstash Redis under `user:history:<profileId>`.
 *
 * GET  — read the profile's cloud history.
 * PUT  — merge a client's full history into the stored history (per-show,
 *        newest-timestamp-wins; never a blind overwrite).
 * POST — alias of PUT (used by navigator.sendBeacon on page leave, which
 *        only supports POST).
 * DELETE — remove specific shows (body { showIdentifiers: string[] }) or
 *        clear the whole list (body { clear: true }). Best-effort deletion:
 *        a stale device's pull merge (union) can still resurrect an entry.
 *
 * Session/profileId come exclusively from the signed server cookie — the
 * client can never pick another profile's key.
 */

import { NextRequest, NextResponse } from 'next/server';
import { authenticationRequiredResponse } from '@/lib/server/api-responses';
import { getServerSession } from '@/lib/server/auth';
import { getRedisClient } from '@/lib/server/redis';
import {
  extractHistoryItems,
  historyItemKey,
  mergeHistoryItems,
  sanitizeHistoryItems,
  toHistoryEnvelope,
} from '@/lib/history/sync-utils';

export const runtime = 'edge';

const MAX_REQUEST_BYTES = 8 * 1024 * 1024; // 8MB cap against absurd payloads

function historyKey(profileId: string): string {
  const safe = profileId.replace(/[^a-zA-Z0-9_-]/g, '');
  return `user:history:${safe}`;
}

function syncUnavailableResponse() {
  return NextResponse.json(
    { error: 'Server-side sync is not configured on this deployment' },
    { status: 503 }
  );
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
    const stored = await redis.get(historyKey(profileId));
    // Collapse legacy title-variant entries under the canonical key
    // (e.g. "狂飙" / "狂飙(2023)" / "狂飙 4K" merge into one record).
    const items = mergeHistoryItems([], extractHistoryItems(stored));

    if (items.length === 0) {
      return NextResponse.json({ success: true, data: null });
    }

    const storedUpdatedAt = (stored as { updatedAt?: unknown } | null)?.updatedAt;
    const updatedAt = typeof storedUpdatedAt === 'number' ? storedUpdatedAt : Date.now();

    return NextResponse.json({
      success: true,
      data: toHistoryEnvelope(items, updatedAt),
    });
  } catch (error) {
    console.error('History read error:', error);
    return NextResponse.json({ error: 'Failed to read history' }, { status: 500 });
  }
}

async function handleWrite(request: NextRequest): Promise<NextResponse> {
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

  // Accept { items: [...] } or a bare array
  const rawItems = body && typeof body === 'object' && Array.isArray((body as Record<string, unknown>).items)
    ? (body as Record<string, unknown>).items
    : body;

  const incoming = sanitizeHistoryItems(rawItems);
  const key = historyKey(profileId);

  try {
    const existingRaw = await redis.get(key);
    const existing = extractHistoryItems(existingRaw);
    // mergeHistoryItems keys by canonical title, so legacy title-variant
    // entries stored under the old key are collapsed into a single record
    // on write (automatic one-time convergence).
    const merged = mergeHistoryItems(existing, incoming);

    const now = Date.now();
    await redis.set(key, toHistoryEnvelope(merged, now));

    return NextResponse.json({
      success: true,
      data: { updatedAt: now, count: merged.length },
    });
  } catch (error) {
    console.error('History write error:', error);
    return NextResponse.json({ error: 'Failed to save history' }, { status: 500 });
  }
}

export async function PUT(request: NextRequest) {
  return handleWrite(request);
}

export async function POST(request: NextRequest) {
  return handleWrite(request);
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
  const rawKeys = Array.isArray(record.showIdentifiers) ? record.showIdentifiers : [];
  const keys = rawKeys
    .filter((key): key is string => typeof key === 'string')
    .map((key) => key.trim())
    .filter((key) => key.length > 0);

  if (!clear && keys.length === 0) {
    return NextResponse.json(
      { error: 'Provide showIdentifiers to delete or clear: true' },
      { status: 400 }
    );
  }

  const key = historyKey(profileId);

  try {
    const existingRaw = await redis.get(key);
    const existing = extractHistoryItems(existingRaw);

    // Match by canonical key so legacy title-variant entries are removed too.
    const targetKeys = new Set(keys);
    const remaining = clear
      ? []
      : existing.filter((item) => !targetKeys.has(historyItemKey(item)));

    const now = Date.now();
    await redis.set(key, toHistoryEnvelope(remaining, now));

    return NextResponse.json({
      success: true,
      data: { updatedAt: now, count: remaining.length },
    });
  } catch (error) {
    console.error('History delete error:', error);
    return NextResponse.json({ error: 'Failed to delete history' }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  return handleDelete(request);
}
