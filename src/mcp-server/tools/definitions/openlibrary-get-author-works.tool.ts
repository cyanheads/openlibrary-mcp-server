/**
 * @fileoverview List works by an author.
 * @module mcp-server/tools/definitions/openlibrary-get-author-works.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import { appendRecordMetadata, recordMetadata } from '@/mcp-server/record-metadata.js';
import {
  applyPaginationLimit,
  composeNotices,
  PAGE_CEILING,
  paginationLimit,
  paginationLimitNotice,
} from '@/mcp-server/tools/limit-policy.js';
import {
  AUTHOR_ID_RECOVERY,
  getOpenLibraryService,
  requestedAuthorId,
} from '@/services/open-library/open-library-service.js';

export const openlibraryGetAuthorWorks = tool('openlibrary_get_author_works', {
  title: 'Get Author Works',
  description:
    'List works by an author. Returns titles, cover IDs, and work OLIDs for drilling into editions or details. For the author\'s works ranked by edition count, call openlibrary_search_books with query "author_key:<author_id>" and sort "editions". Use openlibrary_get_author for author bio and details, or openlibrary_get_editions to explore specific printings.',
  annotations: { readOnlyHint: true, openWorldHint: true },
  input: z.object({
    author_id: z
      .string()
      .describe(
        'Open Library Author ID in any case (e.g., OL24638A), optionally with an "/authors/" prefix and a trailing slash. For names, use openlibrary_search_authors.',
      ),
    limit: paginationLimit(20).describe(
      `Max works to return; values above ${PAGE_CEILING} apply ${PAGE_CEILING} when limit clamping is enabled.`,
    ),
    offset: z.number().int().min(0).default(0).describe('Zero-based offset for pagination.'),
  }),
  output: z.object({
    total: z
      .number()
      .describe(
        'Total works Open Library reports for this author; the count can exceed the works it serves.',
      ),
    offset: z
      .number()
      .describe(
        'Zero-based offset of the first returned result — echoes the requested offset, so an empty page still records the offset that produced it.',
      ),
    author_id: z.string().describe('Open Library Author ID.'),
    works: z
      .array(
        z
          .object({
            work_id: z
              .string()
              .describe(
                'Open Library Work ID (OL…W). Use for openlibrary_get_work or openlibrary_get_editions.',
              ),
            title: z.string().describe('Work title.'),
            ...recordMetadata.shape,
            first_publish_date: z
              .string()
              .optional()
              .describe('First publication date string. Absent when not recorded.'),
            cover_ids: z
              .array(z.number())
              .describe('Numeric cover IDs for openlibrary_get_cover_url.'),
          })
          .describe('A work by this author.'),
      )
      .describe('Works by this author, up to limit.'),
  }),
  enrichment: {
    totalCount: z
      .number()
      .optional()
      .describe(
        'Total works Open Library reports for this author across all pages; the count can exceed the works it serves.',
      ),
    notice: z
      .string()
      .optional()
      .describe(
        'Guidance for an empty page past the last served work, a requested limit above the page ceiling, or a merged author ID.',
      ),
  },
  errors: [
    {
      reason: 'invalid_author_id',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The supplied author_id is a name, another record type, or a malformed author ID.',
      recovery: AUTHOR_ID_RECOVERY,
      thrownBy: 'service',
    },
    {
      reason: 'not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'The author ID is empty or resolves to no author, including after a redirect.',
      recovery:
        'Verify the OLID format (e.g., "OL24638A") or use openlibrary_search_authors to find the correct ID.',
    },
  ],

  async handler(input, ctx) {
    ctx.log.info('Fetching author works', { author_id: input.author_id, limit: input.limit });
    const svc = getOpenLibraryService();
    const limit = applyPaginationLimit(
      input.limit,
      PAGE_CEILING,
      'openlibrary_get_author_works',
      ctx,
    );
    const result = await svc.getAuthorWorks(input.author_id, limit, input.offset, ctx);
    if (!result) {
      throw ctx.fail('not_found', `Author ${input.author_id} not found on Open Library.`);
    }
    ctx.enrich.total(result.total);
    // Open Library keeps a merged author reachable under its old ID, so the works
    // can come back under a different one than was asked for. `format()` is handed
    // only the result and never sees the request, so the substitution is disclosed
    // here or not at all — and only when the IDs actually differ, since an
    // unconditional call would render an empty notice on every ordinary lookup.
    const requested = requestedAuthorId(input.author_id);
    const notice = composeNotices(
      // Open Library can report a `size` above the rows it serves (OL31353A: 271
      // reported, 270 served), so no exact last offset is claimed, and an empty
      // page below the reported total is disclosed the same way.
      result.total > 0 && result.works.length === 0
        ? `Offset ${input.offset} is past the end of the result set — ${result.total} works are listed for ${escapeMarkdownInline(result.author_id)}, though Open Library's count can include works it no longer serves, so the list can end before ${result.total}. Retry with a lower offset.`
        : undefined,
      // The reported total can run past the rows served, so a short page is the last one.
      paginationLimitNotice(
        input.limit,
        limit,
        input.offset,
        result.works.length,
        result.works.length < limit ? input.offset + result.works.length : result.total,
      ),
      result.author_id !== requested
        ? `${requested} is a merged record; these are the works of ${result.author_id}. Use ${result.author_id} for further lookups.`
        : undefined,
    );
    if (notice) ctx.enrich.notice(notice);
    // Open Library neither clamps nor reports the offset, so the requested one is the applied one.
    return { ...result, offset: input.offset };
  },

  format: (result) => {
    const lines: string[] = [];
    lines.push(
      `**Author ID:** ${escapeMarkdownInline(result.author_id)} | **Total works:** ${result.total} | **Offset:** ${result.offset} | **Returned:** ${result.works.length}`,
    );

    for (const work of result.works) {
      lines.push('');
      lines.push('### Work');
      lines.push(`**Title:** ${escapeMarkdownInline(work.title)}`);
      lines.push(`**Work ID:** ${escapeMarkdownInline(work.work_id)}`);
      appendRecordMetadata(lines, work);
      if (work.first_publish_date !== undefined)
        lines.push(`**First published:** ${escapeMarkdownInline(work.first_publish_date)}`);
      lines.push(`**Cover IDs:** ${work.cover_ids.length ? work.cover_ids.join(', ') : '[]'}`);
    }

    return [{ type: 'text', text: lines.join('\n') }];
  },
});
