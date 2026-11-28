/**
 * @fileoverview Tests for the openlibrary_get_edition tool.
 * @module tests/tools/openlibrary-get-edition.tool.test
 */

import { tool, type z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, getEnrichment, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { openlibraryGetEdition } from '@/mcp-server/tools/definitions/openlibrary-get-edition.tool.js';
import {
  getOpenLibraryService,
  initOpenLibraryService,
} from '@/services/open-library/open-library-service.js';

const FULL_EDITION = {
  identifier: 'OL7353617M',
  edition_id: 'OL7353617M',
  title: 'The Great Gatsby',
  authors: [{ name: 'F. Scott Fitzgerald', author_id: 'OL24638A', source: 'edition' as const }],
  publish_date: '1953',
  publishers: ['Scribner'],
  language: 'eng',
  isbn_10: ['0743273567'],
  isbn_13: ['9780743273565'],
  oclc: ['36863723'],
  /** Control number and call number are deliberately distinct — see issue #16. */
  lccn: ['00027665'],
  lc_classifications: ['PS3511.I9 G7 1953'],
  page_count: 180,
  description: 'A novel about the Roaring Twenties.',
  cover_ids: [9255566],
  work_id: 'OL45804W',
  ebook_url: 'https://archive.org/details/greatgatsby00fitz',
};

const SECOND_EDITION = {
  ...FULL_EDITION,
  identifier: 'OL22855101M',
  edition_id: 'OL22855101M',
  title: 'Concorde',
  isbn_13: ['9782952690607'],
};

/** A batch whose author enrichment completed. */
const NO_GAPS = { failed: [], skipped: [] };

describe('openlibraryGetEdition', () => {
  beforeEach(() => {
    initOpenLibraryService();
  });

  it('resolves every identifier in the batch, in request order', async () => {
    const ctx = createMockContext({ errors: openlibraryGetEdition.errors });
    const spy = vi
      .spyOn(getOpenLibraryService(), 'getEditionsByIdentifiers')
      .mockResolvedValueOnce({
        editions: [FULL_EDITION, SECOND_EDITION],
        unresolved: [],
        authorGaps: NO_GAPS,
      });

    const input = openlibraryGetEdition.input.parse({
      identifiers: ['9780743273565', '9782952690607'],
      id_type: 'isbn',
    });
    const result = await openlibraryGetEdition.handler(input, ctx);

    expect(spy).toHaveBeenCalledWith(['9780743273565', '9782952690607'], 'isbn', ctx);
    expect(result.editions.map((e) => e.edition_id)).toEqual(['OL7353617M', 'OL22855101M']);
    expect(result.unresolved).toEqual([]);
  });

  it('returns the resolved editions and reports the misses when the batch is partial', async () => {
    const ctx = createMockContext({ errors: openlibraryGetEdition.errors });
    vi.spyOn(getOpenLibraryService(), 'getEditionsByIdentifiers').mockResolvedValueOnce({
      editions: [FULL_EDITION],
      unresolved: ['OL99999999M'],
      authorGaps: NO_GAPS,
    });

    const input = openlibraryGetEdition.input.parse({
      identifiers: ['OL7353617M', 'OL99999999M', 'not-an-olid'],
      id_type: 'olid',
    });
    const result = await openlibraryGetEdition.handler(input, ctx);

    expect(result.editions).toHaveLength(1);
    expect(result.unresolved).toEqual([
      { identifier: 'not-an-olid', reason: 'invalid_identifier' },
      { identifier: 'OL99999999M', reason: 'not_found' },
    ]);
  });

  it('never sends a malformed identifier upstream', async () => {
    const ctx = createMockContext({ errors: openlibraryGetEdition.errors });
    const spy = vi
      .spyOn(getOpenLibraryService(), 'getEditionsByIdentifiers')
      .mockResolvedValueOnce({ editions: [FULL_EDITION], unresolved: [], authorGaps: NO_GAPS });

    const input = openlibraryGetEdition.input.parse({
      identifiers: ['9780743273565', 'notanisbn'],
      id_type: 'isbn',
    });
    await openlibraryGetEdition.handler(input, ctx);

    expect(spy).toHaveBeenCalledWith(['9780743273565'], 'isbn', ctx);
  });

  it('throws not_found when nothing in the batch resolved', async () => {
    const ctx = createMockContext({ errors: openlibraryGetEdition.errors });
    vi.spyOn(getOpenLibraryService(), 'getEditionsByIdentifiers').mockResolvedValueOnce({
      editions: [],
      unresolved: ['OL99999998M', 'OL99999999M'],
      authorGaps: NO_GAPS,
    });

    const input = openlibraryGetEdition.input.parse({
      identifiers: ['OL99999998M', 'OL99999999M'],
      id_type: 'olid',
    });
    await expect(openlibraryGetEdition.handler(input, ctx)).rejects.toMatchObject({
      code: JsonRpcErrorCode.NotFound,
      data: { reason: 'not_found' },
    });
  });

  // A batch of nothing but malformed values never reached upstream, so reporting
  // it as not-found would point the caller at the wrong correction.
  it('fails as invalid_identifier — not not_found — when every identifier is malformed', async () => {
    const spy = vi.spyOn(getOpenLibraryService(), 'getEditionsByIdentifiers');

    const result = await runToolContract(openlibraryGetEdition, {
      identifiers: ['notanisbn', '12345'],
      id_type: 'isbn',
    });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: {
        code: JsonRpcErrorCode.ValidationError,
        data: {
          reason: 'invalid_identifier',
          recovery: {
            hint: openlibraryGetEdition.errors!.find((e) => e.reason === 'invalid_identifier')!
              .recovery,
          },
        },
      },
    });
    expect(spy).not.toHaveBeenCalled();
  });

  it('delivers the declared not_found recovery hint on the wire', async () => {
    vi.spyOn(getOpenLibraryService(), 'getEditionsByIdentifiers').mockResolvedValueOnce({
      editions: [],
      unresolved: ['OL99999999M'],
      authorGaps: NO_GAPS,
    });

    const result = await runToolContract(openlibraryGetEdition, {
      identifiers: ['OL99999999M'],
      id_type: 'olid',
    });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: {
        data: {
          recovery: {
            hint: openlibraryGetEdition.errors!.find((e) => e.reason === 'not_found')!.recovery,
          },
        },
      },
    });
  });

  // Open Library answers a failure of its batch lookup with the same empty body as a batch that
  // matched nothing, and imports a missed ISBN for a later request, so a miss earns one retry.
  it('tells an all-miss batch to retry once before treating its identifiers as absent', async () => {
    vi.spyOn(getOpenLibraryService(), 'getEditionsByIdentifiers').mockResolvedValueOnce({
      editions: [],
      unresolved: ['9780553103540'],
      authorGaps: NO_GAPS,
    });

    const result = await runToolContract(openlibraryGetEdition, {
      identifiers: ['9780553103540'],
      id_type: 'isbn',
    });
    const clause = 'Retry the call once before treating the identifiers as absent';
    expect(result.structuredContent).toMatchObject({
      error: { data: { reason: 'not_found', recovery: { hint: expect.stringContaining(clause) } } },
    });
    const text = JSON.stringify(result.content);
    expect(text).toContain(clause);
    expect(text).toContain('batch lookup');
    expect(text).toContain('imported');
    expect(text).toContain('verify the identifier values');
  });

  // ─── Author enrichment notice ──────────────────────────────────────────────

  it('names the failed and the skipped editions in one notice, keeping the editions', async () => {
    const ctx = createMockContext({ errors: openlibraryGetEdition.errors });
    vi.spyOn(getOpenLibraryService(), 'getEditionsByIdentifiers').mockResolvedValueOnce({
      editions: [FULL_EDITION, SECOND_EDITION],
      unresolved: [],
      authorGaps: { failed: ['OL7353617M'], skipped: ['OL22855101M', 'OL1M'] },
    });

    const input = openlibraryGetEdition.input.parse({
      identifiers: ['OL7353617M', 'OL22855101M', 'OL1M'],
      id_type: 'olid',
    });
    const result = await openlibraryGetEdition.handler(input, ctx);

    expect(result.editions).toHaveLength(2);
    const notice = getEnrichment(ctx).notice as string;
    expect(notice).toContain('failed for 1 edition (OL7353617M)');
    expect(notice).toContain('skipped for 2 editions (OL22855101M, OL1M)');
    expect(notice).toContain('author ID');
  });

  // The notice names edition IDs, so its retry must say how to send them: an ISBN
  // batch resubmitting those IDs under its own id_type gets invalid_identifier.
  it('makes the author-gap retry one executable call for a non-OLID batch', async () => {
    const svc = getOpenLibraryService();
    const ctx = createMockContext({ errors: openlibraryGetEdition.errors });
    vi.spyOn(svc, 'getEditionsByIdentifiers').mockResolvedValueOnce({
      editions: [
        { ...FULL_EDITION, identifier: '9780743273565' },
        { ...SECOND_EDITION, identifier: '9782952690607' },
      ],
      unresolved: [],
      authorGaps: { failed: ['OL7353617M'], skipped: ['OL22855101M'] },
    });
    await openlibraryGetEdition.handler(
      openlibraryGetEdition.input.parse({
        identifiers: ['9780743273565', '9782952690607'],
        id_type: 'isbn',
      }),
      ctx,
    );
    const notice = getEnrichment(ctx).notice as string;
    expect(notice).toContain(
      'Call again later with id_type "olid" and just those edition IDs to fill in the authors.',
    );

    // Following it: the edition IDs the notice names, under id_type "olid", all reach upstream.
    const named = [...notice.matchAll(/\bOL\d+M\b/g)].map((match) => match[0]);
    expect(named).toEqual(['OL7353617M', 'OL22855101M']);
    const retry = vi.spyOn(svc, 'getEditionsByIdentifiers').mockResolvedValueOnce({
      editions: [FULL_EDITION, SECOND_EDITION],
      unresolved: [],
      authorGaps: NO_GAPS,
    });
    const retryCtx = createMockContext({ errors: openlibraryGetEdition.errors });
    const retried = await openlibraryGetEdition.handler(
      openlibraryGetEdition.input.parse({ identifiers: named, id_type: 'olid' }),
      retryCtx,
    );
    expect(retry).toHaveBeenLastCalledWith(named, 'olid', retryCtx);
    expect(retried.unresolved).toEqual([]);
  });

  it('names only the failure when nothing was skipped', async () => {
    const ctx = createMockContext({ errors: openlibraryGetEdition.errors });
    vi.spyOn(getOpenLibraryService(), 'getEditionsByIdentifiers').mockResolvedValueOnce({
      editions: [FULL_EDITION],
      unresolved: [],
      authorGaps: { failed: ['OL7353617M'], skipped: [] },
    });

    const input = openlibraryGetEdition.input.parse({
      identifiers: ['OL7353617M'],
      id_type: 'olid',
    });
    await openlibraryGetEdition.handler(input, ctx);

    const notice = getEnrichment(ctx).notice as string;
    expect(notice).toContain('failed for 1 edition (OL7353617M)');
    expect(notice).not.toContain('skipped');
  });

  it('adds no notice when enrichment completed', async () => {
    const ctx = createMockContext({ errors: openlibraryGetEdition.errors });
    vi.spyOn(getOpenLibraryService(), 'getEditionsByIdentifiers').mockResolvedValueOnce({
      editions: [FULL_EDITION],
      unresolved: [],
      authorGaps: NO_GAPS,
    });

    const input = openlibraryGetEdition.input.parse({
      identifiers: ['OL7353617M'],
      id_type: 'olid',
    });
    await openlibraryGetEdition.handler(input, ctx);

    expect(getEnrichment(ctx)).not.toHaveProperty('notice');
  });

  // ─── Batch size ─────────────────────────────────────────────────────────────

  it('accepts a batch at the cap', async () => {
    const identifiers = Array.from({ length: 50 }, (_, i) => `OL${7353617 + i}M`);
    const ctx = createMockContext({ errors: openlibraryGetEdition.errors });
    const spy = vi
      .spyOn(getOpenLibraryService(), 'getEditionsByIdentifiers')
      .mockResolvedValueOnce({
        editions: identifiers.map((id) => ({ ...FULL_EDITION, identifier: id, edition_id: id })),
        unresolved: [],
        authorGaps: NO_GAPS,
      });

    const input = openlibraryGetEdition.input.parse({ identifiers, id_type: 'olid' });
    const result = await openlibraryGetEdition.handler(input, ctx);

    expect(spy.mock.calls[0]?.[0]).toHaveLength(50);
    expect(result.editions).toHaveLength(50);
  });

  it('rejects a batch past the raw input ceiling at the schema', () => {
    const identifiers = Array.from({ length: 1001 }, (_, i) => `OL${7353617 + i}M`);
    expect(() => openlibraryGetEdition.input.parse({ identifiers, id_type: 'olid' })).toThrow();
  });

  it('rejects an empty identifiers array at the schema', () => {
    expect(() => openlibraryGetEdition.input.parse({ identifiers: [], id_type: 'isbn' })).toThrow();
  });

  // ─── Argument aliases ───────────────────────────────────────────────────────

  it.each(['id', 'id_value'])(
    'answers a single identifier sent as %s exactly as it answers identifiers',
    async (alias) => {
      const spy = vi.spyOn(getOpenLibraryService(), 'getEditionsByIdentifiers').mockResolvedValue({
        editions: [{ ...FULL_EDITION, identifier: '978-0553103540' }],
        unresolved: [],
        authorGaps: NO_GAPS,
      });

      // The call as a client sends it: the alias stands where the schema names identifiers.
      const sent: Record<string, unknown> = { [alias]: '978-0553103540', id_type: 'isbn' };
      const aliased = await runToolContract(
        openlibraryGetEdition,
        sent as unknown as z.input<typeof openlibraryGetEdition.input>,
      );
      const canonical = await runToolContract(openlibraryGetEdition, {
        identifiers: ['978-0553103540'],
        id_type: 'isbn',
      });

      expect(aliased.isError).toBeFalsy();
      expect(spy.mock.calls.map(([identifiers, idType]) => [identifiers, idType])).toEqual([
        [['978-0553103540'], 'isbn'],
        [['978-0553103540'], 'isbn'],
      ]);
      expect(aliased.structuredContent).toEqual(canonical.structuredContent);
      expect(aliased.content).toEqual(canonical.content);
    },
  );

  it('advertises the same inputSchema it would without the aliases', () => {
    const { inputAliases, ...withoutAliases } = openlibraryGetEdition;
    expect(inputAliases).toEqual({ id: 'identifiers', id_value: 'identifiers' });
    const twin = tool(openlibraryGetEdition.name, withoutAliases);
    /** The projection the MCP SDK builds a `tools/list` entry's inputSchema from. */
    const listed = (definition: typeof twin) =>
      JSON.stringify(definition.input['~standard'].jsonSchema.input({ target: 'draft-2020-12' }));
    expect(listed(openlibraryGetEdition)).toBe(listed(twin));
    const schema = JSON.parse(listed(openlibraryGetEdition)) as {
      properties: Record<string, unknown>;
      required: string[];
    };
    expect(Object.keys(schema.properties)).toEqual(['identifiers', 'id_type']);
    expect(schema.required).toEqual(['identifiers', 'id_type']);
  });

  it.each([
    [{ id: '9780553103540' }, 'id is an alias of identifiers; send one of them, not both.'],
    [{ id: '9780553103540', id_value: '9780553103540' }, 'send only one of them.'],
  ])('rejects %j sent beside identifiers, naming the alias', async (aliases, sentence) => {
    const spy = vi.spyOn(getOpenLibraryService(), 'getEditionsByIdentifiers');
    const result = await runToolContract(openlibraryGetEdition, {
      ...aliases,
      identifiers: ['9780553103540'],
      id_type: 'isbn',
    });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: {
        code: JsonRpcErrorCode.InvalidParams,
        data: { recovery: { hint: expect.stringContaining(sentence) } },
      },
    });
    expect(JSON.stringify(result.content)).toContain(sentence);
    expect(spy).not.toHaveBeenCalled();
  });

  // ─── format() ───────────────────────────────────────────────────────────────

  it('formats edition with all fields', () => {
    const blocks = openlibraryGetEdition.format!({
      editions: [FULL_EDITION],
      unresolved: [],
      unprocessed: [],
    });
    const text = (blocks[0] as { text: string }).text;
    expect(text).toContain('OL7353617M');
    expect(text).toContain('The Great Gatsby');
    expect(text).toContain('F. Scott Fitzgerald');
    expect(text).toContain('OL24638A');
    expect(text).toContain('9780743273565');
    expect(text).toContain('OL45804W');
    expect(text).toContain('https://archive.org/details/greatgatsby00fitz');
  });

  it('renders every edition in a multi-result batch, not just the first', () => {
    const text = (
      openlibraryGetEdition.format!({
        editions: [FULL_EDITION, SECOND_EDITION],
        unresolved: [],
        unprocessed: [],
      })[0] as { text: string }
    ).text;
    expect(text).toContain('The Great Gatsby');
    expect(text).toContain('Concorde');
    expect(text).toContain('OL22855101M');
    expect(text).toContain('## The Great Gatsby\n**Identifier:** OL7353617M\n');
    expect(text).toContain('## Concorde\n**Identifier:** OL22855101M\n');
  });

  it('renders unresolved identifiers with their reason so a miss is visible in text', () => {
    const text = (
      openlibraryGetEdition.format!({
        editions: [FULL_EDITION],
        unprocessed: [],
        unresolved: [
          { identifier: 'OL99999999M', reason: 'not_found' },
          { identifier: 'nope', reason: 'invalid_identifier' },
        ],
      })[0] as { text: string }
    ).text;
    expect(text).toContain('OL99999999M — not_found');
    expect(text).toContain('nope — invalid_identifier');
  });

  it('renders the control number and the call number as separate, differently-labelled fields', () => {
    const text = (
      openlibraryGetEdition.format!({
        editions: [FULL_EDITION],
        unresolved: [],
        unprocessed: [],
      })[0] as {
        text: string;
      }
    ).text;
    expect(text).toContain('**LCCN:** 00027665');
    expect(text).toContain('**LC call number:** PS3511.I9 G7 1953');
    // The call number must never be presented as the lookupable identifier.
    expect(text).not.toContain('**LCCN:** PS3511.I9 G7 1953');
  });

  it('labels work-level attribution rather than presenting it as edition data', () => {
    const workSourced = {
      ...FULL_EDITION,
      authors: [{ name: 'George Orwell', author_id: 'OL273387A', source: 'work' as const }],
    };
    const text = (
      openlibraryGetEdition.format!({
        editions: [workSourced],
        unresolved: [],
        unprocessed: [],
      })[0] as {
        text: string;
      }
    ).text;
    expect(text).toContain('George Orwell');
    expect(text).toContain('from parent work');
    // Must not be rendered under the edition-level attribution heading.
    expect(text).not.toContain('**Authors (recorded on this edition):**');
  });

  it('formats sparse edition (no optional fields)', () => {
    const sparse = {
      identifier: 'OL1M',
      edition_id: 'OL1M',
      title: 'Sparse Edition',
      authors: [],
      publishers: [],
      isbn_10: [],
      isbn_13: [],
      oclc: [],
      lccn: [],
      lc_classifications: [],
      cover_ids: [],
    };
    const text = (
      openlibraryGetEdition.format!({ editions: [sparse], unresolved: [], unprocessed: [] })[0] as {
        text: string;
      }
    ).text;
    expect(text).toContain('OL1M');
  });
});
