/**
 * @fileoverview Resolve a batch of editions by identifier (ISBN, OCLC, LCCN, or OLID).
 * @module mcp-server/tools/definitions/openlibrary-get-edition.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { escapeMarkdownInline, markdownLink } from '@cyanheads/mcp-ts-core/utils';
import { getServerConfig } from '@/config/server-config.js';
import { appendRecordMetadata, recordMetadata } from '@/mcp-server/record-metadata.js';
import { NO_TITLE } from '@/mcp-server/tools/heading-placeholders.js';
import { composeNotices, recordLimitClamp } from '@/mcp-server/tools/limit-policy.js';
import {
  EDITION_OLID,
  getOpenLibraryService,
  isIsbn,
} from '@/services/open-library/open-library-service.js';
import type { AuthorLookupGaps, EditionIdType } from '@/services/open-library/types.js';

/**
 * Max identifiers per call. Open Library resolves the whole batch in one
 * `/api/books.json` request; 50 keys measure ~3s and ~130KB of detail records,
 * which is where one response stops being worth the round trips it saves.
 */
const MAX_IDENTIFIERS = 50;
const clampLimits = getServerConfig().clampLimits;

/**
 * Names the shape an identifier was expected to have, or `undefined` when it is
 * well-formed for its type. A blank value is malformed for every type: the
 * bibkeys route answers an empty key with whatever record carries an empty
 * value (`LCCN:` resolves to an unrelated edition). Beyond that, LCCN has no
 * fixed format upstream, so it passes through unchecked.
 */
function identifierExpectation(identifier: string, idType: EditionIdType): string | undefined {
  if (identifier.trim() === '') return 'a nonblank identifier';
  if (idType === 'isbn') {
    return isIsbn(identifier)
      ? undefined
      : 'an ISBN of 10 or 13 digits, where an ISBN-10 may end in an X check digit';
  }
  if (idType === 'olid') {
    return EDITION_OLID.test(identifier)
      ? undefined
      : 'an Open Library Edition ID of the form OL…M (e.g., OL7353617M)';
  }
  if (idType === 'oclc') {
    return /^\d+$/.test(identifier) ? undefined : 'a numeric OCLC number';
  }
  return;
}

/** Joins edition IDs into a list, naming the count. */
function editionList(ids: string[]): string {
  return `${ids.length} edition${ids.length === 1 ? '' : 's'} (${ids.join(', ')})`;
}

/**
 * The enrichment notice for a batch whose author lookups fell short, or
 * `undefined` when every lookup completed.
 */
function authorGapNotice({ failed, skipped }: AuthorLookupGaps): string | undefined {
  if (failed.length === 0 && skipped.length === 0) return;
  const parts: string[] = [];
  if (failed.length) {
    parts.push(`Author lookups against Open Library failed for ${editionList(failed)}.`);
  }
  if (skipped.length) {
    parts.push(
      `Author lookups were skipped for ${editionList(skipped)} once a lookup had failed or the call's time budget ran out, rather than wait on a struggling upstream.`,
    );
  }
  // The list names edition IDs whatever the batch's id_type, so the retry names the type that takes them.
  parts.push(
    'Those editions list no authors, or show an author ID in place of the name; every other field is complete. Call again later with id_type "olid" and just those edition IDs to fill in the authors.',
  );
  return parts.join(' ');
}

