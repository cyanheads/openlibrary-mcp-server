/**
 * @fileoverview Author detail resource — injectable context for chat about a specific author.
 * @module mcp-server/resources/definitions/openlibrary-author.resource
 */

import { resource, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { recordMetadata } from '@/mcp-server/record-metadata.js';
import {
  AUTHOR_ID_RECOVERY,
  getOpenLibraryService,
} from '@/services/open-library/open-library-service.js';

export const openlibraryAuthorResource = resource('openlibrary://authors/{author_id}', {
  name: 'openlibrary-author',
  title: 'Open Library Author',
  description:
    'Author detail by Open Library Author ID (OL…A). Provides name, bio, dates, photo IDs, and linked external identifiers as injectable context for a conversation about a specific author.',
  mimeType: 'application/json',
  params: z.object({
    author_id: z.string().describe('Open Library Author ID (e.g., OL24638A), in any case.'),
  }),
  output: z.object({
    ...recordMetadata.shape,
    author_id: z
      .string()
      .describe(
        'Canonical Open Library Author ID — differs from the requested author_id when that ID was merged into this author.',
      ),
    name: z.string().describe('Primary author name.'),
    personal_name: z.string().optional().describe('Personal or given name.'),
    fuller_name: z.string().optional().describe('Full name including middle names.'),
    bio: z.string().optional().describe('Author biography. Absent when not provided.'),
    birth_date: z.string().optional().describe('Birth date string.'),
    death_date: z.string().optional().describe('Death date string.'),
    photo_ids: z.array(z.number()).describe('Numeric photo IDs for openlibrary_get_cover_url.'),
    remote_ids: z
      .object({
        wikidata: z.string().optional().describe('Wikidata entity ID.'),
        viaf: z.string().optional().describe('VIAF identifier.'),
        isni: z.string().optional().describe('ISNI identifier.'),
        goodreads: z.string().optional().describe('Goodreads author ID.'),
        librarything: z.string().optional().describe('LibraryThing author identifier.'),
      })
      .describe('External identifiers for cross-referencing.'),
  }),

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
      recovery: 'Verify the Author ID or find an author with openlibrary_search_authors and retry.',
    },
  ],

  async handler(params, ctx) {
    ctx.log.info('Fetching author resource', { author_id: params.author_id });
    const result = await getOpenLibraryService().getAuthor(params.author_id, ctx);
    if (!result)
      throw ctx.fail('not_found', `Author ${params.author_id} not found on Open Library.`);
    return result;
  },
});
