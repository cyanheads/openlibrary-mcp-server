/**
 * @fileoverview Tests for the openlibrary_search_books tool.
 * @module tests/tools/openlibrary-search-books.tool.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  createFetchMock,
  createMockContext,
  getEnrichment,
  runToolContract,
} from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { openlibrarySearchBooks } from '@/mcp-server/tools/definitions/openlibrary-search-books.tool.js';
import { initOpenLibraryService } from '@/services/open-library/open-library-service.js';
import type { SearchWork } from '@/services/open-library/types.js';

/** Builds a minimal work fixture for use in tests. */
function makeWork(overrides?: Partial<SearchWork>): SearchWork {
  return {
    work_id: 'OL45804W',
    title: 'The Great Gatsby',
    author_names: ['F. Scott Fitzgerald'],
    author_ids: ['OL24638A'],
    first_publish_year: 1925,
    edition_count: 42,
    cover_id: 123456,
    subjects: ['Fiction', 'American literature'],
    ebook_access: 'borrowable' as const,
    has_fulltext: true,
    ratings_average: 3.9,
    ia_identifiers: ['greatsgatsby00fitz'],
    ...overrides,
  };
}

describe('openlibrarySearchBooks', () => {
  beforeEach(() => {
    initOpenLibraryService();
  });

  it('advertises query as the only general search key', () => {
    const schema = openlibrarySearchBooks.input['~standard'].jsonSchema.input({
      target: 'draft-2020-12',
    });
    expect(schema.properties).toHaveProperty('query');
    expect(schema.properties).not.toHaveProperty('q');
  });

  it('sends q and query to the same upstream search and returns identical results', async ({
    onTestFinished,
  }) => {
    const http = createFetchMock([
      {
        match: (request) => new URL(request.url).pathname === '/search.json',
        respond: Response.json({
          numFound: 1,
          start: 0,
          docs: [{ key: '/works/OL45804W', title: 'The Great Gatsby' }],
        }),
      },
    ]);
    http.install();
    onTestFinished(() => http.restore());

    const input = { q: 'gatsby', limit: 2 };
    const aliased = await runToolContract(openlibrarySearchBooks, input);
    initOpenLibraryService(); // Compare two cold requests, bypassing the page cache.
    const canonical = await runToolContract(openlibrarySearchBooks, { query: 'gatsby', limit: 2 });

    expect(http.calls).toHaveLength(2);
    const urls = http.calls.map(({ request }) => request.url);
    expect(urls[0]).toBe(urls[1]);
    expect(new URL(urls[0]!).searchParams.getAll('q')).toEqual(['gatsby']);
    expect(aliased.structuredContent).toMatchObject({ works: [{ work_id: 'OL45804W' }] });
    expect(aliased.structuredContent).toEqual(canonical.structuredContent);
    expect(aliased.content).toEqual(canonical.content);
    expect(JSON.stringify(aliased.content)).toContain('OL45804W');
  });

  it.for([
    [
      { query: 'gatsby', other: 'title' },
      JsonRpcErrorCode.InvalidParams,
      'invalid_arguments',
      'other',
    ],
    [
      { q: ' ', limit: 2 },
      JsonRpcErrorCode.ValidationError,
      'no_search_criteria',
      'Supply a non-blank query',
    ],
    [
      { q: '*story', limit: 2 },
      JsonRpcErrorCode.ValidationError,
      'leading_wildcard',
      'to the end of the term',
    ],
    [
      { q: 'gatsby', query: 'gatsby', limit: 2 },
      JsonRpcErrorCode.InvalidParams,
      'invalid_arguments',
      'q is an alias of query',
    ],
    [
      { q: 'gatsby', query: 'dune', limit: 2 },
      JsonRpcErrorCode.InvalidParams,
      'invalid_arguments',
      'q is an alias of query',
    ],
  ] as const)(
    'rejects %j before a request',
    async ([input, code, reason, hint], { onTestFinished }) => {
      const http = createFetchMock([]);
      http.install();
      onTestFinished(() => http.restore());

      const result = await runToolContract(openlibrarySearchBooks, input);
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({
        error: { code, data: { reason, recovery: { hint: expect.stringContaining(hint) } } },
      });
      expect(JSON.stringify(result.content)).toContain(hint);
      expect(http.calls).toHaveLength(0);
    },
  );

  it('returns empty works with notice enrichment when no results', async () => {
    const ctx = createMockContext({ errors: openlibrarySearchBooks.errors });

    // Stub the service to return empty results
    const svc = (
      await import('@/services/open-library/open-library-service.js')
    ).getOpenLibraryService();
    vi.spyOn(svc, 'searchBooks').mockResolvedValueOnce({
      total: 0,
      offset: 0,
      works: [],
    });

    const input = openlibrarySearchBooks.input.parse({ query: 'xyzzy12345nonexistent', limit: 10 });
    const result = await openlibrarySearchBooks.handler(input, ctx);

    expect(result.total).toBe(0);
    expect(result.works).toHaveLength(0);
    // message is gone from output; notice lives in enrichment
    expect((result as Record<string, unknown>).message).toBeUndefined();

    const enrichment = getEnrichment(ctx);
    expect(enrichment.notice).toBeDefined();
    expect(enrichment.notice).toContain('xyzzy12345nonexistent');
  });

  it('returns works when search succeeds', async () => {
    const ctx = createMockContext({ errors: openlibrarySearchBooks.errors });
    const svc = (
      await import('@/services/open-library/open-library-service.js')
    ).getOpenLibraryService();

    const mockWork = makeWork();
    vi.spyOn(svc, 'searchBooks').mockResolvedValueOnce({
      total: 1,
      offset: 0,
      works: [mockWork],
    });

    const input = openlibrarySearchBooks.input.parse({ query: 'gatsby', limit: 10 });
    const result = await openlibrarySearchBooks.handler(input, ctx);

    expect(result.total).toBe(1);
    expect(result.works).toHaveLength(1);
    expect(result.works[0]!.work_id).toBe('OL45804W');

    const enrichment = getEnrichment(ctx);
    expect(enrichment.notice).toBeUndefined();
  });

  it('populates queryEcho enrichment for multi-filter search', async () => {
    const ctx = createMockContext({ errors: openlibrarySearchBooks.errors });
    const svc = (
      await import('@/services/open-library/open-library-service.js')
    ).getOpenLibraryService();

    const mockWork = makeWork();
    vi.spyOn(svc, 'searchBooks').mockResolvedValueOnce({
      total: 1,
      offset: 0,
      works: [mockWork],
    });

    const input = openlibrarySearchBooks.input.parse({
      query: 'gatsby',
      author: 'fitzgerald',
      limit: 10,
    });
    await openlibrarySearchBooks.handler(input, ctx);

    const enrichment = getEnrichment(ctx);
    expect(enrichment.queryEcho).toBeDefined();
    expect(enrichment.queryEcho).toContain('gatsby');
    expect(enrichment.queryEcho).toContain('fitzgerald');
  });

  it('formats output with all key fields', () => {
    const work = makeWork();
    const output = { total: 1, offset: 0, works: [work] };
    const blocks = openlibrarySearchBooks.format!(output);

    expect(blocks.some((b) => b.type === 'text')).toBe(true);
    const text = (blocks[0] as { text: string }).text;
    expect(text).toContain('OL45804W');
    expect(text).toContain('The Great Gatsby');
    expect(text).toContain('OL24638A');
    expect(text).toContain('1925');
    expect(text).toContain('42');
    expect(text).toContain('123456');
    expect(text).toContain('greatsgatsby00fitz');
  });

  it('formats availability when present', () => {
    const work = makeWork({
      availability: {
        status: 'borrow_available',
        available_to_browse: true,
        available_to_borrow: true,
        available_to_waitlist: false,
        is_readable: false,
        is_lendable: true,
        is_previewable: true,
        is_restricted: false,
        openlibrary_edition: 'OL61057835M',
      },
    });
    const output = { total: 1, offset: 0, works: [work] };
    const text = (openlibrarySearchBooks.format!(output)[0] as { text: string }).text;

    expect(text).toContain(
      '**Availability:** Status: borrow_available | Browse: true | Borrow: true | Waitlist: false | Read: false | Lend: true | Preview: true | Restricted: false | Edition: OL61057835M',
    );
  });

  it('renders only the availability flags Open Library returned', () => {
    const work = makeWork({
      availability: { status: 'open', is_previewable: true, is_restricted: false },
    });
    const text = (
      openlibrarySearchBooks.format!({ total: 1, offset: 0, works: [work] })[0] as { text: string }
    ).text;

    expect(text).toContain('**Availability:** Status: open | Preview: true | Restricted: false');
    // An omitted flag is unknown, not false — it must not be rendered either way.
    expect(text).not.toMatch(/Read: |Borrow: |undefined/);
  });

  it('renders a status "error" object as its status alone', () => {
    const work = makeWork({ availability: { status: 'error' } });
    const text = (
      openlibrarySearchBooks.format!({ total: 1, offset: 0, works: [work] })[0] as { text: string }
    ).text;

    expect(text).toContain('**Availability:** Status: error');
    expect(text).not.toContain('Status: error |');
  });

  it('escapes the checked scan and preserves a false print flag', () => {
    const work = makeWork({
      availability: { status: 'open', ia_identifier: 'item*id', is_printdisabled: false },
    });
    const [block] = openlibrarySearchBooks.format!({ total: 1, offset: 0, works: [work] });
    expect(block).toMatchObject({
      text: expect.stringContaining('Print disabled: false | IA: item\\*id'),
    });
  });

  // A work with IA items can still come back without availability, so null says
  // nothing about whether an Internet Archive item exists.
  it('renders null availability as none returned, not as a missing IA item', () => {
    const work = makeWork({ availability: null });
    const output = { total: 1, offset: 0, works: [work] };
    const text = (openlibrarySearchBooks.format!(output)[0] as { text: string }).text;

    expect(text).toContain('**Availability:** No availability returned by Open Library.');
    expect(text).not.toContain('No Internet Archive item found');
  });

  it('describes null availability as none returned rather than as no IA item', () => {
    const description = openlibrarySearchBooks.output.shape.works.element.shape.availability
      .description as string;
    expect(description).toContain('no availability');
    expect(description).not.toContain('no IA item exists');
    expect(description).toContain('the notice names them as unknown');
  });

  // ─── Availability lookup (#55) ──────────────────────────────────────────────

  it('states the availability cost as lookup requests, not a fixed latency', () => {
    const description = openlibrarySearchBooks.input.shape.include_availability.description;
    expect(description).toContain(
      'one additional search request per 100 returned works with an Internet Archive scan',
    );
    expect(description).not.toContain('200ms');
  });

  it('names the works whose availability is unknown in the notice', async () => {
    const ctx = createMockContext({ errors: openlibrarySearchBooks.errors });
    const svc = (
      await import('@/services/open-library/open-library-service.js')
    ).getOpenLibraryService();
    vi.spyOn(svc, 'searchBooks').mockResolvedValueOnce({
      total: 2,
      offset: 0,
      works: [
        makeWork({ work_id: 'OL1W', availability: null }),
        makeWork({ work_id: 'OL2W', availability: null, ia_identifiers: [] }),
      ],
      availabilityUnknown: ['OL1W'],
    });

    const input = openlibrarySearchBooks.input.parse({
      query: 'whales',
      include_availability: true,
    });
    await openlibrarySearchBooks.handler(input, ctx);

    const { notice } = getEnrichment(ctx);
    expect(notice).toContain('Availability is unknown for work OL1W:');
    expect(notice).toContain('missing availability there does not mean none exists');
    expect(notice).not.toContain('OL2W');
  });

  it('keeps the limit notice beside the unknown-availability notice', async () => {
    const ctx = createMockContext({ errors: openlibrarySearchBooks.errors });
    const svc = (
      await import('@/services/open-library/open-library-service.js')
    ).getOpenLibraryService();
    vi.spyOn(svc, 'searchBooks').mockResolvedValueOnce({
      total: 5000,
      offset: 0,
      works: [makeWork({ work_id: 'OL1W' }), makeWork({ work_id: 'OL3W' })],
      availabilityUnknown: ['OL1W', 'OL3W'],
    });

    const input = openlibrarySearchBooks.input.parse({
      query: 'history',
      isbn: '9780441478125 0441478123',
      limit: 1500,
      include_availability: true,
    });
    await openlibrarySearchBooks.handler(input, ctx);

    const { notice } = getEnrichment(ctx);
    expect(notice).toContain('Requested limit 1500; applied limit 1000.');
    expect(notice).toContain('Availability is unknown for 2 works OL1W, OL3W:');
    expect(notice).toContain('10- or 13-digit ISBN');
  });

  it('handles sparse work (no optional fields)', () => {
    const sparse = {
      work_id: 'OL1W',
      title: 'Sparse Work',
      author_names: [],
      author_ids: [],
      edition_count: 0,
      ebook_access: 'no_ebook' as const,
      has_fulltext: false,
      ia_identifiers: [],
    };
    const output = { total: 1, offset: 0, works: [sparse] };
    const blocks = openlibrarySearchBooks.format!(output);

    expect(blocks.some((b) => b.type === 'text')).toBe(true);
    const text = (blocks[0] as { text: string }).text;
    expect(text).toContain('OL1W');
    expect(text).toContain('no_ebook');
  });

  it('applies default sort and limit', () => {
    const input = openlibrarySearchBooks.input.parse({ query: 'tolkien' });
    expect(input.sort).toBe('relevance');
    expect(input.limit).toBe(10);
    expect(input.offset).toBe(0);
    expect(input.include_availability).toBe(false);
  });

  // ─── Complete IA identifiers (#13) ──────────────────────────────────────────

  it('renders all IA identifiers on both surfaces', async () => {
    const ctx = createMockContext({ errors: openlibrarySearchBooks.errors });
    const svc = (
      await import('@/services/open-library/open-library-service.js')
    ).getOpenLibraryService();

    // Zero-padded so no id is a substring prefix of another (e.g. ia-004 vs ia-047).
    const iaIds = Array.from({ length: 48 }, (_, i) => `ia-${String(i).padStart(3, '0')}`);
    vi.spyOn(svc, 'searchBooks').mockResolvedValueOnce({
      total: 1,
      offset: 0,
      works: [makeWork({ ia_identifiers: iaIds })],
    });

    const input = openlibrarySearchBooks.input.parse({ query: 'gatsby', limit: 1 });
    const result = await openlibrarySearchBooks.handler(input, ctx);

    // structuredContent (the handler return) keeps every identifier.
    expect(result.works[0]!.ia_identifiers).toHaveLength(48);

    const enrichment = getEnrichment(ctx);
    expect(enrichment.notice).toBeUndefined();

    const text = (openlibrarySearchBooks.format!(result)[0] as { text: string }).text;
    expect(text).toContain('ia-004');
    expect(text).toContain('ia-005');
    expect(text).toContain('ia-047');
  });

  it('renders an empty IA list without an obsolete cap notice', async () => {
    const ctx = createMockContext({ errors: openlibrarySearchBooks.errors });
    const svc = (
      await import('@/services/open-library/open-library-service.js')
    ).getOpenLibraryService();

    vi.spyOn(svc, 'searchBooks').mockResolvedValueOnce({
      total: 1,
      offset: 0,
      works: [makeWork({ ia_identifiers: [] })],
    });

    const input = openlibrarySearchBooks.input.parse({ query: 'gatsby', limit: 1 });
    const result = await openlibrarySearchBooks.handler(input, ctx);

    expect(getEnrichment(ctx).notice).toBeUndefined();
    const text = (openlibrarySearchBooks.format!(result)[0] as { text: string }).text;
    expect(text).toContain('**IA:**');
  });

  // ─── Over-paged results (offset past the end) ───────────────────────────────

  it('keeps the upstream total and names the offset problem on an over-paged page', async () => {
    const ctx = createMockContext({ errors: openlibrarySearchBooks.errors });
    const svc = (
      await import('@/services/open-library/open-library-service.js')
    ).getOpenLibraryService();

    // Upstream matched 19 works; offset 500 lands past the end, so the page is
    // empty while the match count stays nonzero.
    vi.spyOn(svc, 'searchBooks').mockResolvedValueOnce({
      total: 19,
      offset: 500,
      works: [],
    });

    const input = openlibrarySearchBooks.input.parse({
      query: 'Neuromancer William Gibson',
      limit: 2,
      offset: 500,
    });
    const result = await openlibrarySearchBooks.handler(input, ctx);

    expect(result.total).toBe(19);
    expect(result.offset).toBe(500);
    expect(result.works).toEqual([]);

    const enrichment = getEnrichment(ctx);
    expect(enrichment.totalCount).toBe(19);
    // The correction is a lower offset, not a different query.
    expect(enrichment.notice).toContain('500');
    expect(enrichment.notice).toContain('past the end');
    expect(enrichment.notice).toContain('18');
    expect(enrichment.notice).not.toContain('broader');
    expect(enrichment.notice).not.toContain('No works matched');
  });

  it('keeps the broaden guidance when nothing matched at all', async () => {
    const ctx = createMockContext({ errors: openlibrarySearchBooks.errors });
    const svc = (
      await import('@/services/open-library/open-library-service.js')
    ).getOpenLibraryService();

    vi.spyOn(svc, 'searchBooks').mockResolvedValueOnce({ total: 0, offset: 0, works: [] });

    const input = openlibrarySearchBooks.input.parse({ query: 'xyzzy12345nonexistent' });
    const result = await openlibrarySearchBooks.handler(input, ctx);

    expect(result.total).toBe(0);
    const enrichment = getEnrichment(ctx);
    expect(enrichment.notice).toContain('No works matched');
    expect(enrichment.notice).toContain('broader');
    expect(enrichment.notice).not.toContain('past the end');
  });

  // ─── Complete subjects on both surfaces ─────────────────────────────────────

  it('keeps every subject on both surfaces without a cap notice', async () => {
    const ctx = createMockContext({ errors: openlibrarySearchBooks.errors });
    const svc = (
      await import('@/services/open-library/open-library-service.js')
    ).getOpenLibraryService();

    // Zero-padded so no tag is a substring prefix of another.
    const subjects = Array.from({ length: 15 }, (_, i) => `subj-${String(i).padStart(3, '0')}`);
    vi.spyOn(svc, 'searchBooks').mockResolvedValueOnce({
      total: 1,
      offset: 0,
      works: [makeWork({ subjects, ia_identifiers: [] })],
    });

    const input = openlibrarySearchBooks.input.parse({ query: 'dune', limit: 1 });
    const result = await openlibrarySearchBooks.handler(input, ctx);

    expect(result.works[0]!.subjects).toEqual(subjects);

    const enrichment = getEnrichment(ctx);
    expect(enrichment.notice).toBeUndefined();

    const text = (openlibrarySearchBooks.format!(result)[0] as { text: string }).text;
    expect(text).toContain('subj-004');
    expect(text).toContain('subj-005');
    expect(text).toContain('subj-014');
  });

  it('does not emit cap notices for long subjects and IA lists', async () => {
    const ctx = createMockContext({ errors: openlibrarySearchBooks.errors });
    const svc = (
      await import('@/services/open-library/open-library-service.js')
    ).getOpenLibraryService();

    vi.spyOn(svc, 'searchBooks').mockResolvedValueOnce({
      total: 1,
      offset: 0,
      works: [
        makeWork({
          subjects: Array.from({ length: 12 }, (_, i) => `s${i}`),
          ia_identifiers: Array.from({ length: 9 }, (_, i) => `ia${i}`),
        }),
      ],
    });

    const input = openlibrarySearchBooks.input.parse({ query: 'dune', limit: 1 });
    await openlibrarySearchBooks.handler(input, ctx);

    expect(getEnrichment(ctx).notice).toBeUndefined();
  });

  it('renders a short subject list without an obsolete cap notice', async () => {
    const ctx = createMockContext({ errors: openlibrarySearchBooks.errors });
    const svc = (
      await import('@/services/open-library/open-library-service.js')
    ).getOpenLibraryService();

    vi.spyOn(svc, 'searchBooks').mockResolvedValueOnce({
      total: 1,
      offset: 0,
      works: [makeWork({ subjects: ['Fiction', 'American literature'], ia_identifiers: [] })],
    });

    const input = openlibrarySearchBooks.input.parse({ query: 'gatsby', limit: 1 });
    await openlibrarySearchBooks.handler(input, ctx);

    expect(getEnrichment(ctx).notice).toBeUndefined();
  });
});
