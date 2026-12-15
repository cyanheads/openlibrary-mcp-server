/**
 * @fileoverview Full-text book search across Open Library works.
 * @module mcp-server/tools/definitions/openlibrary-search-books.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import { NO_TITLE } from '@/mcp-server/tools/heading-placeholders.js';
import { formatIndexIdentity, indexIdentityFields } from '@/mcp-server/tools/index-identity.js';
import {
  applyPaginationLimit,
  composeNotices,
  emptyPageNotice,
  PAGE_CEILING,
  paginationLimit,
  paginationLimitNotice,
} from '@/mcp-server/tools/limit-policy.js';
import { normalizeLanguageCode } from '@/services/open-library/language-codes.js';
import { getOpenLibraryService } from '@/services/open-library/open-library-service.js';
import {
  bookSearchCriteria,
  filterWarnings,
  findLeadingWildcard,
  isBlank,
} from '@/services/open-library/search-criteria.js';

/** Text label for each availability flag, in the order `format()` renders them. */
const AVAILABILITY_FLAG_LABELS = [
  ['available_to_browse', 'Browse'],
  ['available_to_borrow', 'Borrow'],
  ['available_to_waitlist', 'Waitlist'],
  ['is_readable', 'Read'],
  ['is_lendable', 'Lend'],
  ['is_previewable', 'Preview'],
  ['is_restricted', 'Restricted'],
  ['is_printdisabled', 'Print disabled'],
] as const;

