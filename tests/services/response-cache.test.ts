/**
 * @fileoverview Response cache: byte accounting at the real budget, least-recently-used
 * eviction, expiry on the fake clock, the per-entry ceiling, the policy constants, and the
 * hit/miss counter at the service's call sites.
 *
 * Entries at the 256 MiB budget are views over one shared buffer: the cache charges each
 * view its `byteLength`, so the real bound is exercised without allocating it.
 * @module tests/services/response-cache.test
 */

import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { createCounter } from '@cyanheads/mcp-ts-core/utils';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';
import {
  getOpenLibraryService,
  initOpenLibraryService,
} from '@/services/open-library/open-library-service.js';
import {
  CACHE_TTL_MS,
  RESPONSE_CACHE_MAX_BYTES,
  RESPONSE_CACHE_MAX_ENTRY_BYTES,
  ResponseCache,
} from '@/services/open-library/response-cache.js';

const telemetry = vi.hoisted(() => ({ add: vi.fn() }));
vi.mock('@cyanheads/mcp-ts-core/utils', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  createCounter: vi.fn(() => ({ add: telemetry.add })),
}));
/** Mock call history is cleared before each test, so the import-time creation is read here. */
const counterCreations = [...vi.mocked(createCounter).mock.calls];

const MIB = 1024 * 1024;
/** Fixed charge per entry beyond its body and key. */
const OVERHEAD = 384;
const shared = new ArrayBuffer(4 * MIB + 1);

/** A body of `bytes` bytes — a fresh view over the shared buffer. */
const body = (bytes: number) => new Uint8Array(shared, 0, bytes);
/** Four-character keys, charged 8 bytes each. */
const key = (i: number) => `k${String(i).padStart(3, '0')}`;
/** The body size whose entry is charged exactly 4 MiB under a four-character key. */
const QUARTER_GIB_SLICE = 4 * MIB - 8 - OVERHEAD;
const HOUR = 3_600_000;

/** Fills the cache to exactly its budget with 64 entries charged 4 MiB each. */
function fillExactly(cache: ResponseCache, ttlMs = HOUR): void {
  for (let i = 0; i < 64; i++) cache.set(key(i), body(QUARTER_GIB_SLICE), ttlMs);
}

const present = (cache: ResponseCache, keys: string[]) =>
  keys.filter((k) => cache.get(k) !== undefined);
const range = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, i) => key(from + i));

describe('response cache policy', () => {
  it('pins the budget, the entry ceiling, and every call site TTL', () => {
    expect(RESPONSE_CACHE_MAX_BYTES).toBe(268_435_456);
    expect(RESPONSE_CACHE_MAX_ENTRY_BYTES).toBe(4_194_304);
    expect(CACHE_TTL_MS).toEqual({
      record: 86_400_000,
      bibkeys: 86_400_000,
      editions_page: 3_600_000,
      author_works_page: 3_600_000,
      full_text: 3_600_000,
      book_search: 900_000,
      author_search: 900_000,
      subject: 900_000,
    });
  });
});

