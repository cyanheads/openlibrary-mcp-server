/**
 * @fileoverview Search Open Library authors by name.
 * @module mcp-server/tools/definitions/openlibrary-search-authors.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import {
  AUTHOR_SEARCH_PAGE_CEILING,
  applyPaginationLimit,
  composeNotices,
  emptyPageNotice,
  paginationLimit,
  paginationLimitNotice,
} from '@/mcp-server/tools/limit-policy.js';
import { getOpenLibraryService } from '@/services/open-library/open-library-service.js';
import { isBlank } from '@/services/open-library/search-criteria.js';

export const openlibrarySearchAuthors = tool('openlibrary_search_authors', {
  title: 'Search Authors',
  description:
    'Search Open Library authors by name. Returns Open Library Author IDs, names, birth/death dates, top works, and subject associations. Use author IDs for openlibrary_get_author (bio, remote IDs) or openlibrary_get_author_works (list of works).',
  annotations: { readOnlyHint: true, openWorldHint: true },
  input: z.object({
    query: z.string().describe('Author name search query. Partial names and alternate names work.'),
    limit: paginationLimit(10).describe(
      `Max results to return; values above ${AUTHOR_SEARCH_PAGE_CEILING} apply ${AUTHOR_SEARCH_PAGE_CEILING} when limit clamping is enabled.`,
    ),
    offset: z.number().int().min(0).default(0).describe('Zero-based offset for pagination.'),
  }),
  output: z.object({
    total: z.number().describe('Total matching authors across all pages.'),
    offset: z
      .number()
      .describe(
        'Zero-based offset of the first returned result — echoes the requested offset, so an empty page still records the offset that produced it.',
      ),
    authors: z
      .array(
        z
          .object({
            author_id: z.string().describe('Open Library Author ID (OL…A).'),
            name: z.string().describe('Primary author name.'),
            alternate_names: z.array(z.string()).describe('Alternate or transliterated names.'),
            birth_date: z
              .string()
              .optional()
              .describe('Birth date string. Absent when not recorded.'),
            death_date: z
              .string()
              .optional()
              .describe('Death date string. Absent when not recorded.'),
            top_work: z
              .string()
              .optional()
              .describe("Title of the author's most popular work. Absent when unavailable."),
            work_count: z
              .number()
              .describe(
                'Number of works credited to this author in the search index. The bibliography can list additional works even when this is zero.',
              ),
            top_subjects: z
              .array(z.string())
              .describe("Most common subject tags across the author's works."),
            ratings_average: z
              .number()
              .min(1)
              .max(5)
              .optional()
              .describe(
                "Average community rating (1–5) across the author's indexed works. Absent when unrated or unavailable.",
              ),
            ratings_count: z
              .int()
              .nonnegative()
              .optional()
              .describe(
                "Number of community ratings across the author's indexed works. Zero means unrated. Absent when unknown.",
              ),
          })
          .describe('A matching author record.'),
      )
      .describe('Matching authors, up to limit.'),
  }),

  errors: [
    {
      reason: 'incomplete_author_search',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'Open Library returned an incomplete author search page or an invalid indexed work count.',
      recovery: 'Retry the author search later to obtain complete indexed counts.',
      retryable: true,
      thrownBy: 'service',
    },
    {
      reason: 'no_search_criteria',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The query is empty or whitespace-only, so there is no name to search for.',
      recovery: 'Supply a non-blank query naming the author to find, such as tolkien or "Le Guin".',
    },
  ],

  /** Agent-facing context: total count disclosure and empty-result notice. */
  enrichment: {
    totalCount: z
      .number()
      .optional()
      .describe(
        'Total matching authors across all pages — the upstream match count, reported even when this page is empty because offset ran past the end.',
      ),
    notice: z
      .string()
      .optional()
      .describe(
        'Guidance for an empty page, a reduced limit or an author with zero indexed works. Absent when none applies.',
      ),
  },

  async handler(input, ctx) {
    if (isBlank(input.query)) {
      throw ctx.fail('no_search_criteria', 'The author search query is empty or whitespace-only.');
    }
    ctx.log.info('Searching authors', { query: input.query, limit: input.limit });
    const svc = getOpenLibraryService();
    const limit = applyPaginationLimit(
      input.limit,
      AUTHOR_SEARCH_PAGE_CEILING,
      'openlibrary_search_authors',
      ctx,
    );
    const result = await svc.searchAuthors(input.query, limit, input.offset, ctx);
    const limitNotice = paginationLimitNotice(
      input.limit,
      limit,
      input.offset,
      result.authors.length,
      result.total,
    );

    // Always the upstream match count, including on an empty page: an over-paged
    // request matched authors, and reporting 0 would misdirect the correction.
    ctx.enrich.total(result.total);

    let pageNotice: string | undefined;
    if (result.authors.length === 0) {
      const query = escapeMarkdownInline(input.query);
      pageNotice =
        result.total > 0
          ? emptyPageNotice(
              input.offset,
              result.total,
              `${result.total} authors matched "${query}"`,
              'the query itself matched',
            )
          : `No authors matched "${query}". Try a partial name, check spelling, or use an alternate name form.`;
    } else if (result.authors.some((author) => author.work_count === 0)) {
      pageNotice =
        'For authors with zero indexed works, check openlibrary_get_author_works before concluding the bibliography is empty.';
    }
    const notice = composeNotices(limitNotice, pageNotice);
    if (notice) ctx.enrich.notice(notice);

    return { ...result, offset: input.offset };
  },

  format: (result) => {
    const lines: string[] = [];
    lines.push(
      `**Total:** ${result.total} | **Offset:** ${result.offset} | **Returned:** ${result.authors.length}`,
    );

    for (const author of result.authors) {
      lines.push('');
      lines.push('## Author');
      lines.push(`**Name:** ${escapeMarkdownInline(author.name)}`);
      lines.push(`**Author ID:** ${escapeMarkdownInline(author.author_id)}`);
      const meta: string[] = [];
      if (author.birth_date !== undefined)
        meta.push(`Born: ${escapeMarkdownInline(author.birth_date)}`);
      if (author.death_date !== undefined)
        meta.push(`Died: ${escapeMarkdownInline(author.death_date)}`);
      meta.push(`Indexed works: ${author.work_count}`);
      if (author.ratings_average !== undefined) meta.push(`Rating: ${author.ratings_average}`);
      if (author.ratings_count !== undefined) meta.push(`Ratings: ${author.ratings_count}`);
      lines.push(meta.join(' | '));
      if (author.top_work !== undefined)
        lines.push(`**Top work:** ${escapeMarkdownInline(author.top_work)}`);
      lines.push(
        `**Alternate names:** ${author.alternate_names.length ? author.alternate_names.map(escapeMarkdownInline).join(', ') : '[]'}`,
      );
      lines.push(
        `**Top subjects:** ${author.top_subjects.length ? author.top_subjects.map(escapeMarkdownInline).join(', ') : '[]'}`,
      );
    }

    return [{ type: 'text', text: lines.join('\n') }];
  },
});
