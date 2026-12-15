/**
 * @fileoverview Edge case and security tests for the openlibrary_get_subject tool.
 * @module tests/tools/openlibrary-get-subject-edge.tool.test
 */

import { createMockContext, getEnrichment, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openlibraryGetSubject } from '@/mcp-server/tools/definitions/openlibrary-get-subject.tool.js';
import { initOpenLibraryService } from '@/services/open-library/open-library-service.js';

function contentText(result: { content: unknown[] }): string {
  return result.content
    .map((block) => (block && typeof block === 'object' && 'text' in block ? block.text : ''))
    .join('\n');
}

describe('openlibraryGetSubject — edge cases and security', () => {
  beforeEach(() => {
    initOpenLibraryService();
  });

  // ─── Input validation ───────────────────────────────────────────────────────

  it('keeps blank subjects advertised as strings for handler validation', () => {
    expect(openlibraryGetSubject.input.parse({ subject: '  ' }).subject).toBe('  ');
    expect(openlibraryGetSubject.input.parse({ subject: '' }).subject).toBe('');
  });

  it.each([
    ['award:hugo_award=novel', 'award:hugo_award=novel'],
    [' Place:  London (England) ', 'place:london_(england)'],
    ['C++', 'c++'],
    ['-', '-'],
    ['!', '!'],
    ['_', '_'],
    ['? ?', '?_?'],
    ['org:?', 'org:?'],
  ])('retains the request key for %j', async (subject, key) => {
    using fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(Response.json({ works: [], work_count: 0 }));
    const result = await runToolContract(openlibraryGetSubject, { subject });
    expect(result.structuredContent).toMatchObject({
      subject_key: key,
      works: [],
      notice: expect.stringContaining('synonym'),
    });
    expect(String(fetchSpy.mock.calls[0]?.[0])).toContain(
      `/subjects/${encodeURIComponent(key)}.json`,
    );
  });

  it.each([
    '',
    '   ',
    '\t\n',
    'place:  ',
    'person:',
    'Time:   ',
    'place:?',
    '?',
    ',',
    ' ;/?:@&=+$,<>#%"{}|\\^[]` ',
  ])(
    'rejects blank subject %j before the service with recovery on both surfaces',
    async (subject) => {
      const svc = (
        await import('@/services/open-library/open-library-service.js')
      ).getOpenLibraryService();
      const spy = vi
        .spyOn(svc, 'getSubject')
        .mockResolvedValue({ subject_name: '', subject_key: '', work_count: 0, works: [] });
      const result = await runToolContract(openlibraryGetSubject, { subject });
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({
        error: {
          data: {
            reason: 'invalid_subject',
            recovery: { hint: expect.stringContaining('subject name') },
          },
        },
      });
      expect(JSON.stringify(result.content)).toContain('subject name');
      expect(contentText(result)).toContain('place:London');
      expect(contentText(result)).toContain('science fiction');
      expect(spy).not.toHaveBeenCalled();
    },
  );

  it('rejects limit below 1', () => {
    expect(() => openlibraryGetSubject.input.parse({ subject: 'fiction', limit: 0 })).toThrow();
  });

  it('accepts limit above the page ceiling for clamping', () => {
    expect(openlibraryGetSubject.input.parse({ subject: 'fiction', limit: 1001 }).limit).toBe(1001);
  });

  it('rejects negative offset', () => {
    expect(() => openlibraryGetSubject.input.parse({ subject: 'fiction', offset: -1 })).toThrow();
  });

  // ─── Pagination boundary values ─────────────────────────────────────────────

  it('accepts limit 1 (minimum)', () => {
    const input = openlibraryGetSubject.input.parse({ subject: 'fiction', limit: 1 });
    expect(input.limit).toBe(1);
  });

  it('accepts limit 1000 (page ceiling)', () => {
    const input = openlibraryGetSubject.input.parse({ subject: 'fiction', limit: 1000 });
    expect(input.limit).toBe(1000);
  });

  // ─── Unknown subject ─────────────────────────────────────────────────────────

  it.each([{ works: null }, {}, { works: [] }])(
    'preserves an explicit zero with %j',
    async (body) => {
      using spy = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(Response.json({ work_count: 0, ...body }));
      const result = await runToolContract(openlibraryGetSubject, { subject: 'Mystery' });
      expect(spy).toHaveBeenCalledOnce();
      expect(result.structuredContent).toMatchObject({ work_count: 0, works: [] });
      expect(contentText(result)).toContain('No works found');
    },
  );

  it('rejects a zero count contradicted by a nonempty list', async () => {
    using spy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({ work_count: 0, works: [{ key: '/works/OL1W' }] }));
    const result = await runToolContract(openlibraryGetSubject, { subject: 'Mystery' });
    expect(spy).toHaveBeenCalledOnce();
    expect(result.structuredContent).toMatchObject({
      error: { data: { reason: 'upstream_unavailable', retryable: true } },
    });
  });

  it.each([{ works: undefined }, { works: null }, { works: {} }, { works: [null] }])(
    'rejects a malformed subject list %j',
    async ({ works }) => {
      using spy = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(Response.json({ work_count: 3, works }))
        .mockResolvedValueOnce(Response.json({ work_count: 3, works: [{ key: '/works/OL1W' }] }));
      const run = () => runToolContract(openlibraryGetSubject, { subject: 'Mystery' });
      const failed = await run();
      expect(spy).toHaveBeenCalledOnce();
      expect(failed.structuredContent).toMatchObject({
        error: { data: { reason: 'upstream_unavailable', retryable: true } },
      });
      expect(JSON.stringify(failed.content)).toContain('retry the same subject');
      expect((await run()).structuredContent).toMatchObject({
        works: [{ work_id: 'OL1W' }],
      });
    },
  );

  it('returns a zero-work success for an unknown subject, with actionable guidance', async () => {
    const ctx = createMockContext({ errors: openlibraryGetSubject.errors });
    const svc = (
      await import('@/services/open-library/open-library-service.js')
    ).getOpenLibraryService();
    vi.spyOn(svc, 'getSubject').mockResolvedValueOnce({
      subject_name: 'zzznomatchzzz',
      subject_key: 'zzznomatchzzz',
      work_count: 0,
      works: [],
    });

    const input = openlibraryGetSubject.input.parse({ subject: 'zzznomatchzzz' });
    const result = await openlibraryGetSubject.handler(input, ctx);

    expect(result.work_count).toBe(0);
    const enrichment = getEnrichment(ctx);
    expect(enrichment.notice).not.toContain('lowercase');
    expect(enrichment.notice).toContain('word form');
  });

  // ─── Unicode subjects ────────────────────────────────────────────────────────

  it('handles unicode subject without error', async () => {
    const ctx = createMockContext({ errors: openlibraryGetSubject.errors });
    const svc = (
      await import('@/services/open-library/open-library-service.js')
    ).getOpenLibraryService();
    vi.spyOn(svc, 'getSubject').mockResolvedValueOnce({
      subject_name: '日本文学',
      subject_key: '日本文学',
      work_count: 0,
      works: [],
    });

    const input = openlibraryGetSubject.input.parse({ subject: '日本文学' });
    const result = await openlibraryGetSubject.handler(input, ctx);
    expect(result.work_count).toBe(0);
  });

  // ─── Injection attempts ──────────────────────────────────────────────────────

  it('passes injection-attempt subject to service unchanged', async () => {
    const ctx = createMockContext({ errors: openlibraryGetSubject.errors });
    const svc = (
      await import('@/services/open-library/open-library-service.js')
    ).getOpenLibraryService();
    const spy = vi.spyOn(svc, 'getSubject').mockResolvedValueOnce({
      subject_name: "'; DROP TABLE works; --",
      subject_key: "'; DROP TABLE works; --",
      work_count: 0,
      works: [],
    });

    const injectionSubject = "'; DROP TABLE works; --";
    const input = openlibraryGetSubject.input.parse({ subject: injectionSubject });
    await openlibraryGetSubject.handler(input, ctx);

    // Service receives the raw input; URL encoding is handled by the service
    expect(spy).toHaveBeenCalledWith(injectionSubject, expect.any(Number), expect.any(Number), ctx);
  });

  it('handles subject with special chars in enrichment notice', async () => {
    const ctx = createMockContext({ errors: openlibraryGetSubject.errors });
    const svc = (
      await import('@/services/open-library/open-library-service.js')
    ).getOpenLibraryService();
    vi.spyOn(svc, 'getSubject').mockResolvedValueOnce({
      subject_name: '<script>alert(1)</script>',
      subject_key: 'script_alert_1_script',
      work_count: 0,
      works: [],
    });

    const input = openlibraryGetSubject.input.parse({
      subject: '<script>alert(1)</script>',
    });
    const result = await openlibraryGetSubject.handler(input, ctx);

    // Result should be well-formed even with XSS-attempt subject
    expect(result.work_count).toBe(0);
    const enrichment = getEnrichment(ctx);
    expect(enrichment.notice).toBeDefined();
    // The enrichment notice should not crash — it's plain text
  });

  // ─── Works with covers ──────────────────────────────────────────────────────

  it('returns numeric cover_id in works', async () => {
    const ctx = createMockContext({ errors: openlibraryGetSubject.errors });
    const svc = (
      await import('@/services/open-library/open-library-service.js')
    ).getOpenLibraryService();
    vi.spyOn(svc, 'getSubject').mockResolvedValueOnce({
      subject_name: 'Mystery',
      subject_key: 'mystery',
      work_count: 1,
      works: [
        {
          work_id: 'OL1W',
          title: 'The Mystery',
          author_names: ['Jane Doe'],
          edition_count: 10,
          cover_id: 42,
        },
      ],
    });

    const input = openlibraryGetSubject.input.parse({ subject: 'mystery' });
    const result = await openlibraryGetSubject.handler(input, ctx);
    expect(result.works[0]!.cover_id).toBe(42);
  });

  // ─── Format completeness ────────────────────────────────────────────────────

  it('format shows work_count and returned count', () => {
    const result = {
      subject_name: 'Horror',
      subject_key: 'horror',
      work_count: 999,
      works: [
        {
          work_id: 'OL1W',
          title: 'Scary',
          author_names: ['Mr. Dark'],
          edition_count: 5,
        },
      ],
    };
    const text = (openlibraryGetSubject.format!({ ...result, offset: 0 })[0] as { text: string })
      .text;
    expect(text).toContain('999');
    expect(text).toContain('Returned:** 1');
    expect(text).toContain('Mr. Dark');
  });

  it('format does not emit undefined or null literals', () => {
    const result = {
      subject_name: 'Test',
      subject_key: 'test',
      work_count: 1,
      works: [
        {
          work_id: 'OL1W',
          title: 'Test Work',
          author_names: [],
          edition_count: 1,
          // cover_id absent
        },
      ],
    };
    const text = (openlibraryGetSubject.format!({ ...result, offset: 0 })[0] as { text: string })
      .text;
    expect(text).not.toContain('undefined');
    expect(text).not.toContain('null');
  });
});

