/**
 * @fileoverview Catalog version fields shared by record tools and resources.
 * @module mcp-server/record-metadata
 */

import { z } from '@cyanheads/mcp-ts-core';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';

/** Each cached response describes the revision it fetched. */
export const recordMetadata = z.object({
  revision: z
    .int()
    .nonnegative()
    .optional()
    .describe('Catalog revision of this record as fetched. Cached responses can differ.'),
  last_modified: z
    .string()
    .optional()
    .describe('ISO 8601 last-modified timestamp of this catalog record as fetched.'),
});

/** Append only the metadata present on the current record. */
export function appendRecordMetadata(
  lines: string[],
  record: z.infer<typeof recordMetadata>,
): void {
  if (record.revision !== undefined) lines.push(`**Revision:** ${record.revision}`);
  if (record.last_modified !== undefined)
    lines.push(`**Last modified:** ${escapeMarkdownInline(record.last_modified)}`);
}