export const openlibrarySearchBooks = tool('openlibrary_search_books', {
  title: 'Search Books',
  description:
    'Full-text book search across Open Library works. Supports field filters (title, author, subject, publisher, ISBN, language) and returns work-level records with edition counts, cover IDs, and reading availability. Use query for general search or combine specific field filters; a search needs at least one of query, title, author, subject, publisher, or isbn with a non-blank value, and language and sort only narrow or order it. Use openlibrary_get_editions for work IDs. A standalone edition carries edition_id for openlibrary_get_edition instead.',
  annotations: { readOnlyHint: true, openWorldHint: true },
  inputAliases: { q: 'query' },
  input: z.object({
    query: z
      .string()
      .optional()
      .describe(
        'Full-text search query. Supports Solr field prefixes: title:, author:, subject:, publisher:, isbn:, language: (MARC codes), plus key:("/works/<work_id>") (exact index key, pair with include_availability for a live scan check), ia:<ia_identifier> (the work holding an Internet Archive scan, with that scan\'s edition in matching_edition), author_key:<author_id> (one author\'s works; pair with sort "editions" to rank them), first_publish_year:[1900 TO 1950] (an era), and ebook_access:public (freely readable). A * wildcard goes at the end of a term (story*): a term that begins with * (*story) is refused before any request unless it sits in a quoted phrase or under a field (subject:*story). Omit, or leave blank, to search by title, author, subject, publisher, or isbn instead.',
      ),
    title: z
      .string()
      .optional()
      .describe('Filter by title. Matched against work title and alternative titles.'),
    author: z.string().optional().describe('Filter by author name. Partial names work.'),
    subject: z
      .string()
      .optional()
      .describe('Filter by subject tag (e.g., "science fiction", "history").'),
    publisher: z
      .string()
      .optional()
      .describe('Filter by publisher name. Partial names work (e.g., "Penguin").'),
    isbn: z
      .string()
      .optional()
      .describe(
        'Find works that have editions with this ISBN (10 or 13 digits, hyphens ignored). An ISBN-10 may end in X. A value containing only hyphens and whitespace is rejected unless blank. Other unusual values are searched with a warning.',
      ),
    language: z
      .string()
      .regex(/^[A-Za-z]{2,3}$/)
      .optional()
      .describe(
        'Restrict results to one language. Takes a 3-letter MARC code (e.g., "eng", "fre", "ger", "chi") — the same vocabulary openlibrary_get_edition and openlibrary_get_editions return. A 2-letter ISO 639-1 code ("en", "fr") or an ISO 639-2/T code ("deu", "fra", "zho") is accepted in any case and translated to its MARC equivalent; a code that is neither a MARC code nor an Open Library language record is rejected rather than silently matching nothing. Chinese is indexed under both "chi" and "cmn" (958,147 and 76,029 works as of November 2026), so search each to cover both. The in-query form language:eng takes MARC codes only.',
      ),
    sort: z
      .enum(['relevance', 'new', 'old', 'rating', 'editions'])
      .default('relevance')
      .describe(
        'Sort order. "relevance" uses Solr scoring. "new"/"old" sort by first publish year. "rating" uses Open Library’s descending ranking score (ratings_sortable), which accounts for the number and distribution of ratings and can differ in order from ratings_average. "editions" sorts by edition count.',
      ),
    limit: paginationLimit(10).describe(
      `Max results to return; values above ${PAGE_CEILING} apply ${PAGE_CEILING} when limit clamping is enabled. Higher values increase response size; prefer 10–20 for exploration.`,
    ),
    offset: z.number().int().min(0).default(0).describe('Zero-based offset for pagination.'),
    include_availability: z
      .boolean()
      .default(false)
      .describe(
        'Include live reading availability for one Internet Archive scan per work. Costs one additional search request per 100 returned works with an Internet Archive scan, before retries. Use when the user needs to know if they can read the book online.',
      ),
  }),
  output: z.object({
    total: z.number().describe('Total matching works across all pages.'),
    offset: z.number().describe('Zero-based offset of the first returned result.'),
    works: z
      .array(
        z
          .object({
            ...indexIdentityFields,
            title: z.string().describe('Work title.'),
            author_names: z.array(z.string()).describe('Author display names.'),
            author_ids: z
              .array(z.string())
              .describe('Open Library Author IDs (OL…A) for follow-up lookups.'),
            first_publish_year: z
              .number()
              .optional()
              .describe('Year of first publication. Absent when unknown.'),
            edition_count: z.number().describe('Total editions catalogued for this work.'),
            matching_edition: z
              .object({
                edition_id: z
                  .string()
                  .describe(
                    'Provider-selected edition OLID (OL…M). Pass to openlibrary_get_edition with id_type "olid".',
                  ),
                title: z.string().optional().describe('Selected edition title, when supplied.'),
                languages: z
                  .array(z.string())
                  .optional()
                  .describe('Selected edition language codes, when supplied.'),
                publishers: z
                  .array(z.string())
                  .optional()
                  .describe('Selected edition publisher names, when supplied.'),
              })
              .optional()
              .describe(
                'One provider-ranked edition selected by query syntax and field filters, when supplied. Unfielded terms need not all match this edition; this is not every edition record.',
              ),
            matching_edition_count: z
              .number()
              .optional()
              .describe(
                'Provider-reported matching-edition count for this search, when supplied. Distinct from the work total edition_count; may be present without a selected edition.',
              ),
            cover_id: z
              .number()
              .optional()
              .describe(
                'Numeric cover ID. Pass to openlibrary_get_cover_url with id_type "id". Absent when no cover is available.',
              ),
            subjects: z
              .array(z.string())
              .optional()
              .describe(
                "Every subject tag the search index returned for this work. Absent when no subjects are tagged. For the work record's own curated subject lists (places, times, people), use openlibrary_get_work.",
              ),
            ebook_access: z
              .enum(['no_ebook', 'unclassified', 'printdisabled', 'borrowable', 'public'])
              .describe(
                '"public" = freely readable. "borrowable" = borrow on Internet Archive. "printdisabled" = access for print-disabled users. "no_ebook" = no digital version. "unclassified" = a digital copy may exist but its access tier is not recorded.',
              ),
            has_fulltext: z
              .boolean()
              .describe('True when a full-text version exists on Internet Archive.'),
            ratings_average: z
              .number()
              .min(1)
              .max(5)
              .optional()
              .describe('Average community rating (1–5). Absent when unrated or unavailable.'),
            ratings_count: z
              .int()
              .nonnegative()
              .optional()
              .describe('Number of community ratings. Zero means unrated. Absent when unknown.'),
            availability: z
              .object({
                status: z
                  .string()
                  .describe(
                    'Availability status for the checked Internet Archive scan, e.g. "open" (freely readable), "borrow_available", "borrow_unavailable", "private", or "error" (the lending lookup failed, so no flags accompany it). "unknown" when Open Library sent no usable status.',
                  ),
                ia_identifier: z
                  .string()
                  .optional()
                  .describe(
                    'Internet Archive identifier of the scan checked, including a failed check. The scan can differ from the selected edition.',
                  ),
                is_printdisabled: z
                  .boolean()
                  .optional()
                  .describe(
                    'Whether Internet Archive marks this scan for print-disabled access. Absent when not reported.',
                  ),
                available_to_browse: z
                  .boolean()
                  .optional()
                  .describe(
                    'True when this scan can be browsed for free. Absent when not reported.',
                  ),
                available_to_borrow: z
                  .boolean()
                  .optional()
                  .describe('True when this scan can be borrowed. Absent when not reported.'),
                available_to_waitlist: z
                  .boolean()
                  .optional()
                  .describe(
                    'True when a waitlist is available for this scan. Absent when not reported.',
                  ),
                is_readable: z
                  .boolean()
                  .optional()
                  .describe(
                    'True when this scan is freely readable online. Absent when not reported.',
                  ),
                is_lendable: z
                  .boolean()
                  .optional()
                  .describe('True when this scan can be lent. Absent when not reported.'),
                is_previewable: z
                  .boolean()
                  .optional()
                  .describe('True when this scan has a limited preview. Absent when not reported.'),
                is_restricted: z
                  .boolean()
                  .optional()
                  .describe(
                    'True when access to this scan is restricted. Absent when not reported.',
                  ),
                openlibrary_edition: z
                  .string()
                  .optional()
                  .describe(
                    'Edition OLID the availability check was resolved against. Absent when not reported.',
                  ),
              })
              .nullable()
              .optional()
              .describe(
                'Live availability for one Internet Archive scan when include_availability is true. Other scans can differ. Open Library leaves flags out for some works — an absent flag is unknown, not false. Null means no availability was returned for the work: always so without an Internet Archive item, and sometimes so for a work that has one. When the lookup fails or omits requested records, their availability is null and the notice names them as unknown.',
              ),
            ia_identifiers: z
              .array(z.string())
              .describe('Internet Archive item identifiers associated with this work.'),
          })
          .describe('A work-level result from the search.'),
      )
      .describe('Matching works, up to limit.'),
  }),
  errors: [
    {
      reason: 'unsearchable_filter',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The isbn filter contains only hyphens and whitespace, leaving nothing to search after hyphens are removed.',
      recovery: 'Supply an ISBN or omit isbn to search without that filter.',
    },
    {
      reason: 'no_search_criteria',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Every search criterion (query, title, author, subject, publisher, isbn) is absent or blank, so there is nothing to search for.',
      recovery:
        'Supply a non-blank query, title, author, subject, publisher, or isbn; language and sort narrow or order a search and need one of those beside them.',
    },
    {
      reason: 'leading_wildcard',
      code: JsonRpcErrorCode.ValidationError,
      when: 'A query term outside a quoted phrase and outside any field begins with * and another character, which Open Library cannot search.',
      recovery:
        'Move the * to the end of the term (story* rather than *story) or remove it; Open Library cannot search a query term outside any field that begins with *.',
    },
    {
      reason: 'invalid_search_query',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Open Library rejects the search query with HTTP 422.',
      recovery:
        'Use a longer general query or supply a specific title or author filter, then retry.',
      thrownBy: 'service',
    },
    {
      reason: 'unknown_language_code',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The language value names no language — an unrecognized 2-letter code, or a 3-letter code that is neither a MARC code nor an Open Library language record — so no filter could be applied.',
      recovery:
        'Pass a 3-letter MARC language code such as "eng", "fre", "ger", or "spa", or a 2-letter ISO 639-1 code such as "en", instead of the unrecognized value.',
      // `normalizeLanguageCode` raises this inside the service, below the handler
      // closure, so no literal `ctx.fail` here names it.
      thrownBy: 'service',
    },
  ],

  /** Agent-facing context: the parsed query echo, total count, and empty-result notice. */
  enrichment: {
    queryEcho: z
      .string()
      .optional()
      .describe(
        'The effective search criteria as the server interpreted them — query string plus any active field filters. Absent when only a bare query is used.',
      ),
    totalCount: z
      .number()
      .optional()
      .describe(
        'Total matching works across all pages — the upstream match count, reported even when this page is empty because offset ran past the end.',
      ),
    notice: z
      .string()
      .optional()
      .describe(
        `Guidance when Open Library may ignore a symbol-only filter, an ISBN has an unusual format, the page is empty, a requested page limit was reduced to ${PAGE_CEILING}, or availability is unknown for some works. Absent when none applies.`,
      ),
  },

  async handler(input, ctx) {
    const criteria = bookSearchCriteria(input);
    if (input.isbn !== undefined && criteria.isbn === undefined && !isBlank(input.isbn)) {
      throw ctx.fail('unsearchable_filter');
    }
    if (Object.keys(criteria).length === 0) {
      throw ctx.fail(
        'no_search_criteria',
        'The search has no criterion: query, title, author, subject, publisher, and isbn are all absent or blank.',
      );
    }
    const wildcard = findLeadingWildcard(criteria.query);
    if (wildcard !== undefined) {
      throw ctx.fail(
        'leading_wildcard',
        `The query term ${wildcard} begins with a * wildcard.`,
        undefined,
        { literals: [wildcard] },
      );
    }
    ctx.log.info('Searching books', {
      query: input.query,
      title: input.title,
      author: input.author,
      subject: input.subject,
      limit: input.limit,
      offset: input.offset,
    });

    const svc = getOpenLibraryService();
    const limit = applyPaginationLimit(input.limit, PAGE_CEILING, 'openlibrary_search_books', ctx);
    const result = await svc.searchBooks({ ...input, limit }, ctx);

    // Echo the criteria the request carried; a blank one never reached upstream.
    const filters = Object.entries(criteria).map(([field, value]) => `${field} "${value}"`);
    // Echo the MARC code actually sent upstream, not the caller's input — an echo
    // asserting a filter value that was never applied is worse than no echo. The
    // service already normalized (and rejected unmappable codes) above, so this
    // lookup cannot throw here.
    if (input.language) filters.push(`language "${normalizeLanguageCode(input.language)}"`);
    const queryEcho = filters.length > 1 ? filters.join(', ') : undefined;

    // Only echo when there is an effective echo value — keying `queryEcho: undefined`
    // survives the enrichment parse and renders a literal "undefined" in the trailer.
    if (queryEcho !== undefined) ctx.enrich({ queryEcho });
    // Always the upstream match count, including on an empty page: an over-paged
    // request matched works, and reporting 0 would misdirect the correction.
    ctx.enrich.total(result.total);

    const clampNotice = paginationLimitNotice(
      input.limit,
      limit,
      result.offset,
      result.works.length,
      result.total,
    );
    const unknownAvailability = result.availabilityUnknown;
    let notice = composeNotices(
      clampNotice,
      unknownAvailability &&
        `Availability is unknown for ${unknownAvailability.length === 1 ? 'work' : `${unknownAvailability.length} works`} ${unknownAvailability.join(', ')}: the availability lookup did not complete, so missing availability there does not mean none exists. Retry the search to fetch it.`,
    );
    if (result.works.length === 0) {
      if (result.total > 0) {
        notice = composeNotices(
          emptyPageNotice(
            result.offset,
            result.total,
            `${result.total} works matched`,
            'the search criteria themselves matched',
          ),
          clampNotice,
        );
      } else {
        // `filters` is never empty here: a search without a criterion failed above.
        notice = composeNotices(
          `No works matched ${escapeMarkdownInline(filters.join(', '))}. Try broader or different terms.`,
          clampNotice,
        );
      }
    }

    const combined = composeNotices(notice, ...filterWarnings(criteria));
    if (combined) ctx.enrich.notice(combined);

    return { total: result.total, offset: result.offset, works: result.works };
  },

  format: (result) => {
    const lines: string[] = [];
    lines.push(
      `**Total results:** ${result.total} | **Offset:** ${result.offset} | **Returned:** ${result.works.length}`,
    );

    for (const work of result.works) {
      lines.push('');
      lines.push(
        work.title.includes('\n') || work.title.includes('\r')
          ? `**Title:** ${escapeMarkdownInline(work.title)}`
          : `## ${work.title ? escapeMarkdownInline(work.title) : NO_TITLE}`,
      );
      if (work.title === '') lines.push('**Title:** ""');
      lines.push(formatIndexIdentity(work));
      if (work.matching_edition_count !== undefined)
        lines.push(`**Matching editions (provider count):** ${work.matching_edition_count}`);
      if (work.matching_edition) {
        const edition = work.matching_edition;
        lines.push(`**Selected edition ID:** ${escapeMarkdownInline(edition.edition_id)}`);
        if (edition.title !== undefined)
          lines.push(`**Selected edition title:** ${escapeMarkdownInline(edition.title)}`);
        if (edition.languages !== undefined)
          lines.push(
            `**Selected edition languages:** ${edition.languages.length ? edition.languages.map(escapeMarkdownInline).join(', ') : '[]'}`,
          );
        if (edition.publishers !== undefined)
          lines.push(
            `**Selected edition publishers:** ${edition.publishers.length ? edition.publishers.map(escapeMarkdownInline).join(', ') : '[]'}`,
          );
      }
      lines.push(
        `**Authors:** ${work.author_names.length ? work.author_names.map(escapeMarkdownInline).join(', ') : '[]'}`,
      );
      lines.push(
        `**Author IDs:** ${work.author_ids.length ? work.author_ids.map(escapeMarkdownInline).join(', ') : '[]'}`,
      );
      const meta: string[] = [];
      if (work.first_publish_year != null) meta.push(`First published: ${work.first_publish_year}`);
      meta.push(`Editions: ${work.edition_count}`);
      meta.push(`E-book: ${work.ebook_access}`);
      meta.push(`Has full text: ${work.has_fulltext}`);
      if (work.ratings_average != null) meta.push(`Rating: ${work.ratings_average}`);
      if (work.ratings_count !== undefined) meta.push(`Ratings: ${work.ratings_count}`);
      lines.push(meta.join(' | '));
      if (work.cover_id != null) lines.push(`**Cover ID:** ${work.cover_id}`);
      if (work.subjects !== undefined) {
        lines.push(
          `**Subjects:** ${work.subjects.length ? work.subjects.map(escapeMarkdownInline).join(', ') : '[]'}`,
        );
      }
      lines.push(
        `**IA:** ${work.ia_identifiers.length ? work.ia_identifiers.map(escapeMarkdownInline).join(', ') : '[]'}`,
      );
      if (work.availability != null) {
        const av = work.availability;
        const avParts = [`Status: ${escapeMarkdownInline(av.status)}`];
        for (const [flag, label] of AVAILABILITY_FLAG_LABELS) {
          // An absent flag is unknown, so it is left out rather than rendered as false.
          if (av[flag] !== undefined) avParts.push(`${label}: ${av[flag]}`);
        }
        if (av.openlibrary_edition !== undefined)
          avParts.push(`Edition: ${escapeMarkdownInline(av.openlibrary_edition)}`);
        if (av.ia_identifier !== undefined)
          avParts.push(`IA: ${escapeMarkdownInline(av.ia_identifier)}`);
        lines.push(`**Availability:** ${avParts.join(' | ')}`);
      } else if (work.availability === null) {
        lines.push('**Availability:** No availability returned by Open Library.');
      }
    }

    return [{ type: 'text', text: lines.join('\n') }];
  },
});