describe('openlibraryGetSubject — offset echo', () => {
  /** A `subjects/{key}.json` page as Open Library returns it. */
  function subjectPage(workCount: number, count: number): Response {
    return new Response(
      JSON.stringify({
        name: 'science fiction',
        work_count: workCount,
        works: Array.from({ length: count }, (_, i) => ({
          key: `/works/OL${i + 1}W`,
          title: `Work ${i + 1}`,
          authors: [{ name: 'Someone' }],
          edition_count: 1,
        })),
      }),
      { status: 200 },
    );
  }

  beforeEach(() => {
    initOpenLibraryService();
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unmocked fetch'));
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    ['the default offset', undefined, 2, 0],
    ['a mid-list offset', 5, 2, 5],
    ['an offset past the end', 100_000, 0, 100_000],
  ])('echoes %s on both surfaces', async (_label, offset, returned, expected) => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(subjectPage(21208, returned));

    const result = await runToolContract(openlibraryGetSubject, {
      subject: 'Science Fiction',
      limit: 2,
      ...(offset === undefined ? {} : { offset }),
    });

    expect(result.isError).toBeFalsy();
    const structured = openlibraryGetSubject.output.parse(result.structuredContent);
    expect(structured.offset).toBe(expected);
    expect(structured.works).toHaveLength(returned);
    expect(contentText(result)).toContain(
      `**Key:** science_fiction | **Total works:** 21208 | **Offset:** ${expected} | **Returned:** ${returned}`,
    );
  });

  // An unknown subject takes the handler's separate work_count === 0 return.
  it('echoes the offset on the empty-subject path', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(subjectPage(0, 0));

    const result = await runToolContract(openlibraryGetSubject, {
      subject: 'zzznotasubject',
      offset: 24,
    });

    expect(result.isError).toBeFalsy();
    const structured = openlibraryGetSubject.output.parse(result.structuredContent);
    expect(structured.offset).toBe(24);
    expect(structured.work_count).toBe(0);
    expect(contentText(result)).toContain('**Total works:** 0 | **Offset:** 24 | **Returned:** 0');
    expect((result.structuredContent as { notice?: string }).notice).toContain('zzznotasubject');
  });
});

