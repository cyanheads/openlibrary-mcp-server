/**
 * @fileoverview In-process cache of Open Library response bodies: a byte-bounded
 * LRU with per-entry expiry, the policy each call site stores its answers under,
 * and the hit/miss counter.
 * @module services/open-library/response-cache
 */

import { createCounter } from '@cyanheads/mcp-ts-core/utils';

/**
 * Retained-byte budget for the whole cache: one-eighth of the hosted
 * container's 2 GiB limit, leaving room for evicted entries still awaiting
 * collection and for the working set of concurrent calls.
 */
export const RESPONSE_CACHE_MAX_BYTES = 256 * 1024 * 1024;

/**
 * Largest body the cache stores. The heaviest cacheable body at any tool's page
 * ceiling is just under 2 MB (a 1000-row book search), so this admits every
 * page shape with room to spare while keeping one entry at most 1/64 of the
 * budget. A larger body is served, not stored.
 */
export const RESPONSE_CACHE_MAX_ENTRY_BYTES = 4 * 1024 * 1024;

/**
 * Heap one entry occupies beyond its body and key — the `Map` slot, the entry
 * record, and the `Uint8Array` header: 168–190 bytes under Bun and 311–327
 * under Node. Charging it keeps a cache full of small records (a merge stub is a
 * few hundred bytes) inside its budget.
 */
const ENTRY_OVERHEAD_BYTES = 384;

/** The call sites that read and store through the cache; also the counter's `site` label. */
export type CacheSite =
  | 'record'
  | 'bibkeys'
  | 'editions_page'
  | 'author_works_page'
  | 'book_search'
  | 'author_search'
  | 'subject'
  | 'full_text';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

/**
 * How long each call site's answers are reused.
 *
 * - Work and author records, merge stubs included, and fully resolved bibkeys
 *   batches: a day. Records are edited rarely and shared across tools and
 *   callers; a lookup that must not trust a cached record refreshes it instead.
 * - Editions and author-works pages: an hour, since new editions are imported
 *   continuously.
 * - Full-text pages: an hour. The index changes slowly, and a repeat is often a
 *   retry after a client gave up on a slow search.
 * - Book search, author search, and subject pages: 15 minutes. They are ranked
 *   and index-dependent, so reindexing should show promptly.
 */
export const CACHE_TTL_MS: Readonly<Record<CacheSite, number>> = {
  record: 24 * HOUR_MS,
  bibkeys: 24 * HOUR_MS,
  editions_page: HOUR_MS,
  author_works_page: HOUR_MS,
  full_text: HOUR_MS,
  book_search: 15 * MINUTE_MS,
  author_search: 15 * MINUTE_MS,
  subject: 15 * MINUTE_MS,
};

/** How one request uses the cache. */
export type CachePolicy = {
  site: CacheSite;
  /**
   * True when a parsed body is a complete answer worth reusing. Only a body that
   * passed every failure check reaches it; an empty or partial answer returns
   * false, so the next call asks again.
   */
  isAnswer: (body: unknown) => boolean;
  /** Skip the read and fetch fresh, still storing the answer it brings. */
  refresh?: boolean;
};

type Entry = { body: Uint8Array; expiresAt: number; chargedBytes: number };

/**
 * Least-recently-used map from request URL to response body bytes, bounded by
 * the bytes it retains rather than by an entry count. A read refreshes an
 * entry's recency, and an expired entry is a miss, dropped on that read. A store
 * that takes the total past {@link RESPONSE_CACHE_MAX_BYTES} evicts from the
 * least recently used end until it fits.
 */
export class ResponseCache {
  /** Iteration order is recency order: a hit re-inserts, so the first key is the least recently used. */
  private readonly entries = new Map<string, Entry>();
  private retainedBytes = 0;

  /** The body stored under `key`, or `undefined` when none is stored or it has expired. */
  get(key: string): Uint8Array | undefined {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.remove(key);
    if (Date.now() >= entry.expiresAt) return;
    // Re-inserting moves the key to the most recently used end.
    this.insert(key, entry);
    return entry.body;
  }

  /**
   * Stores `body` under `key` for `ttlMs`, replacing whatever was stored there.
   * A body over {@link RESPONSE_CACHE_MAX_ENTRY_BYTES} is not stored. An entry is
   * charged its body bytes, two bytes per key code unit, and its fixed overhead.
   */
  set(key: string, body: Uint8Array, ttlMs: number): void {
    this.remove(key);
    if (body.byteLength > RESPONSE_CACHE_MAX_ENTRY_BYTES) return;
    this.insert(key, {
      body,
      expiresAt: Date.now() + ttlMs,
      chargedBytes: body.byteLength + 2 * key.length + ENTRY_OVERHEAD_BYTES,
    });
    for (const oldest of this.entries.keys()) {
      if (this.retainedBytes <= RESPONSE_CACHE_MAX_BYTES) break;
      this.remove(oldest);
    }
  }

  private insert(key: string, entry: Entry): void {
    this.entries.set(key, entry);
    this.retainedBytes += entry.chargedBytes;
  }

  private remove(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key);
    this.retainedBytes -= entry.chargedBytes;
  }
}

const lookups = createCounter(
  'openlibrary.cache_lookups',
  'Response-cache lookups by call site and result',
  '{lookups}',
);

/** Records one cache lookup; a refresh that skips the read counts as a miss. */
export function recordCacheLookup(site: CacheSite, result: 'hit' | 'miss'): void {
  lookups.add(1, { site, result });
}
