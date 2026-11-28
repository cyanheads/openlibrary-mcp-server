/**
 * @fileoverview The search-criterion rules for the search tools: what counts as absent, what is
 * sent as given, which works-search terms are refused for a leading wildcard, and that both checks
 * stay linear in caller-sized text.
 * @module tests/services/search-criteria.test
 */

import { describe, expect, it } from 'vitest';
import {
  bookSearchCriteria,
  findLeadingWildcard,
  isBlank,
} from '@/services/open-library/search-criteria.js';
import { expectLinearTime } from '../timing.js';

describe('bookSearchCriteria', () => {
  it('keeps non-blank values exactly as given, in request order', () => {
    expect(
      Object.entries(
        bookSearchCriteria({ isbn: ' 978-0 ', title: ' faust ', query: ' ab', author: undefined }),
      ),
    ).toEqual([
      ['query', ' ab'],
      ['title', ' faust '],
      ['isbn', ' 978-0 '],
    ]);
  });

  it('treats an isbn of hyphens and whitespace as blank, and hyphens elsewhere as text', () => {
    expect(bookSearchCriteria({ isbn: ' -\t- ', title: '-' })).toEqual({ title: '-' });
  });

  it.each(['', ' ', '\t\r\n', ' '])('reads %j as blank', (value) => {
    expect(isBlank(value)).toBe(true);
  });

  it.each([
    ['one long line ending in a break', (size: number) => `${'§1 x'.repeat(size / 4)}\ny`],
    ['breaks throughout', (size: number) => '  \r\n'.repeat(size / 4)],
    ['a long digit run', (size: number) => '7'.repeat(size)],
    ['a run of hyphens', (size: number) => '-'.repeat(size)],
    ['nested openers', (size: number) => '<a'.repeat(size / 2)],
  ])(
    'reads every criterion of %s in linear time',
    (_shape, make) => {
      expectLinearTime(make, (text) =>
        bookSearchCriteria({
          query: text,
          title: text,
          author: text,
          subject: text,
          publisher: text,
          isbn: text,
        }),
      );
    },
    0,
  );
});

describe('findLeadingWildcard', () => {
  it.each([
    // Unfielded, and a leading +, -, or ( does not hide it.
    ['*story', '*story'],
    ['love *story*', '*story*'],
    ['story *love', '*love'],
    ['love OR *story', '*story'],
    ['-*story', '*story'],
    ['+*story', '*story'],
    ['(*story)', '*story'],
    ['*:*', '*:*'],
    ['*:story', '*:story'],
    ['***', '***'],
    [' *s', '*s'],
    // A phrase ends a field's binding, so the term after it is unfielded.
    ['title:"love" *story', '*story'],
    // A field governs the bare words after it only until something else intervenes.
    ['subject:love -*story', '*story'],
    ['subject:love "a phrase" *story', '*story'],
    ['subject:(love) *story', '*story'],
    ['(subject:love) *story', '*story'],
    ['subject:love (*story)', '*story'],
    ['subject:love NOT *story', '*story'],
    ['subject:love^2 *story', '*story'],
    ['first_publish_year:[1900 TO 1950] *story', '*story'],
    // A query that does not parse is read with every syntax character escaped.
    ['"love *story', '*story'],
    ['love *story)', '*story)'],
    // An ISBN-shaped query is an ISBN lookup only when it has no field and spells a valid ISBN.
    ['*story subject:x 9780140449136', '*story'],
    ['*fox 0140449136', '*fox'],
    ['*story 0000000000', '*story'],
  ])('refuses the query %j at %j', (query, term) => {
    expect(findLeadingWildcard({ query })).toEqual({ field: 'query', term });
  });

  it.each([
    'story*',
    '"*story"',
    '*',
    // Shorter than three characters: upstream answers 422, which invalid_search_query reports.
    '*s',
    '**',
    '*?',
    '*😀',
    // Under a field, in any case: one field's expansion can finish inside upstream's deadline.
    'title:*story',
    'Title:*story',
    'author:*ing',
    'by:*ing',
    'author_name:*ing',
    'title: *story',
    'title:love *story',
    'title:love OR *story',
    'title:(love *story)',
    'subject:love title:tale *story',
    'title:*story 9780140449136',
    'title:*',
    '?tory',
    'st?ry',
    'subject:*story',
    'publisher:*ing',
    'subject:love *story',
    'subject: love *story',
    'subject:love OR *story',
    'subject:love AND *story',
    'subject:(love *story)',
    'title:(subject:tale *story)',
    '\\*story',
    'title\\:*story',
    '*0140449136',
    'love *story 978-0-14-044913-6',
    '"*story 0140449136',
    '(*story',
    '-*story)',
  ])('sends the query %j', (query) => {
    expect(findLeadingWildcard({ query })).toBeUndefined();
  });

  // Upstream searches the title filter as a title-fielded group, which answers like title:(…).
  it.each(['*story', 'love *story*', '"love *story"', 'story*', '-*story', '*', ' \t'])(
    'sends the title %j',
    (title) => {
      expect(findLeadingWildcard({ title })).toBeUndefined();
    },
  );

  it('reads only the query', () => {
    expect(
      findLeadingWildcard({
        title: '*story',
        author: '*ing',
        subject: '*story',
        publisher: '*ing',
        isbn: '*0140449136',
      }),
    ).toBeUndefined();
    expect(findLeadingWildcard({ query: 'a *b', title: '*c' })).toEqual({
      field: 'query',
      term: '*b',
    });
  });

  it.each([
    ['one long line ending in a break', (size: number) => `${'§1 x'.repeat(size / 4)}\ny`],
    ['breaks throughout', (size: number) => '  \r\n'.repeat(size / 4)],
    ['a long digit run', (size: number) => '7'.repeat(size)],
    ['openers with no closer', (size: number) => '('.repeat(size)],
    ['nested field groups', (size: number) => 'title:('.repeat(size / 7)],
    ['an unclosed phrase', (size: number) => `"${'x '.repeat(size / 2)}`],
    ['stacked prefixes', (size: number) => `${'+-'.repeat(size / 2)}*x`],
    ['escapes', (size: number) => '\\'.repeat(size)],
    ['chained colons', (size: number) => 'a:'.repeat(size / 2)],
    ['bound fields', (size: number) => 'Subject:a *b '.repeat(size / 13)],
    ['refused terms', (size: number) => '*a '.repeat(size / 3)],
  ])(
    'scans a query and a title of %s in linear time',
    (_shape, make) => {
      expectLinearTime(make, (text) => {
        findLeadingWildcard({ query: text });
        findLeadingWildcard({ title: text });
      });
    },
    0,
  );
});