export const openlibraryGetEdition = tool('openlibrary_get_edition', {
  title: 'Get Edition',
  description: `Resolve one or more editions by identifier: ISBN-10, ISBN-13, OCLC, LCCN, or Open Library Edition ID (OL…M). Every identifier in a call shares one id_type — pass id_type "isbn" for both ISBN-10 and ISBN-13. Up to ${MAX_IDENTIFIERS} identifiers resolve in a single upstream batch; with limit clamping enabled, exact duplicates collapse and remaining identifiers are returned as unprocessed for another call. Returns full edition metadata including authors, edition-level credits (subtitle, by-statement, translators and other contributors, the language translated from), publisher, languages, all identifier types, and the parent work ID. Author names come inline when recorded; otherwise bounded lookups recover parent-work credits marked as such, and a notice names any edition whose recovery failed. Identifiers that resolve come back in editions, each row echoing its identifier as supplied; processed misses are listed in unresolved with a reason. The call fails only when no processed identifier resolves, and any unprocessed remainder remains in its error data and recovery guidance.`,
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    identifiers: z
      .array(
        z
          .string()
          .describe(
            'One identifier value. For ISBN: 10 or 13 digits, hyphens optional — an ISBN-10 may end in an X check digit (e.g., 080442957X). For OCLC: numeric string. For LCCN: string as-is, never blank. For OLID: Open Library edition ID (e.g., OL7353617M).',
          ),
      )
      .min(1)
      .max(clampLimits ? 1000 : MAX_IDENTIFIERS)
      .describe(
        clampLimits
          ? 'Identifiers to resolve, 1–1000 raw entries, all of the type named by id_type. Exact duplicate strings collapse in first-occurrence order; the first 50 distinct entries are processed, including malformed entries, and remaining strings are returned in unprocessed.'
          : `Identifiers to resolve, 1–${MAX_IDENTIFIERS}, all of the type named by id_type. Resolved editions come back in request order.`,
      ),
    id_type: z
      .enum(['isbn', 'oclc', 'lccn', 'olid'])
      .describe(
        'Identifier type shared by every entry in identifiers. "isbn" handles both ISBN-10 and ISBN-13. "olid" is the native Open Library edition ID (OL…M). Mixing types within one call is not supported — issue one call per type.',
      ),
  }),
  inputAliases: { id: 'identifiers', id_value: 'identifiers' },
  output: z.object({
    unprocessed: z
      .array(z.string())
      .describe(
        'Remaining distinct identifiers in input order, preserved verbatim for another call. Empty when the entire batch was processed.',
      ),
    editions: z
      .array(
        z
          .object({
            identifier: z
              .string()
              .describe(
                'The entry from identifiers that resolved to this edition, exactly as supplied — before hyphen stripping or any case handling — so it matches the request even when the record does not carry that identifier.',
              ),
            edition_id: z.string().describe('Open Library Edition ID (OL…M).'),
            title: z.string().describe('Edition title.'),
            authors: z
              .array(
                z
                  .object({
                    name: z.string().describe('Author display name.'),
                    author_id: z
                      .string()
                      .optional()
                      .describe(
                        'Open Library Author ID (OL…A). Use openlibrary_get_author for bio and details.',
                      ),
                    source: z
                      .enum(['edition', 'work'])
                      .describe(
                        '"edition" = the attribution is recorded on this edition record. "work" = the edition records no authors of its own and this credit comes from the parent work, which covers every edition of the same text.',
                      ),
                  })
                  .describe('An author contributor for this edition.'),
              )
              .describe(
                'Authors credited for this edition. Empty when neither the edition nor its parent work records an author, or when the lookup of the parent work failed or was skipped — the notice names those editions.',
              ),
            subtitle: z
              .string()
              .optional()
              .describe('Edition subtitle, preserved verbatim. Absent when not recorded.'),
            by_statement: z
              .string()
              .optional()
              .describe(
                'Statement of responsibility as cataloged for this edition (e.g., "Translated by A.C. Townsend"), preserved verbatim. Absent when not recorded.',
              ),
            contributors: z
              .array(
                z
                  .object({
                    name: z.string().describe('Contributor name as recorded.'),
                    role: z
                      .string()
                      .optional()
                      .describe(
                        'Contribution as recorded (e.g., "Translator", "Editor", "Illustrator"). Absent when the record names none.',
                      ),
                  })
                  .describe('A contributor credited on this edition.'),
              )
              .optional()
              .describe(
                'Translators, editors, illustrators, and other contributors credited on this edition — never the work-level authors. Absent when none are recorded; contributions can name people this list omits.',
              ),
            contributions: z
              .array(z.string())
              .optional()
              .describe(
                'Legacy free-text credit strings as cataloged (e.g., "Garnett, Constance, 1861-1946, translator"), unparsed and independent of contributors. Absent when none are recorded.',
              ),
            translated_from: z
              .array(z.string())
              .optional()
              .describe(
                'Codes of the languages this edition was translated from, in the form languages uses (e.g., "rus"). Absent when not recorded.',
              ),
            publish_date: z
              .string()
              .optional()
              .describe('Publication date string. Absent when not recorded.'),
            publishers: z.array(z.string()).describe('Publisher names.'),
            language: z
              .string()
              .optional()
              .describe(
                'First cataloged language code (e.g., "eng"). Absent when not recorded; languages contains the complete cataloged list.',
              ),
            languages: z
              .array(z.string())
              .optional()
              .describe(
                'All cataloged language codes in upstream order. Absent when no languages are recorded.',
              ),
            physical_format: z
              .string()
              .optional()
              .describe(
                'Cataloged physical format or binding, preserved verbatim. Absent when not recorded.',
              ),
            edition_name: z
              .string()
              .optional()
              .describe(
                'Cataloged edition or printing statement, preserved verbatim. Absent when not recorded.',
              ),
            isbn_10: z.array(z.string()).describe('ISBN-10 identifiers.'),
            isbn_13: z.array(z.string()).describe('ISBN-13 identifiers.'),
            oclc: z.array(z.string()).describe('OCLC/WorldCat numbers.'),
            lccn: z
              .array(z.string())
              .describe(
                'Library of Congress Control Numbers (e.g., "2008478952") — lookupable identifiers; each one resolves this edition back through this tool with id_type "lccn".',
              ),
            lc_classifications: z
              .array(z.string())
              .describe(
                'Library of Congress call numbers (e.g., "TL685.7 .M366 2008") — shelving classifications describing the subject, not identifiers. Not usable as a lookup value anywhere.',
              ),
            page_count: z.number().optional().describe('Page count. Absent when not recorded.'),
            pagination: z
              .string()
              .optional()
              .describe(
                'Verbatim pagination statement, including leaves or plates when recorded. Independent of page_count.',
              ),
            ...recordMetadata.shape,
            description: z
              .string()
              .optional()
              .describe('Edition description. Absent when not provided.'),
            cover_ids: z
              .array(z.number())
              .describe('Numeric cover IDs for openlibrary_get_cover_url.'),
            work_id: z
              .string()
              .optional()
              .describe('Parent Work ID (OL…W). Use openlibrary_get_work for work-level metadata.'),
            ebook_url: z
              .string()
              .optional()
              .describe(
                'Internet Archive URL for reading/borrowing. Present when an IA item exists.',
              ),
          })
          .describe('A resolved edition record.'),
      )
      .describe(
        'One row per processed identifier that resolved, in request order; join rows to the request on identifier. Distinct identifiers naming one edition each get their own row. Shorter than identifiers when any entry missed, collapsed as a duplicate, or went unprocessed.',
      ),
    unresolved: z
      .array(
        z
          .object({
            identifier: z
              .string()
              .describe('The identifier as supplied, echoed so it can be matched to the request.'),
            reason: z
              .enum(['not_found', 'invalid_identifier'])
              .describe(
                '"invalid_identifier" = the value cannot be this id_type and was never sent upstream. "not_found" = well-formed, but Open Library holds no edition under it.',
              ),
          })
          .describe('An identifier that produced no edition.'),
      )
      .describe(
        'Identifiers that produced no edition. Empty when every identifier resolved; never overlaps editions.',
      ),
  }),
  errors: [
    {
      reason: 'not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'No identifier in the batch resolved to an edition.',
      recovery:
        'Retry the call once before treating the identifiers as absent: Open Library answers a failure of its batch lookup exactly as it answers a miss, and a missed ISBN may be imported in time for a later request. If they miss again, verify the identifier values or try searching by title/author with openlibrary_search_books.',
    },
    {
      reason: 'invalid_identifier',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Every identifier in the batch is malformed for the specified id_type.',
      recovery:
        'Check the identifier format: ISBNs are 10 or 13 digits, and an ISBN-10 may end in an X check digit; OCLC numbers are numeric; OLIDs end in M (e.g., OL7353617M); no identifier of any type may be blank.',
    },
    {
      reason: 'upstream_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: "Open Library's batch edition lookup answered with an HTTP error status other than 429, or with an HTML page or other body that is not JSON.",
      recovery:
        "Open Library's edition lookup is failing on its side, not rejecting these identifiers — wait a minute or two and retry the same call.",
      retryable: true,
      // The service classifies the bibkeys route's failure below the handler.
      thrownBy: 'service',
    },
  ],

  /** Agent-facing context: which editions came back with incomplete authors. */
  enrichment: {
    notice: z
      .string()
      .optional()
      .describe(
        'Present when the identifier batch was shortened or author lookups failed or were skipped; includes all applicable guidance.',
      ),
  },

  async handler(input, ctx) {
    ctx.log.info('Fetching editions', { count: input.identifiers.length, id_type: input.id_type });
    const distinct = clampLimits ? [...new Set(input.identifiers)] : input.identifiers;
    const identifiers = distinct.slice(0, MAX_IDENTIFIERS);
    const unprocessed = distinct.slice(MAX_IDENTIFIERS);
    const batchNotice = unprocessed.length
      ? `${input.identifiers.length} requested identifiers; ${distinct.length} distinct; ${identifiers.length} processed. Resubmit the unprocessed identifiers in another call.`
      : undefined;
    if (unprocessed.length) {
      recordLimitClamp('openlibrary_get_edition', ctx, {
        requested: input.identifiers.length,
        distinct: distinct.length,
        processed: identifiers.length,
      });
    }

    // A malformed identifier is reported per entry rather than failing the batch,
    // so one bad ISBN in a bibliography does not cost the other nineteen.
    const unresolved: Array<{ identifier: string; reason: 'not_found' | 'invalid_identifier' }> =
      [];
    const wellFormed: string[] = [];
    for (const identifier of identifiers) {
      if (identifierExpectation(identifier, input.id_type)) {
        unresolved.push({ identifier, reason: 'invalid_identifier' });
      } else {
        wellFormed.push(identifier);
      }
    }

    const resolved = wellFormed.length
      ? await getOpenLibraryService().getEditionsByIdentifiers(wellFormed, input.id_type, ctx)
      : { editions: [], unresolved: [], authorGaps: { failed: [], skipped: [] } };
    for (const identifier of resolved.unresolved) {
      unresolved.push({ identifier, reason: 'not_found' });
    }

    if (resolved.editions.length === 0) {
      // Nothing resolved: report the reason that actually applies, rather than
      // defaulting to not-found for identifiers never sent upstream.
      const allMalformed = unresolved.every((entry) => entry.reason === 'invalid_identifier');
      const reason = allMalformed ? 'invalid_identifier' : 'not_found';
      throw ctx.fail(
        reason,
        allMalformed
          ? `None of the ${unresolved.length} supplied identifiers are valid for id_type "${input.id_type}".`
          : `No edition found for any of the ${identifiers.length} processed identifiers of type "${input.id_type}".`,
        unprocessed.length
          ? {
              unprocessed,
              recovery: {
                hint: `${batchNotice}\n${unprocessed.map((identifier, index) => `Unprocessed identifier ${index + 1}: ${identifier === '' ? '""' : identifier}`).join('\n')}\n${allMalformed ? 'Correct the malformed identifier formats before retrying them.' : 'Retry the processed identifiers once before treating them as absent: Open Library answers a failure of its batch lookup exactly as it answers a miss. If they miss again, verify them or search with openlibrary_search_books.'}`,
              },
            }
          : undefined,
      );
    }

    const notice = composeNotices(batchNotice, authorGapNotice(resolved.authorGaps));
    if (notice) ctx.enrich.notice(notice);

    return { editions: resolved.editions, unresolved, unprocessed };
  },

  format: (result) => {
    const literal = (value: string) => (value === '' ? '""' : escapeMarkdownInline(value));
    const list = (values: string[]) => (values.length ? values.map(literal).join(', ') : '[]');
    const lines: string[] = [];
    const renderAuthor = (a: { name: string; author_id?: string | undefined }) =>
      a.author_id !== undefined ? `${literal(a.name)} (${literal(a.author_id)})` : literal(a.name);
    const contributor = (c: { name: string; role?: string | undefined }) =>
      c.role !== undefined ? `${literal(c.name)} (${literal(c.role)})` : literal(c.name);

    for (const edition of result.editions) {
      if (edition.title.includes('\n') || edition.title.includes('\r')) {
        lines.push('## Edition', '', `**Title:** ${escapeMarkdownInline(edition.title)}`);
      } else {
        lines.push(`## ${edition.title === '' ? NO_TITLE : escapeMarkdownInline(edition.title)}`);
        if (edition.title === '') lines.push('**Title:** ""');
      }
      lines.push(`**Identifier:** ${literal(edition.identifier)}`);
      lines.push(`**Edition ID:** ${escapeMarkdownInline(edition.edition_id)}`);
      if (edition.subtitle !== undefined) lines.push(`**Subtitle:** ${literal(edition.subtitle)}`);
      const editionAuthors = edition.authors.filter((a) => a.source === 'edition');
      const workAuthors = edition.authors.filter((a) => a.source === 'work');
      if (edition.authors.length === 0) lines.push('**Authors:** []');
      if (editionAuthors.length) {
        lines.push(
          `**Authors (recorded on this edition):** ${editionAuthors.map(renderAuthor).join(', ')}`,
        );
      }
      if (workAuthors.length) {
        lines.push(
          `**Authors (from parent work — not recorded on this edition):** ${workAuthors.map(renderAuthor).join(', ')}`,
        );
      }
      if (edition.by_statement !== undefined)
        lines.push(`**By statement:** ${literal(edition.by_statement)}`);
      // Credits can carry commas of their own ("Garnett, Constance, 1861-1946"), so entries join on "; ".
      if (edition.contributors)
        lines.push(`**Contributors:** ${edition.contributors.map(contributor).join('; ')}`);
      if (edition.contributions)
        lines.push(`**Contributions:** ${edition.contributions.map(literal).join('; ')}`);
      const meta: string[] = [];
      if (edition.publish_date !== undefined)
        meta.push(`Published: ${literal(edition.publish_date)}`);
      if (edition.publishers.length) meta.push(`Publisher: ${list(edition.publishers)}`);
      else lines.push('**Publisher:** []');
      if (edition.language !== undefined) meta.push(`Language: ${literal(edition.language)}`);
      if (edition.page_count != null) meta.push(`Pages: ${edition.page_count}`);
      if (meta.length) lines.push(meta.join(' | '));
      if (edition.pagination !== undefined)
        lines.push(`**Pagination:** ${literal(edition.pagination)}`);
      appendRecordMetadata(lines, edition);
      if (edition.languages) lines.push(`**Cataloged languages:** ${list(edition.languages)}`);
      if (edition.translated_from)
        lines.push(`**Translated from:** ${list(edition.translated_from)}`);
      if (edition.physical_format !== undefined)
        lines.push(`**Physical format:** ${literal(edition.physical_format)}`);
      if (edition.edition_name !== undefined)
        lines.push(`**Edition statement:** ${literal(edition.edition_name)}`);
      lines.push(`**ISBN-13:** ${list(edition.isbn_13)}`);
      lines.push(`**ISBN-10:** ${list(edition.isbn_10)}`);
      lines.push(`**OCLC:** ${list(edition.oclc)}`);
      lines.push(`**LCCN:** ${list(edition.lccn)}`);
      lines.push(`**LC call number:** ${list(edition.lc_classifications)}`);
      if (edition.description !== undefined) {
        lines.push('');
        lines.push(`**Description:** ${literal(edition.description)}`);
      }
      lines.push(
        `**Cover IDs:** ${edition.cover_ids.length ? edition.cover_ids.join(', ') : '[]'}`,
      );
      if (edition.work_id !== undefined) lines.push(`**Work ID:** ${literal(edition.work_id)}`);
      if (edition.ebook_url !== undefined)
        lines.push(`**E-book:** ${markdownLink(edition.ebook_url, edition.ebook_url)}`);
      lines.push('');
    }

    if (result.unresolved.length) {
      lines.push(`**Unresolved (${result.unresolved.length}):**`);
      for (const entry of result.unresolved) {
        lines.push(`- ${literal(entry.identifier)} — ${entry.reason}`);
      }
    } else lines.push('**Unresolved (0):** []');

    lines.push(`**Unprocessed (${result.unprocessed.length}):**`);
    for (const identifier of result.unprocessed)
      lines.push(`- **Identifier:** ${literal(identifier)}`);

    return [{ type: 'text', text: lines.join('\n') }];
  },
});
