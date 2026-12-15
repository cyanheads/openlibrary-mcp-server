/**
 * @fileoverview Fetch-policy tests: per-endpoint-class attempt timeouts, the
 * shared retry deadline, which upstream failures end a ladder early, how the
 * bibkeys route classifies a non-2xx, and how `openlibrary_get_edition`'s author
 * enrichment degrades.
 *
 * Every test drives the REAL `fetchWithTimeout` → `withRetry` path through a
 * `globalThis.fetch` fake, so a status mapping or retry decision is exercised
 * rather than stubbed. Timeouts and backoffs run on Vitest's fake clock; a
 * "hung" upstream is a fetch that settles only when its signal aborts, exactly
 * as a stalled socket does.
 * @module tests/services/open-library-fetch-policy.test
 */

import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';
import { openlibraryAuthorResource } from '@/mcp-server/resources/definitions/openlibrary-author.resource.js';
import { openlibraryGetEdition } from '@/mcp-server/tools/definitions/openlibrary-get-edition.tool.js';
import { openlibrarySearchAuthors } from '@/mcp-server/tools/definitions/openlibrary-search-authors.tool.js';
import {
  ATTEMPT_TIMEOUT_MS,
  EDITION_ENRICHMENT_CONCURRENCY,
  getOpenLibraryService,
  initOpenLibraryService,
  RETRY_DEADLINE_MS,
} from '@/services/open-library/open-library-service.js';
import { CACHE_TTL_MS, type CacheSite } from '@/services/open-library/response-cache.js';

type FetchArgs = Parameters<typeof globalThis.fetch>;

/** The page HAProxy serves when Open Library has no backend available. */
const HAPROXY_503_PAGE =
  '<html><body><h1>503 Service Unavailable</h1>\nNo server is available to handle this request.\n</body></html>\n';

let fetchSpy: MockInstance<typeof globalThis.fetch>;
/** Fake-clock time at which each request was issued, in call order. */
let requestTimes: number[];

function requestUrl(input: unknown): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  if (input && typeof input === 'object' && 'url' in input) return String(input.url);
  return String(input);
}

/** Routes every request through `handler`, recording when each one was issued. */
function serve(handler: (url: string, init: FetchArgs[1]) => Promise<Response>): void {
  fetchSpy.mockImplementation((input, init) => {
    requestTimes.push(Date.now());
    return handler(requestUrl(input), init);
  });
}

/** A request that never answers: it settles only when its signal aborts. */
function hang(init: FetchArgs[1]): Promise<Response> {
  return new Promise((_resolve, reject) => {
    const signal = init?.signal;
    if (!signal) return;
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
}

/** Resolves with `body` after `ms` of fake-clock time, unless the request aborts first. */
function answerAfter(ms: number, init: FetchArgs[1], response: () => Response): Promise<Response> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(response()), ms);
    init?.signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(init.signal?.reason);
      },
      { once: true },
    );
  });
}

function json(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), { status: 200, ...init });
}

