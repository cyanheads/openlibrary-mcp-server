/**
 * @fileoverview Search-criterion policy for Open Library's search endpoints. Upstream answers a
 * whitespace-only search value with HTTP 500, and an empty one with a zero-match page, so a blank
 * value is treated as absent and a search left without any criterion is refused before a request.
 * A works-search query term that begins with `*` and reaches upstream under no field also draws an
 * HTTP 500 — searched across every default field, its expansion outruns upstream's ~10 s search
 * deadline on every attempt — so such a term is found here and refused before a request too.
 * @module services/open-library/search-criteria
 */

/**
 * The `openlibrary_search_books` inputs Open Library builds a query from, in request order.
 * `language` and `sort` only filter or order the matches; alone they match nothing.
 */
const BOOK_SEARCH_CRITERIA = ['query', 'title', 'author', 'subject', 'publisher', 'isbn'] as const;

export type BookSearchCriterion = (typeof BOOK_SEARCH_CRITERIA)[number];

/** True when a search value holds nothing but whitespace. */
export function isBlank(value: string): boolean {
  return value.trim() === '';
}

/**
 * The criteria a works search sends: each one holding more than whitespace (`isbn` more than
 * whitespace and hyphens), as given. Values stay untrimmed because upstream counts padding toward
 * its 3-character query minimum (`" ab"` matches, `"ab"` is refused).
 */
export function bookSearchCriteria(
  params: {
    readonly [K in BookSearchCriterion]?: string | undefined;
  },
): Partial<Record<BookSearchCriterion, string>> {
  const criteria: Partial<Record<BookSearchCriterion, string>> = {};
  for (const field of BOOK_SEARCH_CRITERIA) {
    const value = params[field];
    if (value !== undefined && !isBlank(field === 'isbn' ? value.replaceAll('-', '') : value))
      criteria[field] = value;
  }
  return criteria;
}

/** A works-search `query` term Open Library cannot answer. */
export interface LeadingWildcard {
  readonly field: 'query';
  /** The term as written. */
  readonly term: string;
}

/**
 * The first `query` term that begins with `*` and another character and reaches Open Library under
 * no field, where it answers HTTP 500, or `undefined` when there is none. A term under a field
 * (`title:*story`, `subject:*story`) is sent: one field's expansion can finish inside upstream's
 * deadline, so it answers 200 as often as 500, and a retry often finds it warm. The `title` filter
 * is such a fielded search, and the other criteria and a lone `*` reach upstream fine. A query
 * shorter than three characters is sent too: upstream refuses it with HTTP 422 before reading it,
 * which `invalid_search_query` reports.
 */
export function findLeadingWildcard(
  criteria: Partial<Record<BookSearchCriterion, string>>,
): LeadingWildcard | undefined {
  const { query } = criteria;
  // Upstream counts code points toward its 3-character minimum, as Python's len() does.
  if (query === undefined || [...query].length < 3) return;
  const term = queryLeadingWildcard(query);
  return term === undefined ? undefined : { field: 'query', term };
}

const SPACE = /\s/;

/**
 * The first whitespace-separated word of `text` that begins with `*` and another character. This
 * is how Open Library reads a `query` it cannot parse: it escapes every query-syntax character but
 * `*`, field colons included, so every word is unfielded.
 */
function plainLeadingWildcard(text: string): string | undefined {
  let start = -1;
  for (let i = 0; i <= text.length; i++) {
    if (i < text.length && !SPACE.test(text.charAt(i))) {
      if (start < 0) start = i;
      continue;
    }
    if (start >= 0 && i - start >= 2 && text.charAt(start) === '*') return text.slice(start, i);
    start = -1;
  }
  return;
}

/**
 * The first leading-wildcard term Open Library would search for in a `query`. Upstream parses the
 * query and falls back to the escaped reading when it cannot; it also turns a query with no field
 * whose digits and X's spell an ISBN into an ISBN lookup, which carries no wildcard.
 */
function queryLeadingWildcard(query: string): string | undefined {
  const scan = scanQuery(query);
  if (scan === undefined) return isIsbnShaped(query) ? undefined : plainLeadingWildcard(query);
  if (scan.term === undefined || (!scan.fielded && isIsbnShaped(query))) return;
  return scan.term;
}