describe('ResponseCache', () => {
  afterEach(() => vi.useRealTimers());

  it('returns the stored bytes and misses an unknown key', () => {
    const cache = new ResponseCache();
    const bytes = new TextEncoder().encode('{"key":"/works/OL1W"}');
    cache.set('https://openlibrary.org/works/OL1W.json', bytes, HOUR);
    expect(cache.get('https://openlibrary.org/works/OL1W.json')).toEqual(bytes);
    expect(cache.get('https://openlibrary.org/works/OL2W.json')).toBeUndefined();
  });

  it('keeps entries charged exactly the budget', () => {
    const cache = new ResponseCache();
    fillExactly(cache);
    expect(present(cache, range(0, 64))).toHaveLength(64);
  });

  it('evicts the least recently used entry once the total passes the budget by one byte', () => {
    const cache = new ResponseCache();
    for (let i = 0; i < 63; i++) cache.set(key(i), body(QUARTER_GIB_SLICE), HOUR);
    cache.set(key(63), body(QUARTER_GIB_SLICE + 1), HOUR);
    expect(present(cache, range(0, 64))).toEqual(range(1, 64));
  });

  it('treats a read as a use, so the entry read last is evicted last', () => {
    const cache = new ResponseCache();
    fillExactly(cache);
    cache.get(key(0));
    cache.set(key(64), body(1), HOUR);
    expect(present(cache, [key(0), key(1), key(2)])).toEqual([key(0), key(2)]);
  });

  it('releases the old charge when a key is stored again', () => {
    const cache = new ResponseCache();
    fillExactly(cache);
    cache.set(key(63), body(QUARTER_GIB_SLICE), HOUR);
    expect(present(cache, range(0, 64))).toHaveLength(64);
  });

  it('serves nothing from a body over 4 MiB, even under a key that held an answer', () => {
    const cache = new ResponseCache();
    cache.set('at-ceiling', body(4 * MIB), HOUR);
    cache.set('over-ceiling', body(4 * MIB + 1), HOUR);
    expect(cache.get('at-ceiling')?.byteLength).toBe(4 * MIB);
    expect(cache.get('over-ceiling')).toBeUndefined();

    cache.set('at-ceiling', body(4 * MIB + 1), HOUR);
    expect(cache.get('at-ceiling')).toBeUndefined();
  });

  it('misses an entry at its TTL and releases its bytes on that read', () => {
    vi.useFakeTimers();
    const cache = new ResponseCache();
    cache.set(key(0), body(QUARTER_GIB_SLICE), 1_000);
    for (let i = 1; i < 64; i++) cache.set(key(i), body(QUARTER_GIB_SLICE), HOUR);

    vi.advanceTimersByTime(999);
    expect(cache.get(key(0))).toBeDefined();
    vi.advanceTimersByTime(1);
    expect(cache.get(key(0))).toBeUndefined();

    // The expired entry's 4 MiB were released, so storing one more evicts nothing.
    cache.set(key(64), body(QUARTER_GIB_SLICE), HOUR);
    expect(present(cache, range(1, 65))).toHaveLength(64);
  });

  it('keeps exactly the newest entries that fit the budget across a long run of varied sizes', () => {
    const cache = new ResponseCache();
    let seed = 7;
    const next = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed;
    };
    const charges: number[] = [];
    for (let i = 0; i < 400; i++) {
      const bytes = 1 + (next() % (4 * MIB));
      charges.push(bytes + 8 + OVERHEAD);
      cache.set(key(i), body(bytes), HOUR);
    }

    // With no reads, the survivors are the longest run of newest entries whose charges fit.
    let total = 0;
    let oldestSurvivor = charges.length;
    while (oldestSurvivor > 0 && total + charges[oldestSurvivor - 1]! <= RESPONSE_CACHE_MAX_BYTES) {
      total += charges[--oldestSurvivor]!;
    }
    expect(oldestSurvivor).toBeGreaterThan(0);
    expect(present(cache, range(0, 400))).toEqual(range(oldestSurvivor, 400));
  });
});

describe('cache lookup counter', () => {
  let fetchSpy: MockInstance<typeof globalThis.fetch>;
  const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });
  const recorded = () => telemetry.add.mock.calls.map(([, labels]) => labels);

  beforeEach(() => {
    initOpenLibraryService();
    telemetry.add.mockClear();
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unmocked fetch'));
  });
  afterEach(() => vi.restoreAllMocks());

  it('is created once, as openlibrary.cache_lookups', () => {
    expect(counterCreations).toEqual([
      ['openlibrary.cache_lookups', 'Response-cache lookups by call site and result', '{lookups}'],
    ]);
  });

  it('records a miss and then a hit by call site', async () => {
    fetchSpy.mockImplementation(() =>
      Promise.resolve(json({ key: '/works/OL1W', type: { key: '/type/work' }, title: 'Dune' })),
    );
    await getOpenLibraryService().getWork('OL1W', createMockContext());
    await getOpenLibraryService().getWork('OL1W', createMockContext());
    expect(recorded()).toEqual([
      { site: 'record', result: 'miss' },
      { site: 'record', result: 'hit' },
    ]);
    expect(telemetry.add.mock.calls.every(([count]) => count === 1)).toBe(true);
  });

  it('records nothing for the availability lookup', async () => {
    fetchSpy.mockImplementation((input) =>
      Promise.resolve(
        String(input).includes('fields=key%2Cia%2Cavailability')
          ? json({ docs: [{ key: '/works/OL1W', availability: { status: 'open' } }] })
          : json({
              numFound: 1,
              start: 0,
              docs: [{ key: '/works/OL1W', title: 'Dune', ia: ['x'] }],
            }),
      ),
    );
    await getOpenLibraryService().searchBooks(
      { query: 'dune', limit: 10, offset: 0, include_availability: true },
      createMockContext(),
    );
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(recorded()).toEqual([{ site: 'book_search', result: 'miss' }]);
  });

  it('counts a refreshed record as a miss even when it is cached', async () => {
    fetchSpy.mockImplementation((input) =>
      Promise.resolve(
        String(input).includes('/editions.json')
          ? new Response('{}', { status: 404 })
          : json({ key: '/works/OL1W', type: { key: '/type/work' }, title: 'Dune' }),
      ),
    );
    await getOpenLibraryService().getWork('OL1W', createMockContext());
    await getOpenLibraryService().getEditions('OL1W', 10, 0, createMockContext());
    expect(recorded()).toEqual([
      { site: 'record', result: 'miss' },
      { site: 'editions_page', result: 'miss' },
      { site: 'record', result: 'miss' },
    ]);
  });
});
