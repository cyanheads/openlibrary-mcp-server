/**
 * @fileoverview Fetch author detail by Open Library Author ID.
 * @module mcp-server/tools/definitions/openlibrary-get-author.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import { appendRecordMetadata, recordMetadata } from '@/mcp-server/record-metadata.js';
import {
  AUTHOR_ID_RECOVERY,
  getOpenLibraryService,
  requestedAuthorId,
} from '@/services/open-library/open-library-service.js';

export const openlibraryGetAuthor = tool('openlibrary_get_author', {
  title: 'Get Author',
  description:
    'Fetch author detail by Open Library Author ID (OL…A). Returns bio, birth/death dates, photo IDs, and linked identifiers from Wikidata, VIAF, ISNI, Goodreads, and LibraryThing. Use openlibrary_search_authors to find an author ID first.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    author_id: z
      .string()
      .describe(
        'Open Library Author ID in any case (e.g., OL24638A), optionally with an "/authors/" prefix and a trailing slash. For names, use openlibrary_search_authors.',
      ),
  }),
  output: z.object({
    ...recordMetadata.shape,
    author_id: z.string().describe('Canonical Open Library Author ID (OL…A).'),
    name: z.string().describe('Primary author name.'),
    personal_name: z
      .string()
      .optional()
      .describe('Personal or given name. Absent when not recorded.'),
    fuller_name: z
      .string()
      .optional()
      .describe('Full name including middle names. Absent when not recorded.'),
    bio: z.string().optional().describe('Author biography. Absent when not provided.'),
    birth_date: z.string().optional().describe('Birth date string. Absent when not recorded.'),
    death_date: z.string().optional().describe('Death date string. Absent when not recorded.'),
    photo_ids: z
      .array(z.number())
      .describe(
        'Numeric photo IDs. Pass to openlibrary_get_cover_url with target "author" and id_type "id".',
      ),
    remote_ids: z
      .object({
        wikidata: z.string().optional().describe('Wikidata entity ID (e.g., Q12345).'),
        viaf: z.string().optional().describe('VIAF identifier.'),
        isni: z.string().optional().describe('ISNI identifier.'),
        goodreads: z.string().optional().describe('Goodreads author ID.'),
        librarything: z.string().optional().describe('LibraryThing author identifier.'),
      })
      .describe('Remote identifiers for cross-referencing with other databases.'),
  }),
  enrichment: {
    notice: z
      .string()
      .optional()
      .describe('Set when the requested author ID was merged into a different canonical ID.'),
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
    ctx.log.info('Fetching author', { author_id: input.author_id });
    const svc = getOpenLibraryService();
    const result = await svc.getAuthor(input.author_id, ctx);
    if (!result) {
      throw ctx.fail('not_found', `Author ${input.author_id} not found on Open Library.`);
    }
    // A merged author stays reachable under its old ID, so the record returned can
    // be a different author's than was asked for. `format()` never sees the input,
    // so the substitution is disclosed here — and only on an actual difference, or
    // every ordinary lookup would carry an empty notice.
    const requested = requestedAuthorId(input.author_id);
    if (result.author_id !== requested) {
      ctx.enrich.notice(
        `${requested} is a merged record; this is the canonical author ${result.author_id}. Use ${result.author_id} for further lookups.`,
      );
    }
    return result;
  },

  format: (result) => {
    const literal = (value: string) => (value === '' ? '""' : escapeMarkdownInline(value));
    const lines: string[] = [];
    lines.push('## Author');
    lines.push(`**Name:** ${literal(result.name)}`);
    lines.push(`**Author ID:** ${literal(result.author_id)}`);
    appendRecordMetadata(lines, result);
    if (result.personal_name !== undefined)
      lines.push(`**Personal name:** ${literal(result.personal_name)}`);
    if (result.fuller_name !== undefined)
      lines.push(`**Fuller name:** ${literal(result.fuller_name)}`);
    const dates: string[] = [];
    if (result.birth_date !== undefined) dates.push(`Born: ${literal(result.birth_date)}`);
    if (result.death_date !== undefined) dates.push(`Died: ${literal(result.death_date)}`);
    if (dates.length) lines.push(dates.join(' | '));
    if (result.bio !== undefined) {
      lines.push('');
      lines.push(`**Biography:** ${literal(result.bio)}`);
    }
    lines.push(`**Photo IDs:** ${result.photo_ids.length ? result.photo_ids.join(', ') : '[]'}`);
    const remoteIds = Object.entries(result.remote_ids).flatMap(([k, v]) =>
      v === undefined ? [] : [`${k}: ${literal(v)}`],
    );
    lines.push(`**External IDs:** ${remoteIds.length ? remoteIds.join(' | ') : '{}'}`);
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