describe('book search validation classification', () => {
  it('preserves cancellation while a book search is in flight', async () => {
    vi.useFakeTimers();
    serve((_url, init) => hang(init));
    const controller = new AbortController();
    const call = track(() =>
      getOpenLibraryService().searchBooks(
        { query: 'dune', limit: 1, offset: 0 },
        createMockContext({ signal: controller.signal }),
      ),
    );
    await vi.advanceTimersByTimeAsync(100);
    controller.abort();
    await vi.advanceTimersByTimeAsync(0);
    await call.done;
    expect(call.state.error).toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
    expect(call.state.error).not.toHaveProperty('data.reason', 'invalid_search_query');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('retries a 429 then classifies the subsequent 422 without a third request', async () => {
    vi.useFakeTimers();
    let attempt = 0;
    serve(() =>
      Promise.resolve(
        ++attempt === 1
          ? json({}, { status: 429, headers: { 'Retry-After': '1' } })
          : json({ detail: [{ msg: 'Invalid search' }] }, { status: 422 }),
      ),
    );
    const call = track(() =>
      getOpenLibraryService().searchBooks(
        { query: 'ab', limit: 1, offset: 0 },
        createMockContext(),
      ),
    );
    await vi.advanceTimersByTimeAsync(5_000);
    await call.done;
    expect(call.state.error).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'invalid_search_query', validation_messages: ['Invalid search'] },
    });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it.each(['ab', '頭痛'])(
    'classifies actual 422 for query %j without mutation or retry',
    async (query) => {
      serve(() =>
        Promise.resolve(
          json(
            {
              detail: [
                {
                  loc: ['query', 'q'],
                  msg: 'Query must contain at least 3 characters',
                  type: 'value_error',
                  input: 'PRIVATE_INPUT',
                },
              ],
              secret: 'PRIVATE_BODY',
            },
            { status: 422 },
          ),
        ),
      );
      await expect(
        getOpenLibraryService().searchBooks(
          { query, title: 'Specific title', limit: 1, offset: 0 },
          createMockContext(),
        ),
      ).rejects.toMatchObject({
        code: JsonRpcErrorCode.ValidationError,
        data: {
          reason: 'invalid_search_query',
          status: 422,
          validation_messages: ['Query must contain at least 3 characters'],
        },
      });
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(new URL(requestUrl(fetchSpy.mock.calls[0]?.[0])).searchParams.get('q')).toBe(query);
    },
  );

  it.each([
    'not json',
    JSON.stringify({ detail: 'PRIVATE_BODY' }),
    JSON.stringify({ detail: [{ msg: 123, input: 'PRIVATE_INPUT' }] }),
  ])('uses a safe generic validation error for malformed 422 %j', async (body) => {
    serve(() => Promise.resolve(new Response(body, { status: 422 })));
    const error = await getOpenLibraryService()
      .searchBooks({ query: 'ab', limit: 1, offset: 0 }, createMockContext())
      .catch((err: unknown) => err);
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'invalid_search_query', status: 422 },
    });
    expect(JSON.stringify(error)).not.toContain('PRIVATE');
    expect(error).not.toHaveProperty('data.body');
    expect(error).not.toHaveProperty('data.responseBody');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('keeps a different validation message without copying arbitrary upstream detail fields', async () => {
    serve(() =>
      Promise.resolve(
        json(
          {
            detail: [
              {
                msg: 'Invalid sort order',
                type: 'value_error',
                input: 'PRIVATE_INPUT',
                extra: 'PRIVATE_BODY',
              },
            ],
          },
          { status: 422 },
        ),
      ),
    );
    const error = await getOpenLibraryService()
      .searchBooks({ query: 'dune', limit: 1, offset: 0 }, createMockContext())
      .catch((err: unknown) => err);
    expect(error).toMatchObject({ data: { validation_messages: ['Invalid sort order'] } });
    expect(JSON.stringify(error)).not.toContain('PRIVATE');
    expect(error).not.toHaveProperty('data.body');
  });

  it('does not classify another endpoint’s 422 as a book search error', async () => {
    serve(() => Promise.resolve(json({ detail: [{ msg: 'Invalid author' }] }, { status: 422 })));
    const error = await getOpenLibraryService()
      .getAuthor('OL1A', createMockContext())
      .catch((err: unknown) => err);
    expect(error).toMatchObject({ data: { status: 422 } });
    expect(error).not.toHaveProperty('data.reason', 'invalid_search_query');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('does not classify another book search status as query validation', async () => {
    serve(() => Promise.resolve(json({ detail: [{ msg: 'Invalid query' }] }, { status: 400 })));
    const error = await getOpenLibraryService()
      .searchBooks({ query: 'dune', limit: 1, offset: 0 }, createMockContext())
      .catch((err: unknown) => err);
    expect(error).toMatchObject({ data: { status: 400 } });
    expect(error).not.toHaveProperty('data.reason', 'invalid_search_query');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});

function haproxy(status: number): Response {
  return new Response(HAPROXY_503_PAGE, {
    status,
    statusText: 'Service Unavailable',
    headers: { 'content-type': 'text/html' },
  });
}

/** Fake-clock milliseconds between two recorded requests. */
function gapBetweenRequests(first: number, second: number): number {
  return (requestTimes[second] ?? Number.NaN) - (requestTimes[first] ?? Number.NaN);
}

function requestsTo(fragment: string): number {
  return fetchSpy.mock.calls.filter(([input]) => requestUrl(input).includes(fragment)).length;
}

/**
 * Starts `run` on the fake clock and reports how it settled and at what
 * fake-clock time, without letting a rejection go unhandled while the clock is
 * being advanced.
 */
function track<T>(run: () => Promise<T>) {
  const startedAt = Date.now();
  const state: { settled: boolean; value?: T; error?: unknown; elapsedMs?: number } = {
    settled: false,
  };
  const done = run().then(
    (value) => {
      Object.assign(state, { settled: true, value, elapsedMs: Date.now() - startedAt });
    },
    (error: unknown) => {
      Object.assign(state, { settled: true, error, elapsedMs: Date.now() - startedAt });
    },
  );
  return { state, done };
}

beforeEach(() => {
  initOpenLibraryService();
  requestTimes = [];
  fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unmocked fetch'));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('OpenLibraryService — fetch policy constants', () => {
  it('pins the per-class attempt timeouts and the ladder deadline', () => {
    expect(ATTEMPT_TIMEOUT_MS.record).toBe(10_000);
    expect(ATTEMPT_TIMEOUT_MS.search).toBe(30_000);
    expect(ATTEMPT_TIMEOUT_MS.fulltext).toBe(45_000);
    expect(RETRY_DEADLINE_MS).toBe(50_000);
  });
});

describe('OpenLibraryService — per-class timeouts and the retry deadline', () => {
  it('waits out a full-text answer slower than the old 15 s ceiling in one request', async () => {
    vi.useFakeTimers();
    serve((_url, init) => answerAfter(28_000, init, () => json({ hits: { total: 0, hits: [] } })));

    const call = track(() =>
      getOpenLibraryService().searchInside('"the spice must flow"', 10, 0, createMockContext()),
    );
    await vi.advanceTimersByTimeAsync(28_000);
    await call.done;

    expect(call.state.error).toBeUndefined();
    expect(call.state.value).toEqual({ total: 0, offset: 0, matches: [], hitCount: 0 });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('gives a full-text search one 45 s attempt and never re-issues it on timeout', async () => {
    vi.useFakeTimers();
    serve((_url, init) => hang(init));

    const call = track(() => getOpenLibraryService().searchInside('x', 10, 0, createMockContext()));
    await vi.advanceTimersByTimeAsync(44_999);
    expect(call.state.settled).toBe(false);
    await vi.advanceTimersByTimeAsync(RETRY_DEADLINE_MS);
    await call.done;

    expect(call.state.error).toBeInstanceOf(McpError);
    expect(call.state.error).toMatchObject({ code: JsonRpcErrorCode.Timeout });
    expect(call.state.elapsedMs).toBe(45_000);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('bounds a hung Solr search by the 50 s deadline: a 30 s attempt, then what is left', async () => {
    vi.useFakeTimers();
    serve((_url, init) => hang(init));

    const call = track(() =>
      getOpenLibraryService().searchBooks(
        { query: 'dune', limit: 10, offset: 0 },
        createMockContext(),
      ),
    );
    await vi.advanceTimersByTimeAsync(RETRY_DEADLINE_MS + 10_000);
    await call.done;

    expect(call.state.error).toMatchObject({
      code: JsonRpcErrorCode.Timeout,
      data: { reason: 'retry_deadline_exceeded', deadlineMs: RETRY_DEADLINE_MS },
    });
    expect(call.state.elapsedMs).toBe(RETRY_DEADLINE_MS);
    // The first attempt got the full 30 s search timeout; the retry began after
    // the backoff, inside the same budget.
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(gapBetweenRequests(0, 1)).toBeGreaterThanOrEqual(ATTEMPT_TIMEOUT_MS.search);
  });

  it('retries a timed-out record lookup at 10 s per attempt and still ends inside the deadline', async () => {
    vi.useFakeTimers();
    serve((_url, init) => hang(init));

    const call = track(() => getOpenLibraryService().getWork('OL45804W', createMockContext()));
    await vi.advanceTimersByTimeAsync(ATTEMPT_TIMEOUT_MS.record - 1);
    // The first attempt is still waiting one millisecond before its timeout.
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(RETRY_DEADLINE_MS);
    await call.done;

    expect(call.state.error).toMatchObject({ code: JsonRpcErrorCode.Timeout });
    // Four 10 s attempts plus ~7 s of backoff (±25% jitter) fit under 50 s.
    expect(fetchSpy).toHaveBeenCalledTimes(4);
    expect(call.state.elapsedMs).toBeLessThanOrEqual(RETRY_DEADLINE_MS);
    expect(gapBetweenRequests(0, 1)).toBeGreaterThanOrEqual(ATTEMPT_TIMEOUT_MS.record + 750);
  });

  it('keeps a caller cancellation a cancellation rather than relabelling it a deadline expiry', async () => {
    vi.useFakeTimers();
    serve((_url, init) => hang(init));
    const controller = new AbortController();

    const call = track(() =>
      getOpenLibraryService().getWork('OL45804W', createMockContext({ signal: controller.signal })),
    );
    await vi.advanceTimersByTimeAsync(2_000);
    controller.abort();
    await vi.advanceTimersByTimeAsync(0);
    await call.done;

    expect(call.state.error).toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});

describe('OpenLibraryService — which failures end a ladder early', () => {
  it.each([
    [502, JsonRpcErrorCode.ServiceUnavailable],
    [503, JsonRpcErrorCode.ServiceUnavailable],
    [504, JsonRpcErrorCode.Timeout],
  ])('ends the ladder on HTTP %i after one request, keeping its code', async (status, code) => {
    serve(() => Promise.resolve(haproxy(status)));

    const error = await getOpenLibraryService()
      .searchBooks({ query: 'dune', limit: 10, offset: 0 }, createMockContext())
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(McpError);
    expect(error).toMatchObject({ code, data: { status } });
    // Still retryable from the caller's side — the in-loop retry is what stops.
    expect((error as McpError).data?.retryable).not.toBe(false);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('classifies a 2xx HTML page as ServiceUnavailable and does not retry it', async () => {
    serve(() =>
      Promise.resolve(
        new Response('<!DOCTYPE html><html><body>Down for maintenance</body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        }),
      ),
    );

    const error = await getOpenLibraryService()
      .getSubject('fantasy', 12, 0, createMockContext())
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(McpError);
    expect(error).toMatchObject({ code: JsonRpcErrorCode.ServiceUnavailable });
    expect((error as McpError).data?.retryable).not.toBe(false);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('classifies a 2xx body that is not JSON as ServiceUnavailable, retried within the deadline', async () => {
    vi.useFakeTimers();
    serve(() => Promise.resolve(new Response('Internal Server Error', { status: 200 })));

    const call = track(() =>
      getOpenLibraryService().searchBooks(
        { query: 'dune', limit: 10, offset: 0 },
        createMockContext(),
      ),
    );
    await vi.advanceTimersByTimeAsync(RETRY_DEADLINE_MS);
    await call.done;

    // An upstream fault, never the caller's ValidationError a raw SyntaxError classifies as.
    expect(call.state.error).toBeInstanceOf(McpError);
    expect(call.state.error).toMatchObject({ code: JsonRpcErrorCode.ServiceUnavailable });
    expect(fetchSpy.mock.calls.length).toBeGreaterThan(1);
  });

  it('retries a 429 after the Retry-After the upstream named', async () => {
    vi.useFakeTimers();
    let calls = 0;
    serve(() => {
      calls++;
      return Promise.resolve(
        calls === 1
          ? new Response('', { status: 429, headers: { 'retry-after': '2' } })
          : json({ numFound: 0, start: 0, docs: [] }),
      );
    });

    const call = track(() =>
      getOpenLibraryService().searchBooks(
        { query: 'dune', limit: 10, offset: 0 },
        createMockContext(),
      ),
    );
    await vi.advanceTimersByTimeAsync(2_000);
    await call.done;

    expect(call.state.error).toBeUndefined();
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(gapBetweenRequests(0, 1)).toBe(2_000);
  });

  it('retries a network failure within the deadline', async () => {
    vi.useFakeTimers();
    let calls = 0;
    serve(() => {
      calls++;
      return calls === 1
        ? Promise.reject(new TypeError('fetch failed'))
        : Promise.resolve(json({ numFound: 0, docs: [] }));
    });

    const call = track(() =>
      getOpenLibraryService().searchAuthors('tolkien', 10, 0, createMockContext()),
    );
    await vi.advanceTimersByTimeAsync(2_000);
    await call.done;

    expect(call.state.error).toBeUndefined();
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('still maps a by-ID 404 to null in one request', async () => {
    serve(() => Promise.resolve(new Response('{}', { status: 404, statusText: 'Not Found' })));
    await expect(
      getOpenLibraryService().getAuthor('OL999999999999A', createMockContext()),
    ).resolves.toBeNull();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});

describe('getEditionsByIdentifiers — the bibkeys route', () => {
  const upstreamUnavailableHint = () =>
    openlibraryGetEdition.errors!.find((e) => e.reason === 'upstream_unavailable')?.recovery;

  it.each([
    ['isbn' as const, '9780140328721', 'ISBN:9780140328721'],
    ['oclc' as const, '36863723', 'OCLC:36863723'],
    ['lccn' as const, '00027665', 'LCCN:00027665'],
    ['olid' as const, 'OL7353617M', 'OLID:OL7353617M'],
  ])('resolves %s through /api/books.json in one request', async (idType, identifier, bibkey) => {
    serve(() =>
      Promise.resolve(json({ [bibkey]: { details: { key: '/books/OL1M', title: 'T' } } })),
    );

    const { editions } = await getOpenLibraryService().getEditionsByIdentifiers(
      [identifier],
      idType,
      createMockContext(),
    );

    expect(editions).toHaveLength(1);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const url = new URL(requestUrl(fetchSpy.mock.calls[0]?.[0]));
    expect(url.pathname).toBe('/api/books.json');
    expect(url.searchParams.get('bibkeys')).toBe(bibkey);
    expect(url.searchParams.get('format')).toBe('json');
    expect(url.searchParams.get('jscmd')).toBe('details');
  });

  it.each([
    [404, ''],
    [502, HAPROXY_503_PAGE],
    [503, HAPROXY_503_PAGE],
    [504, HAPROXY_503_PAGE],
  ])(
    'maps HTTP %i to upstream_unavailable after one request, not to a missing edition',
    async (status, body) => {
      serve(() => Promise.resolve(new Response(body, { status })));
      const ctx = createMockContext({ errors: openlibraryGetEdition.errors });

      const error = await getOpenLibraryService()
        .getEditionsByIdentifiers(['9780140328721'], 'isbn', ctx)
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(McpError);
      expect(error).toMatchObject({
        code: JsonRpcErrorCode.ServiceUnavailable,
        data: { reason: 'upstream_unavailable', retryable: true, status },
      });
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    },
  );

  // A 500 is not a gateway saturation signal, so the ladder still retries it;
  // only once the ladder gives up is it classified.
  it('retries a 500 within the deadline, then maps it to upstream_unavailable', async () => {
    vi.useFakeTimers();
    serve(() => Promise.resolve(new Response('Internal Server Error', { status: 500 })));
    const ctx = createMockContext({ errors: openlibraryGetEdition.errors });

    const call = track(() =>
      getOpenLibraryService().getEditionsByIdentifiers(['9780140328721'], 'isbn', ctx),
    );
    await vi.advanceTimersByTimeAsync(RETRY_DEADLINE_MS);
    await call.done;

    expect(call.state.error).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { reason: 'upstream_unavailable', status: 500 },
    });
    expect(fetchSpy).toHaveBeenCalledTimes(4);
  });

  it('classifies a 2xx HTML page from the bibkeys route as upstream_unavailable', async () => {
    serve(() =>
      Promise.resolve(
        new Response('<html><body>maintenance</body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        }),
      ),
    );
    const ctx = createMockContext({ errors: openlibraryGetEdition.errors });

    const error = await getOpenLibraryService()
      .getEditionsByIdentifiers(['9780140328721'], 'isbn', ctx)
      .catch((e: unknown) => e);

    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { reason: 'upstream_unavailable' },
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('classifies a 2xx non-JSON body from the bibkeys route as upstream_unavailable', async () => {
    vi.useFakeTimers();
    serve(() => Promise.resolve(new Response('Internal Server Error', { status: 200 })));
    const ctx = createMockContext({ errors: openlibraryGetEdition.errors });

    const call = track(() =>
      getOpenLibraryService().getEditionsByIdentifiers(['9780140328721'], 'isbn', ctx),
    );
    await vi.advanceTimersByTimeAsync(RETRY_DEADLINE_MS);
    await call.done;

    expect(call.state.error).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      message: "Open Library's edition lookup failed upstream with a body that is not JSON.",
      data: { reason: 'upstream_unavailable' },
    });
  });

  it('keeps a 429 from the bibkeys route RateLimited rather than upstream_unavailable', async () => {
    // A Retry-After past the backoff cap fails fast, so the ladder ends here.
    serve(() =>
      Promise.resolve(new Response('', { status: 429, headers: { 'retry-after': '120' } })),
    );
    const ctx = createMockContext({ errors: openlibraryGetEdition.errors });

    const error = await getOpenLibraryService()
      .getEditionsByIdentifiers(['9780140328721'], 'isbn', ctx)
      .catch((e: unknown) => e);

    expect(error).toMatchObject({ code: JsonRpcErrorCode.RateLimited });
    expect((error as McpError).data?.reason).toBeUndefined();
  });

  it.each([
    ['an HTTP 404', () => new Response('', { status: 404, statusText: 'Not Found' })],
    [
      'a 2xx HTML page',
      () =>
        new Response('<html><body>maintenance</body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        }),
    ],
  ])(
    'puts upstream_unavailable for %s on both client surfaces of openlibrary_get_edition',
    async (_label, response) => {
      serve(() => Promise.resolve(response()));

      const result = await runToolContract(openlibraryGetEdition, {
        identifiers: ['9780140328721'],
        id_type: 'isbn',
      });

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({
        error: {
          code: JsonRpcErrorCode.ServiceUnavailable,
          data: { reason: 'upstream_unavailable', recovery: { hint: upstreamUnavailableHint() } },
        },
      });
      const text = result.content.map((block) => ('text' in block ? block.text : '')).join('\n');
      expect(text).toContain(upstreamUnavailableHint());
      expect(text).toContain('upstream_unavailable');
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    },
  );
});

/**
 * Enrichment fixtures: editions whose authors live only on the parent work, so
 * each costs a work lookup and then one lookup per author credit.
 */
function enrichmentBatch(count: number) {
  const identifiers: string[] = [];
  const bibkeys: Record<string, unknown> = {};
  for (let i = 0; i < count; i++) {
    const editionId = `OL${1000 + i}M`;
    identifiers.push(editionId);
    bibkeys[`OLID:${editionId}`] = {
      details: {
        key: `/books/${editionId}`,
        title: `Title ${i}`,
        works: [{ key: `/works/OL${2000 + i}W` }],
      },
    };
  }
  return { identifiers, bibkeys };
}

/** `/works/OL{n}W.json` → the edition index it belongs to. */
function workIndex(url: string): number | undefined {
  const match = /\/works\/OL(\d+)W\.json/.exec(url);
  return match ? Number(match[1]) - 2000 : undefined;
}

/** The live work record answering a `/works/OL{n}W.json` request, crediting `authorKeys`. */
function workRecord(url: string, authorKeys: string[]): Response {
  return json({
    key: /\/works\/OL\d+W/.exec(url)?.[0],
    type: { key: '/type/work' },
    authors: authorKeys.map((key) => ({ author: { key } })),
  });
}

/** The live author record answering a `/authors/OL{n}A.json` request. */
function authorRecord(url: string, name: string): Response {
  return json({ key: /\/authors\/OL\d+A/.exec(url)?.[0], type: { key: '/type/author' }, name });
}

/**
 * Editions `OL1000M`, `OL1001M`, … listing no authors, the `i`th naming
 * `workKeys[i]` as its parent work — repeat a key to give several editions one work.
 */
function editionsOfWorks(workKeys: string[]) {
  const identifiers: string[] = [];
  const bibkeys: Record<string, unknown> = {};
  workKeys.forEach((workKey, i) => {
    const editionId = `OL${1000 + i}M`;
    identifiers.push(editionId);
    bibkeys[`OLID:${editionId}`] = {
      details: { key: `/books/${editionId}`, title: `Title ${i}`, works: [{ key: workKey }] },
    };
  });
  return { identifiers, bibkeys };
}

/** Counts, from now on, the batch's lookup-failure warnings logged through `ctx`. */
function watchFailureWarnings(ctx: ReturnType<typeof createMockContext>): () => number {
  const warning = vi.spyOn(ctx.log, 'warning');
  return () =>
    warning.mock.calls.filter(([msg]) => msg.startsWith('Edition author lookup failed')).length;
}

/** Holds a stub's answer for `ms` of fake-clock time, so lookups answer in a set order. */
function pauseMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Settles `call` with the fake clock run to completion, so no ordering waits on real time. */
async function onFakeClock<T>(call: Promise<T>): Promise<T> {
  const outcome = call.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  await vi.runAllTimersAsync();
  const settled = await outcome;
  if (!settled.ok) throw settled.error;
  return settled.value;
}

describe('get_edition author enrichment — degrade and skip', () => {
  it('degrades only the edition whose work lookup failed and keeps the batch', async () => {
    const { identifiers, bibkeys } = enrichmentBatch(2);
    serve((url) => {
      if (url.includes('/api/books')) return Promise.resolve(json(bibkeys));
      const index = workIndex(url);
      if (index === 0) return Promise.resolve(haproxy(503));
      if (index === 1) return Promise.resolve(workRecord(url, ['/authors/OL9A']));
      if (url.includes('/authors/OL9A.json')) return Promise.resolve(authorRecord(url, 'Nine'));
      return Promise.reject(new Error(`unrouted ${url}`));
    });

    // Edition 1's lookups race edition 0's failure, so only edition 0's outcome
    // is asserted here; the skip itself is pinned by the next test.
    const { editions, unresolved, authorGaps } =
      await getOpenLibraryService().getEditionsByIdentifiers(
        identifiers,
        'olid',
        createMockContext(),
      );

    expect(unresolved).toEqual([]);
    expect(editions.map((e) => e.edition_id)).toEqual(identifiers);
    expect(editions[0]?.authors).toEqual([]);
    expect(authorGaps.failed).toEqual(['OL1000M']);
    // One 503 ends that ladder — no in-loop retry.
    expect(requestsTo('/works/OL2000W.json')).toBe(1);
  });

  it('skips every lookup not yet started after the first failure', async () => {
    const count = EDITION_ENRICHMENT_CONCURRENCY + 2;
    const { identifiers, bibkeys } = enrichmentBatch(count);
    serve(async (url) => {
      if (url.includes('/api/books')) return json(bibkeys);
      const index = workIndex(url);
      if (index === 0) return haproxy(503);
      if (index !== undefined) {
        // The other in-flight work lookups answer after the failure has landed.
        await new Promise((resolve) => setTimeout(resolve, 20));
        return workRecord(url, [`/authors/OL${5000 + index}A`]);
      }
      throw new Error(`unrouted ${url}`);
    });

    const { editions, authorGaps } = await getOpenLibraryService().getEditionsByIdentifiers(
      identifiers,
      'olid',
      createMockContext(),
    );

    // One bibkeys request plus the work lookups the gate had already admitted.
    expect(requestsTo('/api/books')).toBe(1);
    expect(requestsTo('/works/')).toBe(EDITION_ENRICHMENT_CONCURRENCY);
    // No author lookup was started after the failure.
    expect(requestsTo('/authors/')).toBe(0);

    expect(authorGaps.failed).toEqual(['OL1000M']);
    expect(authorGaps.skipped).toEqual(identifiers.slice(1));
    // Work lookups that finished keep the credit, named by its ID; the two that
    // never started have no credit at all.
    for (let i = 1; i < EDITION_ENRICHMENT_CONCURRENCY; i++) {
      expect(editions[i]?.authors).toEqual([
        { name: `OL${5000 + i}A`, author_id: `OL${5000 + i}A`, source: 'work' },
      ]);
    }
    expect(editions[count - 1]?.authors).toEqual([]);
  });

  it('treats a failed author lookup — the second hop — as the batch failure too', async () => {
    const { identifiers, bibkeys } = enrichmentBatch(3);
    serve(async (url) => {
      if (url.includes('/api/books')) return json(bibkeys);
      const index = workIndex(url);
      if (index !== undefined) {
        // Edition 0's work answers first; the others wait until its author failed.
        if (index > 0) await new Promise((resolve) => setTimeout(resolve, 20));
        return workRecord(url, [`/authors/OL${5000 + index}A`]);
      }
      if (url.includes('/authors/OL5000A.json')) return haproxy(503);
      throw new Error(`unrouted ${url}`);
    });

    const { editions, authorGaps } = await getOpenLibraryService().getEditionsByIdentifiers(
      identifiers,
      'olid',
      createMockContext(),
    );

    expect(requestsTo('/authors/')).toBe(1);
    expect(authorGaps.failed).toEqual(['OL1000M']);
    expect(authorGaps.skipped).toEqual(['OL1001M', 'OL1002M']);
    expect(editions[0]?.authors).toEqual([
      { name: 'OL5000A', author_id: 'OL5000A', source: 'work' },
    ]);
  });

  it('reports no gaps and issues every lookup when enrichment succeeds', async () => {
    const { identifiers, bibkeys } = enrichmentBatch(3);
    serve(async (url) => {
      if (url.includes('/api/books')) return json(bibkeys);
      const index = workIndex(url);
      if (index !== undefined) {
        return workRecord(url, [`/authors/OL${5000 + index}A`]);
      }
      const author = /\/authors\/(OL\d+A)\.json/.exec(url)?.[1];
      if (author) return authorRecord(url, `Name ${author}`);
      throw new Error(`unrouted ${url}`);
    });

    const { editions, authorGaps } = await getOpenLibraryService().getEditionsByIdentifiers(
      identifiers,
      'olid',
      createMockContext(),
    );

    expect(authorGaps).toEqual({ failed: [], skipped: [] });
    expect(editions.map((e) => e.authors[0]?.name)).toEqual([
      'Name OL5000A',
      'Name OL5001A',
      'Name OL5002A',
    ]);
    expect(requestsTo('/works/')).toBe(3);
    expect(requestsTo('/authors/')).toBe(3);
  });

  it('does not count an author the upstream 404s as a failure', async () => {
    const { identifiers, bibkeys } = enrichmentBatch(2);
    serve(async (url) => {
      if (url.includes('/api/books')) return json(bibkeys);
      const index = workIndex(url);
      if (index !== undefined) {
        return workRecord(url, [`/authors/OL${5000 + index}A`]);
      }
      if (url.includes('/authors/OL5000A.json')) return new Response('{}', { status: 404 });
      if (url.includes('/authors/OL5001A.json')) return authorRecord(url, 'Found');
      throw new Error(`unrouted ${url}`);
    });

    const { editions, authorGaps } = await getOpenLibraryService().getEditionsByIdentifiers(
      identifiers,
      'olid',
      createMockContext(),
    );

    expect(authorGaps).toEqual({ failed: [], skipped: [] });
    expect(editions[0]?.authors[0]?.name).toBe('OL5000A');
    expect(editions[1]?.authors[0]?.name).toBe('Found');
  });

  it('rejects with the cancellation when the caller aborts mid-enrichment, never a degraded success', async () => {
    const { identifiers, bibkeys } = enrichmentBatch(2);
    const controller = new AbortController();
    serve((url, init) => {
      if (url.includes('/api/books')) return Promise.resolve(json(bibkeys));
      if (workIndex(url) !== undefined) {
        return Promise.resolve(workRecord(url, ['/authors/OL9A']));
      }
      // The author lookup is in flight when the caller goes away.
      queueMicrotask(() => controller.abort());
      return hang(init);
    });

    const error = await getOpenLibraryService()
      .getEditionsByIdentifiers(
        identifiers,
        'olid',
        createMockContext({ signal: controller.signal }),
      )
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(McpError);
    expect(error).toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
  });

  it('rejects with the cancellation when the caller aborts during a work lookup', async () => {
    const { identifiers, bibkeys } = enrichmentBatch(1);
    const controller = new AbortController();
    serve((url, init) => {
      if (url.includes('/api/books')) return Promise.resolve(json(bibkeys));
      queueMicrotask(() => controller.abort());
      return hang(init);
    });

    const error = await getOpenLibraryService()
      .getEditionsByIdentifiers(
        identifiers,
        'olid',
        createMockContext({ signal: controller.signal }),
      )
      .catch((e: unknown) => e);

    expect(error).toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
  });

  it('finishes the whole batch inside one deadline when the bibkeys request was slow', async () => {
    vi.useFakeTimers();
    const { identifiers, bibkeys } = enrichmentBatch(1);
    let bibkeyCalls = 0;
    serve((url, init) => {
      if (url.includes('/api/books')) {
        bibkeyCalls++;
        // Three timed-out attempts, then an answer: ~37 s of the budget spent.
        return bibkeyCalls < 4 ? hang(init) : Promise.resolve(json(bibkeys));
      }
      return hang(init);
    });

    const call = track(() =>
      getOpenLibraryService().getEditionsByIdentifiers(identifiers, 'olid', createMockContext()),
    );
    await vi.advanceTimersByTimeAsync(2 * RETRY_DEADLINE_MS);
    await call.done;

    expect(call.state.error).toBeUndefined();
    const result = call.state.value as Awaited<
      ReturnType<ReturnType<typeof getOpenLibraryService>['getEditionsByIdentifiers']>
    >;
    expect(result.editions[0]?.authors).toEqual([]);
    expect(result.authorGaps.failed).toEqual(['OL1000M']);
    // The work lookup got only what was left of the call's budget.
    expect(call.state.elapsedMs).toBeLessThanOrEqual(RETRY_DEADLINE_MS);
  });

  it('discloses a degraded batch in the enrichment notice on both client surfaces', async () => {
    const { identifiers, bibkeys } = enrichmentBatch(1);
    serve((url) => Promise.resolve(url.includes('/api/books') ? json(bibkeys) : haproxy(503)));

    const result = await runToolContract(openlibraryGetEdition, {
      identifiers,
      id_type: 'olid',
    });

    expect(result.isError).toBeFalsy();
    const structured = result.structuredContent as { notice?: string; editions: unknown[] };
    expect(structured.editions).toHaveLength(1);
    expect(structured.notice).toContain('OL1000M');
    const text = result.content.map((block) => ('text' in block ? block.text : '')).join('\n');
    expect(text).toContain(structured.notice);
  });

  it('carries no notice when every author lookup succeeded', async () => {
    const { identifiers, bibkeys } = enrichmentBatch(1);
    serve((url) => {
      if (url.includes('/api/books')) return Promise.resolve(json(bibkeys));
      if (url.includes('/works/')) return Promise.resolve(workRecord(url, []));
      return Promise.reject(new Error(`unrouted ${url}`));
    });

    const result = await runToolContract(openlibraryGetEdition, {
      identifiers,
      id_type: 'olid',
    });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).not.toHaveProperty('notice');
  });

  describe('one lookup per distinct work and author in a batch', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    it('looks up a work four editions share, and the author it credits, once each', async () => {
      const { identifiers, bibkeys } = editionsOfWorks(Array(4).fill('/works/OL45804W'));
      serve(async (url) => {
        if (url.includes('/api/books')) return json(bibkeys);
        if (url.includes('/works/OL45804W.json')) {
          // Answered late, so every edition asks for the work before any answer exists.
          await pauseMs(20);
          return workRecord(url, ['/authors/OL34184A']);
        }
        if (url.includes('/authors/OL34184A.json')) return authorRecord(url, 'Roald Dahl');
        throw new Error(`unrouted ${url}`);
      });

      const { editions, unresolved, authorGaps } = await onFakeClock(
        getOpenLibraryService().getEditionsByIdentifiers(identifiers, 'olid', createMockContext()),
      );

      expect(requestsTo('/api/books')).toBe(1);
      expect(requestsTo('/works/')).toBe(1);
      expect(requestsTo('/authors/')).toBe(1);
      expect(fetchSpy).toHaveBeenCalledTimes(3);
      expect(unresolved).toEqual([]);
      expect(authorGaps).toEqual({ failed: [], skipped: [] });
      expect(editions.map((e) => e.edition_id)).toEqual(identifiers);
      for (const edition of editions) {
        expect(edition.authors).toEqual([
          { name: 'Roald Dahl', author_id: 'OL34184A', source: 'work' },
        ]);
      }
    });

    it('keys a lookup by the normalized OLID, so spellings of one work or author share it', async () => {
      const { identifiers, bibkeys } = editionsOfWorks([
        '/works/OL2000W',
        '/works/ol2000w',
        '/works/OL2001W',
      ]);
      serve(async (url) => {
        if (url.includes('/api/books')) return json(bibkeys);
        // Both works credit one author, the second spelling its key in lower case.
        if (url.includes('/works/OL2000W.json')) return workRecord(url, ['/authors/OL9A']);
        if (url.includes('/works/OL2001W.json')) return workRecord(url, ['/authors/ol9a']);
        if (url.includes('/authors/OL9A.json')) return authorRecord(url, 'Nine');
        throw new Error(`unrouted ${url}`);
      });

      const { editions, authorGaps } = await getOpenLibraryService().getEditionsByIdentifiers(
        identifiers,
        'olid',
        createMockContext(),
      );

      expect(requestsTo('/works/OL2000W.json')).toBe(1);
      expect(requestsTo('/works/OL2001W.json')).toBe(1);
      expect(requestsTo('/authors/')).toBe(1);
      expect(authorGaps).toEqual({ failed: [], skipped: [] });
      for (const edition of editions) {
        expect(edition.authors).toEqual([{ name: 'Nine', author_id: 'OL9A', source: 'work' }]);
      }
    });

    it('shares a merged work and a merged author across the whole redirect chain', async () => {
      const { identifiers, bibkeys } = editionsOfWorks(Array(3).fill('/works/OL2714496W'));
      serve(async (url) => {
        if (url.includes('/api/books')) return json(bibkeys);
        if (url.includes('/works/OL2714496W.json')) {
          await pauseMs(20);
          return json({
            key: '/works/OL2714496W',
            type: { key: '/type/redirect' },
            location: '/works/OL2714491W',
          });
        }
        if (url.includes('/works/OL2714491W.json')) {
          return workRecord(url, ['/authors/OL2162284A', '/authors/OL2162284A']);
        }
        if (url.includes('/authors/OL2162284A.json')) {
          await pauseMs(20);
          return json({
            key: '/authors/OL2162284A',
            type: { key: '/type/redirect' },
            location: '/authors/OL19981A',
          });
        }
        if (url.includes('/authors/OL19981A.json')) return authorRecord(url, 'Stephen King');
        throw new Error(`unrouted ${url}`);
      });

      const { editions, authorGaps } = await onFakeClock(
        getOpenLibraryService().getEditionsByIdentifiers(identifiers, 'olid', createMockContext()),
      );

      // bibkeys, work stub, canonical work, author stub, canonical author.
      expect(fetchSpy).toHaveBeenCalledTimes(5);
      expect(authorGaps).toEqual({ failed: [], skipped: [] });
      // A work crediting the author twice keeps both credits.
      for (const edition of editions) {
        expect(edition.authors).toEqual([
          { name: 'Stephen King', author_id: 'OL19981A', source: 'work' },
          { name: 'Stephen King', author_id: 'OL19981A', source: 'work' },
        ]);
      }
    });

    it('counts and logs a failed shared work lookup once, degrades every edition of that work, and skips lookups not yet started', async () => {
      const sharing = 3;
      const others = EDITION_ENRICHMENT_CONCURRENCY + 1;
      const { identifiers, bibkeys } = editionsOfWorks([
        ...Array(sharing).fill('/works/OL1W'),
        ...Array.from({ length: others }, (_, i) => `/works/OL${2000 + i}W`),
      ]);
      serve(async (url) => {
        if (url.includes('/api/books')) return json(bibkeys);
        if (url.includes('/works/OL1W.json')) return haproxy(503);
        const index = workIndex(url);
        if (index !== undefined) {
          // The other admitted work lookups answer after the failure has landed.
          await pauseMs(20);
          return workRecord(url, [`/authors/OL${5000 + index}A`]);
        }
        throw new Error(`unrouted ${url}`);
      });
      const ctx = createMockContext();
      const failureWarnings = watchFailureWarnings(ctx);

      const { editions, authorGaps } = await onFakeClock(
        getOpenLibraryService().getEditionsByIdentifiers(identifiers, 'olid', ctx),
      );

      // The shared lookup took one gate slot, so the gate admitted every other slot's work.
      expect(requestsTo('/works/OL1W.json')).toBe(1);
      expect(requestsTo('/works/')).toBe(EDITION_ENRICHMENT_CONCURRENCY);
      expect(requestsTo('/authors/')).toBe(0);
      expect(failureWarnings()).toBe(1);
      expect(authorGaps.failed).toEqual(identifiers.slice(0, sharing));
      expect(authorGaps.skipped).toEqual(identifiers.slice(sharing));
      for (const edition of editions.slice(0, sharing)) expect(edition.authors).toEqual([]);
      // The admitted works keep their credits, named by ID; the two queued behind them have none.
      for (let i = 0; i < EDITION_ENRICHMENT_CONCURRENCY - 1; i++) {
        expect(editions[sharing + i]?.authors).toEqual([
          { name: `OL${5000 + i}A`, author_id: `OL${5000 + i}A`, source: 'work' },
        ]);
      }
      expect(editions.at(-1)?.authors).toEqual([]);
    });

    it('degrades every edition crediting a failed shared author, each keeping its own credits', async () => {
      const { identifiers, bibkeys } = editionsOfWorks(['/works/OL2000W', '/works/OL2001W']);
      serve(async (url) => {
        if (url.includes('/api/books')) return json(bibkeys);
        if (url.includes('/works/OL2000W.json')) return workRecord(url, ['/authors/OL9A']);
        if (url.includes('/works/OL2001W.json')) {
          return workRecord(url, ['/authors/OL8A', '/authors/OL9A']);
        }
        if (url.includes('/authors/OL8A.json')) return authorRecord(url, 'Eight');
        if (url.includes('/authors/OL9A.json')) {
          // Fails only once both works have asked for it.
          await pauseMs(20);
          return haproxy(503);
        }
        throw new Error(`unrouted ${url}`);
      });
      const ctx = createMockContext();
      const failureWarnings = watchFailureWarnings(ctx);

      const { editions, authorGaps } = await onFakeClock(
        getOpenLibraryService().getEditionsByIdentifiers(identifiers, 'olid', ctx),
      );

      expect(requestsTo('/authors/OL9A.json')).toBe(1);
      expect(failureWarnings()).toBe(1);
      expect(authorGaps).toEqual({ failed: identifiers, skipped: [] });
      expect(editions[0]?.authors).toEqual([{ name: 'OL9A', author_id: 'OL9A', source: 'work' }]);
      expect(editions[1]?.authors).toEqual([
        { name: 'Eight', author_id: 'OL8A', source: 'work' },
        { name: 'OL9A', author_id: 'OL9A', source: 'work' },
      ]);
    });

    it('lists every edition of a work whose shared lookup was skipped', async () => {
      const ahead = EDITION_ENRICHMENT_CONCURRENCY;
      const { identifiers, bibkeys } = editionsOfWorks([
        ...Array.from({ length: ahead }, (_, i) => `/works/OL${2000 + i}W`),
        ...Array(3).fill('/works/OL1W'),
      ]);
      serve(async (url) => {
        if (url.includes('/api/books')) return json(bibkeys);
        if (url.includes('/works/OL2000W.json')) return haproxy(503);
        if (workIndex(url) !== undefined) {
          await pauseMs(20);
          return workRecord(url, []);
        }
        throw new Error(`unrouted ${url}`);
      });

      const { editions, authorGaps } = await onFakeClock(
        getOpenLibraryService().getEditionsByIdentifiers(identifiers, 'olid', createMockContext()),
      );

      expect(requestsTo('/works/OL1W.json')).toBe(0);
      expect(authorGaps.failed).toEqual([identifiers[0]]);
      expect(authorGaps.skipped).toEqual(identifiers.slice(ahead));
      for (const edition of editions.slice(ahead)) expect(edition.authors).toEqual([]);
    });

    it('rejects with the cancellation when the caller aborts during a shared work lookup', async () => {
      const { identifiers, bibkeys } = editionsOfWorks(Array(3).fill('/works/OL2000W'));
      const controller = new AbortController();
      serve((url, init) => {
        if (url.includes('/api/books')) return Promise.resolve(json(bibkeys));
        queueMicrotask(() => controller.abort());
        return hang(init);
      });

      const error = await getOpenLibraryService()
        .getEditionsByIdentifiers(
          identifiers,
          'olid',
          createMockContext({ signal: controller.signal }),
        )
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(McpError);
      expect(error).toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
      expect(requestsTo('/works/')).toBe(1);
    });

    it('rejects with the cancellation when the caller aborts during a shared author lookup', async () => {
      const { identifiers, bibkeys } = editionsOfWorks(['/works/OL2000W', '/works/OL2001W']);
      const controller = new AbortController();
      serve(async (url, init) => {
        if (url.includes('/api/books')) return json(bibkeys);
        if (workIndex(url) !== undefined) return workRecord(url, ['/authors/OL9A']);
        // The author both works credit is in flight when the caller goes away.
        setTimeout(() => controller.abort(), 20);
        return hang(init);
      });

      const error = await onFakeClock(
        getOpenLibraryService().getEditionsByIdentifiers(
          identifiers,
          'olid',
          createMockContext({ signal: controller.signal }),
        ),
      ).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(McpError);
      expect(error).toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
      expect(requestsTo('/authors/')).toBe(1);
    });

    // The batch share ends with its call: a failed lookup is sent again by the next call, and
    // the success that follows is then served by the response cache, never by the share.
    it('shares no lookup across calls: a failure is fetched again, its success then cached', async () => {
      const { identifiers, bibkeys } = editionsOfWorks(Array(2).fill('/works/OL2000W'));
      let workRequests = 0;
      serve(async (url) => {
        if (url.includes('/api/books')) return json(bibkeys);
        if (url.includes('/works/OL2000W.json')) {
          return ++workRequests === 1 ? haproxy(503) : workRecord(url, ['/authors/OL9A']);
        }
        if (url.includes('/authors/OL9A.json')) return authorRecord(url, 'Nine');
        throw new Error(`unrouted ${url}`);
      });
      const service = getOpenLibraryService();

      const failed = await service.getEditionsByIdentifiers(
        identifiers,
        'olid',
        createMockContext(),
      );
      expect(requestsTo('/works/')).toBe(1);
      expect(failed.authorGaps.failed).toEqual(identifiers);

      for (const _call of [1, 2]) {
        const { editions, authorGaps } = await service.getEditionsByIdentifiers(
          identifiers,
          'olid',
          createMockContext(),
        );
        expect(requestsTo('/works/')).toBe(2);
        expect(requestsTo('/authors/')).toBe(1);
        expect(authorGaps).toEqual({ failed: [], skipped: [] });
        for (const edition of editions) {
          expect(edition.authors).toEqual([{ name: 'Nine', author_id: 'OL9A', source: 'work' }]);
        }
      }
    });
  });
});

/**
 * A merged work costs one request per redirect hop. Each hop's ladder draws on
 * what is left of one call-level deadline, so a slow chain still ends inside
 * {@link RETRY_DEADLINE_MS} rather than granting every hop a fresh budget.
 */
describe('merged work resolution — one deadline per call', () => {
  /** Stubs `OL100W` → … → `OL104W`, each answered after 9 s; `OL104W` never answers. */
  function slowChain(url: string, init: FetchArgs[1]): Promise<Response> {
    const match = /\/works\/OL(\d+)W(\/editions)?\.json/.exec(url);
    const n = match ? Number(match[1]) : Number.NaN;
    if (match?.[2]) {
      return answerAfter(9_000, init, () => new Response('{}', { status: 404 }));
    }
    if (n >= 100 && n < 104) {
      return answerAfter(9_000, init, () =>
        json({
          key: `/works/OL${n}W`,
          type: { key: '/type/redirect' },
          location: `/works/OL${n + 1}W`,
        }),
      );
    }
    return hang(init);
  }

  it.each<[string, () => Promise<unknown>]>([
    ['getWork', () => getOpenLibraryService().getWork('OL100W', createMockContext())],
    [
      'getEditions',
      () => getOpenLibraryService().getEditions('OL100W', 10, 0, createMockContext()),
    ],
  ])('%s ends a slow chain inside one deadline, not one per hop', async (_label, run) => {
    vi.useFakeTimers();
    serve(slowChain);

    const call = track(run);
    await vi.advanceTimersByTimeAsync(3 * RETRY_DEADLINE_MS);
    await call.done;

    expect(call.state.error).toMatchObject({ code: JsonRpcErrorCode.Timeout });
    // A fresh ladder per hop would run the hung hop for a full 50 s after the
    // chain had already spent ~40 s getting there.
    expect(call.state.elapsedMs).toBeLessThanOrEqual(RETRY_DEADLINE_MS);
    expect(requestsTo('/works/OL103W.json')).toBe(1);
    expect(requestsTo('/works/OL104W.json')).toBeGreaterThanOrEqual(1);
  });
});

/**
 * The author twin of the merged-work case: `getAuthorWorks` chains the direct
 * works page, the redirect hops, and the canonical works page, and `getAuthor`
 * (and the author resource through it) chains the hops — each call under one
 * deadline started at entry.
 */
describe('merged author resolution — one deadline per call', () => {
  /** Stubs `OL100A` → … → `OL104A`, each answered after 9 s; `OL104A` never answers. */
  function slowAuthorChain(url: string, init: FetchArgs[1]): Promise<Response> {
    const match = /\/authors\/OL(\d+)A(\/works)?\.json/.exec(url);
    const n = match ? Number(match[1]) : Number.NaN;
    if (match?.[2]) {
      return answerAfter(9_000, init, () => new Response('{}', { status: 404 }));
    }
    if (n >= 100 && n < 104) {
      return answerAfter(9_000, init, () =>
        json({
          key: `/authors/OL${n}A`,
          type: { key: '/type/redirect' },
          location: `/authors/OL${n + 1}A`,
        }),
      );
    }
    return hang(init);
  }

  it.each<[string, () => Promise<unknown>]>([
    ['getAuthor', () => getOpenLibraryService().getAuthor('OL100A', createMockContext())],
    [
      'getAuthorWorks',
      () => getOpenLibraryService().getAuthorWorks('OL100A', 10, 0, createMockContext()),
    ],
    [
      'the author resource',
      () =>
        Promise.resolve(
          openlibraryAuthorResource.handler(
            openlibraryAuthorResource.params!.parse({ author_id: 'OL100A' }),
            createMockContext({
              uri: new URL('openlibrary://authors/OL100A'),
              errors: openlibraryAuthorResource.errors,
            }),
          ),
        ),
    ],
  ])('%s ends a slow chain inside one deadline, not one per hop', async (_label, run) => {
    vi.useFakeTimers();
    serve(slowAuthorChain);

    const call = track(run);
    await vi.advanceTimersByTimeAsync(3 * RETRY_DEADLINE_MS);
    await call.done;

    expect(call.state.error).toMatchObject({ code: JsonRpcErrorCode.Timeout });
    // A fresh ladder per hop would run the hung hop for a full 50 s after the
    // chain had already spent 36–45 s getting there.
    expect(call.state.elapsedMs).toBeLessThanOrEqual(RETRY_DEADLINE_MS);
    expect(requestsTo('/authors/OL103A.json')).toBe(1);
    expect(requestsTo('/authors/OL104A.json')).toBeGreaterThanOrEqual(1);
  });

  // The canonical works page is the third leg of the same call and draws on
  // what the first two left.
  it('getAuthorWorks bounds a hung canonical works page by the call deadline', async () => {
    vi.useFakeTimers();
    serve((url, init) => {
      if (url.includes('/authors/OL100A/works.json')) {
        return answerAfter(9_000, init, () => new Response('{}', { status: 404 }));
      }
      if (url.includes('/authors/OL100A.json')) {
        return answerAfter(9_000, init, () =>
          json({
            key: '/authors/OL100A',
            type: { key: '/type/redirect' },
            location: '/authors/OL101A',
          }),
        );
      }
      if (url.includes('/authors/OL101A.json')) {
        return answerAfter(9_000, init, () =>
          json({ key: '/authors/OL101A', type: { key: '/type/author' }, name: 'Canonical' }),
        );
      }
      return hang(init);
    });

    const call = track(() =>
      getOpenLibraryService().getAuthorWorks('OL100A', 10, 0, createMockContext()),
    );
    await vi.advanceTimersByTimeAsync(3 * RETRY_DEADLINE_MS);
    await call.done;

    expect(call.state.error).toMatchObject({ code: JsonRpcErrorCode.Timeout });
    expect(call.state.elapsedMs).toBeLessThanOrEqual(RETRY_DEADLINE_MS);
    expect(requestsTo('/authors/OL101A/works.json')).toBeGreaterThanOrEqual(1);
  });
});

/**
 * The body is read as bytes and decoded as UTF-8, exactly as `Response.text()`
 * decodes it: a leading byte-order mark is dropped and a character split across
 * stream chunks is reassembled.
 */
describe('response body decoding', () => {
  const title = 'Kopfschmerz — 頭痛 — Ünïcödé 📚';
  const bytes = new TextEncoder().encode(
    JSON.stringify({ key: '/works/OL1W', type: { key: '/type/work' }, title }),
  );

  it.each<[string, () => Response]>([
    ['one chunk', () => new Response(bytes)],
    ['a leading byte-order mark', () => new Response(new Uint8Array([0xef, 0xbb, 0xbf, ...bytes]))],
    [
      'a multibyte character split across chunks',
      () => {
        const split = bytes.indexOf(0xe9) + 1; // inside the 3-byte encoding of 頭
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(bytes.slice(0, split));
              controller.enqueue(bytes.slice(split));
              controller.close();
            },
          }),
        );
      },
    ],
  ])('decodes %s as UTF-8', async (_label, response) => {
    serve(() => Promise.resolve(response()));
    const work = await getOpenLibraryService().getWork('OL1W', createMockContext());
    expect(work?.title).toBe(title);
  });
});

/**
 * A request that would start after the call's budget is spent is never sent:
 * the call ends with the same deadline outcome a ladder running out produces.
 * The clock jump stands in for an earlier leg of the call using up the budget.
 */
describe('an exhausted call budget sends no further request', () => {
  it.each<[string, string, string, () => Promise<unknown>]>([
    [
      'getEditions',
      '/works/OL100W/editions.json',
      '/works/OL100W.json',
      () => getOpenLibraryService().getEditions('OL100W', 10, 0, createMockContext()),
    ],
    [
      'getAuthorWorks',
      '/authors/OL100A/works.json',
      '/authors/OL100A.json',
      () => getOpenLibraryService().getAuthorWorks('OL100A', 10, 0, createMockContext()),
    ],
  ])(
    '%s fails with the deadline outcome instead of issuing the next lookup',
    async (_label, pagePath, recordPath, run) => {
      vi.useFakeTimers();
      serve((url) => {
        if (url.includes(pagePath)) {
          // The first leg answers only once the whole budget is gone.
          vi.setSystemTime(Date.now() + RETRY_DEADLINE_MS);
          return Promise.resolve(new Response('{}', { status: 404 }));
        }
        return Promise.resolve(
          json({ key: recordPath.replace('.json', ''), type: { key: '/type/redirect' } }),
        );
      });

      const call = track(run);
      await vi.advanceTimersByTimeAsync(1_000);
      await call.done;

      expect(call.state.error).toBeInstanceOf(McpError);
      expect(call.state.error).toMatchObject({
        code: JsonRpcErrorCode.Timeout,
        data: { reason: 'retry_deadline_exceeded' },
      });
      expect(requestsTo(pagePath)).toBe(1);
      expect(requestsTo(recordPath)).toBe(0);
    },
  );
});

// ─── Response cache ─────────────────────────────────────────────────────────────

/** A full-text hit as the Elasticsearch envelope carries it. */
const INSIDE_HIT = {
  _score: 30.28,
  fields: { identifier: ['dune0000herb'], meta_title: ['Dune'], meta_creator: ['Herbert, Frank'] },
  highlight: { text: ['{{{the spice must flow}}}'] },
};

/** A full-text body; complete unless the overrides say otherwise. */
function insideBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    timed_out: false,
    _shards: { total: 132, successful: 132, skipped: 0, failed: 0 },
    hits: { total: 1, hits: [INSIDE_HIT] },
    ...overrides,
  };
}

/** Mutates every array and object reachable from `value`, as a careless caller might. */
function scribble(value: unknown): void {
  if (Array.isArray(value)) {
    for (const item of value) scribble(item);
    value.push('scribbled');
  } else if (value && typeof value === 'object') {
    for (const item of Object.values(value)) scribble(item);
    (value as Record<string, unknown>).scribbled = true;
  }
}

/**
 * Each call site that stores its answers, with a complete answer for every
 * route it requests and how many requests one uncached call sends.
 */
const CACHED_CALLS: Array<
  [
    label: string,
    site: CacheSite,
    requests: number,
    route: (url: string) => unknown,
    run: () => Promise<unknown>,
  ]
> = [
  [
    'getWork, through a merge stub',
    'record',
    2,
    (url) =>
      url.includes('/works/OL1W.json')
        ? { key: '/works/OL1W', type: { key: '/type/redirect' }, location: '/works/OL2W' }
        : {
            key: '/works/OL2W',
            type: { key: '/type/work' },
            title: 'Dune',
            subjects: ['Fiction'],
            authors: [{ author: { key: '/authors/OL9A' } }],
          },
    () => getOpenLibraryService().getWork('OL1W', createMockContext()),
  ],
  [
    'getEditions',
    'editions_page',
    1,
    () => ({
      size: 1,
      entries: [
        {
          key: '/books/OL1M',
          title: 'Dune',
          publishers: ['Ace'],
          languages: [{ key: '/languages/eng' }],
          works: [{ key: '/works/OL1W' }],
        },
      ],
    }),
    () => getOpenLibraryService().getEditions('OL1W', 10, 0, createMockContext()),
  ],
  [
    'getAuthorWorks',
    'author_works_page',
    1,
    () => ({ size: 1, entries: [{ key: '/works/OL1W', title: 'Dune', covers: [1] }] }),
    () => getOpenLibraryService().getAuthorWorks('OL9A', 10, 0, createMockContext()),
  ],
  [
    'getEditionsByIdentifiers',
    'bibkeys',
    1,
    () =>
      Object.fromEntries(
        ['OL1M', 'OL2M'].map((id) => [
          `OLID:${id}`,
          {
            details: {
              key: `/books/${id}`,
              title: 'Dune',
              publishers: ['Ace'],
              authors: [{ key: '/authors/OL9A', name: 'Frank Herbert' }],
            },
          },
        ]),
      ),
    () =>
      getOpenLibraryService().getEditionsByIdentifiers(
        ['OL1M', 'OL2M'],
        'olid',
        createMockContext(),
      ),
  ],
  [
    'searchBooks',
    'book_search',
    1,
    () => ({
      numFound: 1,
      start: 0,
      docs: [
        { key: '/works/OL1W', title: 'Dune', author_name: ['Frank Herbert'], ia: ['dune0000herb'] },
      ],
    }),
    () =>
      getOpenLibraryService().searchBooks(
        { query: 'dune', limit: 10, offset: 0 },
        createMockContext(),
      ),
  ],
  [
    'searchAuthors',
    'author_search',
    1,
    () => ({
      numFound: 1,
      docs: [
        { key: '/authors/OL9A', name: 'Frank Herbert', work_count: 1, top_subjects: ['Fiction'] },
      ],
    }),
    () => getOpenLibraryService().searchAuthors('herbert', 10, 0, createMockContext()),
  ],
  [
    'getSubject',
    'subject',
    1,
    () => ({
      name: 'fantasy',
      work_count: 1,
      works: [{ key: '/works/OL1W', title: 'Dune', authors: [{ name: 'Frank Herbert' }] }],
    }),
    () => getOpenLibraryService().getSubject('fantasy', 10, 0, createMockContext()),
  ],
  [
    'searchInside',
    'full_text',
    1,
    () => insideBody(),
    () => getOpenLibraryService().searchInside('"the spice must flow"', 10, 0, createMockContext()),
  ],
];

describe('response cache — a complete answer is reused within its TTL', () => {
  it.each(CACHED_CALLS)(
    '%s: a repeat sends nothing and returns fresh equal output; a repeat at the TTL asks again',
    async (_label, site, requests, route, run) => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const storedAt = Date.now();
      serve((url) => Promise.resolve(json(route(url))));

      const first = await run();
      expect(fetchSpy).toHaveBeenCalledTimes(requests);
      const expected = structuredClone(first);
      // A caller mutating its result must not reach the next caller's.
      scribble(first);

      await expect(run()).resolves.toEqual(expected);
      vi.setSystemTime(storedAt + CACHE_TTL_MS[site] - 1);
      await expect(run()).resolves.toEqual(expected);
      expect(fetchSpy).toHaveBeenCalledTimes(requests);

      vi.setSystemTime(storedAt + CACHE_TTL_MS[site]);
      await expect(run()).resolves.toEqual(expected);
      expect(fetchSpy).toHaveBeenCalledTimes(2 * requests);
    },
  );

  it('rejects a hit for a caller that has already cancelled, never serving it', async () => {
    serve((url) => Promise.resolve(json(CACHED_CALLS[0]![3](url))));
    await getOpenLibraryService().getWork('OL1W', createMockContext());
    const controller = new AbortController();
    controller.abort();

    const error = await getOpenLibraryService()
      .getWork('OL1W', createMockContext({ signal: controller.signal }))
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(McpError);
    expect(error).toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });
});

describe('response cache — the availability lookup is always live', () => {
  it('serves a repeated include_availability page from the cache and reads availability again', async () => {
    const statuses = ['borrow_available', 'borrow_unavailable'];
    let lookups = 0;
    serve((url) => {
      if (new URL(url).searchParams.get('fields') === 'key,ia,availability') {
        const status = statuses[lookups++];
        return Promise.resolve(json({ docs: [{ key: '/works/OL1W', availability: { status } }] }));
      }
      return Promise.resolve(
        json({
          numFound: 1,
          start: 0,
          docs: [{ key: '/works/OL1W', title: 'Dune', ia: ['dune0000herb'] }],
        }),
      );
    });
    const search = () =>
      getOpenLibraryService().searchBooks(
        { query: 'dune', limit: 10, offset: 0, include_availability: true },
        createMockContext(),
      );

    const first = await search();
    const second = await search();

    expect(requestsTo('fields=key%2Ctitle')).toBe(1);
    expect(lookups).toBe(2);
    expect(first.works[0]?.availability).toEqual({ status: 'borrow_available' });
    expect(second.works[0]?.availability).toEqual({ status: 'borrow_unavailable' });
  });
});

describe('response cache — failures, empty pages, and partial answers are asked again', () => {
  it.each([{ docs: [] }, { numFound: 0 }, { numFound: 1, docs: [null] }])(
    'rejects an incomplete author search envelope %j',
    async (body) => {
      serve(() => Promise.resolve(json(body)));
      await expect(
        getOpenLibraryService().searchAuthors('Butler', 10, 0, createMockContext()),
      ).rejects.toMatchObject({
        code: JsonRpcErrorCode.ServiceUnavailable,
        data: { reason: 'incomplete_author_search' },
      });
    },
  );

  it.each([undefined, null, -1, 0.5, '0'])(
    'rejects an incomplete author page (work_count %j) and caches only the corrected page',
    async (work_count) => {
      let calls = 0;
      serve(() =>
        Promise.resolve(
          json({
            numFound: 2,
            docs: [
              { key: 'OL1A', work_count: 5 },
              { key: 'OL2A', work_count: ++calls === 1 ? work_count : 0 },
            ],
          }),
        ),
      );
      const search = () => runToolContract(openlibrarySearchAuthors, { query: 'Butler' });
      const failed = await search();
      expect(failed.isError).toBe(true);
      expect(failed.structuredContent).toMatchObject({
        error: {
          code: JsonRpcErrorCode.ServiceUnavailable,
          data: {
            reason: 'incomplete_author_search',
            recovery: { hint: expect.stringContaining('Retry') },
          },
        },
      });
      expect(JSON.stringify(failed.content)).toContain('Retry');
      expect(fetchSpy).toHaveBeenCalledOnce();
      for (let i = 0; i < 2; i++) {
        expect((await search()).structuredContent).toMatchObject({
          authors: [{ work_count: 5 }, { work_count: 0 }],
        });
      }
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    },
  );

  const insideCall = () =>
    getOpenLibraryService().searchInside('"the spice must flow"', 10, 0, createMockContext());
  const workCall = () => getOpenLibraryService().getWork('OL1W', createMockContext());

  it.each<[string, () => Response, () => Promise<unknown>]>([
    ['an HTTP 404 record', () => new Response('{}', { status: 404 }), workCall],
    [
      'a record answering error notfound',
      () => json({ key: '/works/OL1W', error: 'notfound' }),
      workCall,
    ],
    [
      'an HTTP 503 search page',
      () => haproxy(503),
      () =>
        getOpenLibraryService().searchBooks(
          { query: 'dune', limit: 10, offset: 0 },
          createMockContext(),
        ),
    ],
    [
      'a 2xx HTML subject page',
      () => new Response('<html><body>maintenance</body></html>', { status: 200 }),
      () => getOpenLibraryService().getSubject('fantasy', 10, 0, createMockContext()),
    ],
    [
      'an empty book search page',
      () => json({ numFound: 0, start: 0, docs: [] }),
      () =>
        getOpenLibraryService().searchBooks(
          { query: 'zzqq', limit: 10, offset: 0 },
          createMockContext(),
        ),
    ],
    [
      'an empty author search page',
      () => json({ numFound: 0, docs: [] }),
      () => getOpenLibraryService().searchAuthors('zzqq', 10, 0, createMockContext()),
    ],
    [
      'an empty subject page',
      () => json({ name: 'zzqq', work_count: 0, works: [] }),
      () => getOpenLibraryService().getSubject('zzqq', 10, 0, createMockContext()),
    ],
    [
      'an empty editions page',
      () => json({ size: 0, entries: [] }),
      () => getOpenLibraryService().getEditions('OL1W', 10, 0, createMockContext()),
    ],
    [
      'an empty author works page',
      () => json({ size: 0, entries: [] }),
      () => getOpenLibraryService().getAuthorWorks('OL9A', 10, 0, createMockContext()),
    ],
    [
      'an empty full-text page',
      () => json(insideBody({ hits: { total: 0, hits: [] } })),
      insideCall,
    ],
    ['a full-text page that timed out', () => json(insideBody({ timed_out: true })), insideCall],
    [
      'a full-text page with a failed shard',
      () => json(insideBody({ _shards: { total: 132, successful: 131, skipped: 0, failed: 1 } })),
      insideCall,
    ],
    [
      'a full-text page reporting no shard counts',
      () => json({ hits: { total: 1, hits: [INSIDE_HIT] } }),
      insideCall,
    ],
    [
      'a partly resolved bibkeys map',
      () => json({ 'OLID:OL1M': { details: { key: '/books/OL1M', title: 'Dune', authors: [] } } }),
      () =>
        getOpenLibraryService().getEditionsByIdentifiers(
          ['OL1M', 'OL2M'],
          'olid',
          createMockContext(),
        ),
    ],
    [
      'an empty bibkeys map',
      () => json({}),
      () => getOpenLibraryService().getEditionsByIdentifiers(['OL1M'], 'olid', createMockContext()),
    ],
  ])('fetches %s again on the next call', async (_label, response, run) => {
    serve(() => Promise.resolve(response()));
    const settle = () =>
      run().then(
        () => undefined,
        () => undefined,
      );

    await settle();
    await settle();

    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('fetches a 2xx body that is not JSON again on the next call', async () => {
    vi.useFakeTimers();
    serve(() => Promise.resolve(new Response('Internal Server Error', { status: 200 })));
    const call = async () => {
      const tracked = track(workCall);
      await vi.advanceTimersByTimeAsync(RETRY_DEADLINE_MS);
      await tracked.done;
      expect(tracked.state.error).toMatchObject({ code: JsonRpcErrorCode.ServiceUnavailable });
    };

    await call();
    const firstCallRequests = fetchSpy.mock.calls.length;
    await call();

    expect(fetchSpy.mock.calls.length).toBe(2 * firstCallRequests);
  });
});

/**
 * A merged record's list subresource 404s while the record itself answers, so a
 * record cached while live would turn a merge made since into `not_found`. The
 * record resolution after an empty page therefore reads nothing from the cache
 * — and stores what it finds.
 */
describe('response cache — record resolution after an empty list page', () => {
  type MergeRow = [
    label: string,
    kind: 'works' | 'authors',
    list: string,
    readRecord: () => Promise<unknown>,
    readList: () => Promise<unknown>,
    expectedList: object,
    expectedRecord: object,
  ];

  it.each<MergeRow>([
    [
      'getEditions',
      'works',
      'editions',
      () => getOpenLibraryService().getWork('OL1W', createMockContext()),
      () => getOpenLibraryService().getEditions('OL1W', 10, 0, createMockContext()),
      { work_id: 'OL2W', total: 1 },
      { work_id: 'OL2W', title: 'Canonical' },
    ],
    [
      'getAuthorWorks',
      'authors',
      'works',
      () => getOpenLibraryService().getAuthor('OL1A', createMockContext()),
      () => getOpenLibraryService().getAuthorWorks('OL1A', 10, 0, createMockContext()),
      { author_id: 'OL2A', total: 1 },
      { author_id: 'OL2A', name: 'Canonical' },
    ],
  ])(
    '%s follows a merge made after the record was cached',
    async (_label, kind, list, readRecord, readList, expectedList, expectedRecord) => {
      const suffix = kind === 'works' ? 'W' : 'A';
      const recordType = kind === 'works' ? '/type/work' : '/type/author';
      let merged = false;
      serve((url) => {
        const path = new URL(url).pathname;
        if (path === `/${kind}/OL1${suffix}.json`) {
          return Promise.resolve(
            json(
              merged
                ? {
                    key: `/${kind}/OL1${suffix}`,
                    type: { key: '/type/redirect' },
                    location: `/${kind}/OL2${suffix}`,
                  }
                : {
                    key: `/${kind}/OL1${suffix}`,
                    type: { key: recordType },
                    name: 'Live',
                    title: 'Live',
                  },
            ),
          );
        }
        if (path === `/${kind}/OL2${suffix}.json`) {
          return Promise.resolve(
            json({
              key: `/${kind}/OL2${suffix}`,
              type: { key: recordType },
              name: 'Canonical',
              title: 'Canonical',
            }),
          );
        }
        if (path === `/${kind}/OL2${suffix}/${list}.json`) {
          return Promise.resolve(
            json({ size: 1, entries: [{ key: '/books/OL1M', title: 'Dune' }] }),
          );
        }
        return Promise.resolve(new Response('{}', { status: 404 }));
      });

      await readRecord();
      merged = true;

      await expect(readList()).resolves.toMatchObject(expectedList);
      expect(requestsTo(`/${kind}/OL1${suffix}.json`)).toBe(2);
      // The refreshed stub and its target were stored: the record now resolves without a request.
      const requestsBefore = fetchSpy.mock.calls.length;
      await expect(readRecord()).resolves.toMatchObject(expectedRecord);
      expect(fetchSpy.mock.calls.length).toBe(requestsBefore);
    },
  );
});

/**
 * The full-text index is Elasticsearch: a search that hits its time limit or
 * loses shards still answers HTTP 200 with the hits it gathered.
 */
describe('searchInside — a partial full-text answer', () => {
  const search = () =>
    getOpenLibraryService().searchInside('"the spice must flow"', 10, 0, createMockContext());

  it.each<[string, Record<string, unknown>, unknown]>([
    [
      'a timed-out search',
      { timed_out: true },
      { timedOut: true, shardsFailed: 0, shardsTotal: 132 },
    ],
    [
      'failed shards',
      { _shards: { total: 132, successful: 129, skipped: 0, failed: 3 } },
      { timedOut: false, shardsFailed: 3, shardsTotal: 132 },
    ],
    [
      'both, with no shard total reported',
      { timed_out: true, _shards: { failed: 2 } },
      { timedOut: true, shardsFailed: 2 },
    ],
  ])('returns the hits it got and reports %s', async (_label, overrides, partial) => {
    serve(() => Promise.resolve(json(insideBody(overrides))));
    const result = await search();
    expect(result.matches).toHaveLength(1);
    expect(result.total).toBe(1);
    expect(result).toHaveProperty('partial', partial);
  });

  it.each<[string, Record<string, unknown>]>([
    ['a complete answer', {}],
    ['an answer reporting no timing or shard counts', { timed_out: undefined, _shards: undefined }],
  ])('reports no shortfall for %s', async (_label, overrides) => {
    serve(() => Promise.resolve(json(insideBody(overrides))));
    expect(await search()).not.toHaveProperty('partial');
  });
});
