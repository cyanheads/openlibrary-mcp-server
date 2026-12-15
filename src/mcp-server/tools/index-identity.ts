/**
 * @fileoverview Identity shared by book search and subject index rows.
 * @module mcp-server/tools/index-identity
 */

import { z } from '@cyanheads/mcp-ts-core';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';

/** Keep the index ID in work_id even for standalone editions. */
export const indexIdentityFields = {
  work_id: z
    .string()
    .describe(
      'Open Library Work ID (OL…W) for openlibrary_get_work or openlibrary_get_editions. When edition_id is present this repeats the edition ID (OL…M) and there is no parent work in the index.',
    ),
  edition_id: z
    .string()
    .optional()
    .describe(
      'Standalone edition indexed without a work. Pass this ID to openlibrary_get_edition with id_type "olid".',
    ),
};

/** Point callers to the lookup that accepts this row's ID. */
export function formatIndexIdentity(row: {
  work_id: string;
  edition_id?: string | undefined;
}): string {
  return row.edition_id === undefined
    ? `**Work ID:** ${escapeMarkdownInline(row.work_id)}`
    : `**Edition ID:** ${escapeMarkdownInline(row.edition_id)} (standalone edition, use openlibrary_get_edition with id_type: "olid") | Index key: /works/${escapeMarkdownInline(row.work_id)}`;
}