/**
 * One pass over a query in Open Library's Lucene dialect, returning its first unfielded
 * leading-wildcard term and whether it names a field, or `undefined` when its quotes or
 * parentheses do not balance. Quoted phrases are skipped. A `field:` prefix governs its own
 * expression and, as upstream binds it, each bare word after it until a phrase, a group, a `+`/`-`
 * prefix, a boost, a range, `NOT`, or another field intervenes; `AND`/`OR` do not interrupt it. A
 * group takes the field it is prefixed with, or the one around it.
 */
function scanQuery(query: string): { term?: string; fielded: boolean } | undefined {
  /** A parenthesized group: the field binding its bare words, the field it takes, its parent. */
  interface Group {
    bound: string | undefined;
    readonly field: string | undefined;
    readonly parent?: Group;
  }
  let group: Group = { field: undefined, bound: undefined };
  let pending: string | undefined;
  let fielded = false;
  let term: string | undefined;
  let i = 0;
  while (i < query.length) {
    if (SPACE.test(query.charAt(i))) {
      i++;
      continue;
    }
    let prefixed = false;
    while (
      (query.charAt(i) === '+' || query.charAt(i) === '-') &&
      i + 1 < query.length &&
      !SPACE.test(query.charAt(i + 1))
    ) {
      prefixed = true;
      i++;
    }
    const opener = query.charAt(i);
    if (opener === '"') {
      i++;
      while (i < query.length && query.charAt(i) !== '"') i += query.charAt(i) === '\\' ? 2 : 1;
      if (i >= query.length) return;
      i++;
      pending = undefined;
      group.bound = undefined;
      continue;
    }
    if (opener === '(') {
      group.bound = undefined;
      group = { field: pending ?? group.field, bound: undefined, parent: group };
      pending = undefined;
      i++;
      continue;
    }
    if (opener === ')') {
      if (group.parent === undefined || pending !== undefined) return;
      group = group.parent;
      i++;
      continue;
    }

    const start = i;
    let colon = -1;
    let boosted = false;
    for (; i < query.length; i++) {
      const char = query.charAt(i);
      if (char === '\\') {
        i++;
        continue;
      }
      if (SPACE.test(char) || char === '(' || char === ')' || char === '"') break;
      if (char === ':' && colon < 0) colon = i;
      else if (char === '^') boosted = true;
    }
    const end = Math.min(i, query.length);
    const word = query.slice(start, end);
    /** A word upstream binds to the field before it: unprefixed, unboosted, not a range. */
    const bare = !prefixed && !boosted && !'[{'.includes(word.charAt(0));

    if (word.charAt(0) !== '*' && colon > start) {
      fielded = true;
      const name = query.slice(start, colon).toLowerCase();
      if (colon + 1 === end) {
        pending = name;
        continue;
      }
      group.bound = bare && !'[{'.includes(query.charAt(colon + 1)) ? name : undefined;
    } else {
      const field = pending ?? (bare ? (group.bound ?? group.field) : group.field);
      if (word.charAt(0) === '*' && word.length >= 2 && field === undefined) term ??= word;
      if (pending !== undefined) group.bound = bare ? pending : undefined;
      else if (!bare || word === 'NOT') group.bound = undefined;
    }
    pending = undefined;
  }
  if (group.parent !== undefined || pending !== undefined) return;
  return term === undefined ? { fielded } : { term, fielded };
}

/**
 * True when the digits and X's of `text` spell an ISBN as the isbnlib `canonical` Open Library
 * applies reads them: 10 or 13 characters, an X only as the tenth, a lower-case x only last, and
 * not all zeros.
 */
function isIsbnShaped(text: string): boolean {
  let isbn = '';
  for (const char of text) {
    if ((char < '0' || char > '9') && char !== 'X' && char !== 'x') continue;
    if (isbn.length === 13) return false;
    isbn += char;
  }
  if (isbn.endsWith('x')) isbn = `${isbn.slice(0, -1)}X`;
  if (isbn.length !== 10 && isbn.length !== 13) return false;
  const x = isbn.indexOf('X');
  return (x === -1 || x === 9) && !isbn.includes('x') && !/^0+X?$/.test(isbn);
}