describe('openlibraryGetSubject — past-end pages', () => {
  /** A `subjects/{key}.json` page carrying `count` of `workCount` works. */
  function subjectPage(name: string, workCount: number, count: number): Response {
    return new Response(
      JSON.stringify({
        name,
        subject_type: 'subject',
        work_count: workCount,
        works: Array.from({ length: count }, (_, i) => ({
          key: `/works/OL${i + 1}W`,
          title: `Work ${i + 1}`,
          authors: [{ name: 'Someone' }],
          edition_count: 1,
        })),
      }),
      { status: 200 },
    );
  }

  beforeEach(() => {
    initOpenLibraryService();
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unmocked fetch'));
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    ['at the total', 21276],
    ['far past the total', 5_000_000],
  ])('discloses an offset %s on both surfaces', async (_label, offset) => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(subjectPage('Science fiction', 21276, 0));

    const result = await runToolContract(openlibraryGetSubject, {
      subject: 'science fiction',
      offset,
    });

    expect(result.isError).toBeFalsy();
    const notice = `Offset ${offset} is past the end of the result set — 21276 works carry the subject "Science fiction", so the last offset that returns a result is 21275. Retry with a lower offset.`;
    expect(result.structuredContent).toMatchObject({
      work_count: 21276,
      offset,
      works: [],
      subject_type: 'subject',
      notice,
    });
    expect(contentText(result)).toContain(notice);
  });

  it('adds no notice to the page holding the last work', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(subjectPage('Science fiction', 21276, 1));

    const result = await runToolContract(openlibraryGetSubject, {
      subject: 'science fiction',
      offset: 21275,
    });

    expect(result.structuredContent).not.toHaveProperty('notice');
    expect(contentText(result)).not.toContain('past the end');
  });

  it('escapes the subject name and composes the clamp after the past-end notice', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(subjectPage('*Sci* fi', 40, 0));

    const result = await runToolContract(openlibraryGetSubject, {
      subject: 'sci fi',
      limit: 1001,
      offset: 40,
    });

    expect((result.structuredContent as { notice?: string }).notice).toBe(
      'Offset 40 is past the end of the result set — 40 works carry the subject "\\*Sci\\* fi", so the last offset that returns a result is 39. Retry with a lower offset. Requested limit 1001; applied limit 1000.',
    );
    expect(String(fetchSpy.mock.calls[0]?.[0])).toContain('limit=1000&offset=40');
  });
});
