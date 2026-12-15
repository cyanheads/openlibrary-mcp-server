/**
 * @fileoverview Open Library search ratings, from the HTTP response to both MCP surfaces.
 * @module tests/services/search-ratings.test
 */

import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openlibrarySearchAuthors } from '@/mcp-server/tools/definitions/openlibrary-search-authors.tool.js';
import { openlibrarySearchBooks } from '@/mcp-server/tools/definitions/openlibrary-search-books.tool.js';
import { initOpenLibraryService } from '@/services/open-library/open-library-service.js';

describe('search ratings', () => {
  beforeEach(() => initOpenLibraryService());
  afterEach(() => vi.restoreAllMocks());

  it('describes the distinction between rank and mean in the sort schema', () => {
    const description = openlibrarySearchBooks.input.shape.sort.description;
    expect(description).toContain('ratings_sortable');
    expect(description).toContain('ratings_average');
  });

  it('selects counts beside averages and preserves sparse book ratings independently', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      Response.json({
        numFound: 5,
        start: 0,
        docs: [
          { key: '/works/OL1W', ratings_count: 0, ratings_average: 0 },
          { key: '/works/OL2W', ratings_count: 59, ratings_average: 4.2711864 },
          { key: '/works/OL3W', ratings_count: 1 },
          { key: '/works/OL4W', ratings_average: 5 },
          { key: '/works/OL5W' },
        ],
      }),
    );
    const result = await runToolContract(openlibrarySearchBooks, {
      title: 'The Left Hand of Darkness',
    });
    expect(fetch).toHaveBeenCalledOnce();
    const params = new URL(String(fetch.mock.calls[0]?.[0])).searchParams;
    expect(params.get('fields')?.split(',')).toEqual(
      expect.arrayContaining(['ratings_count', 'ratings_average', 'editions.key']),
    );
    const works = openlibrarySearchBooks.output.parse(result.structuredContent).works;
    expect(works[0]).toMatchObject({ ratings_count: 0 });
    expect(works[0]).not.toHaveProperty('ratings_average');
    expect(works[1]).toMatchObject({ ratings_count: 59, ratings_average: 4.2711864 });
    expect(works[2]).toMatchObject({ ratings_count: 1 });
    expect(works[2]).not.toHaveProperty('ratings_average');
    expect(works[3]).toMatchObject({ ratings_average: 5 });
    expect(works[3]).not.toHaveProperty('ratings_count');
    expect(works[4]).not.toHaveProperty('ratings_average');
    expect(works[4]).not.toHaveProperty('ratings_count');
    const text = JSON.stringify(result.content);
    expect(text.match(/Ratings: \d+/g)).toEqual(['Ratings: 0', 'Ratings: 59', 'Ratings: 1']);
    expect(text.match(/Rating: [\d.]+/g)).toEqual(['Rating: 4.2711864', 'Rating: 5']);
  });

  it('keeps explicit author counts and omits unknown or out-of-scale values', async () => {
    const docs = [
      { ratings_count: 0, ratings_average: 0 },
      { ratings_count: 241, ratings_average: 4.26556 },
      { ratings_count: 0, ratings_average: 4 },
      { ratings_count: 2, ratings_average: 0.9 },
      { ratings_count: 3, ratings_average: 5.1 },
      { ratings_count: null, ratings_average: 1 },
      { ratings_count: -1, ratings_average: null },
      { ratings_count: 1.5, ratings_average: '4' },
      {},
    ].map((ratings, i) => ({ key: `OL${i + 1}A`, work_count: 1, ...ratings }));
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ numFound: 9, docs }));
    const result = await runToolContract(openlibrarySearchAuthors, { query: 'Butler' });
    const authors = openlibrarySearchAuthors.output.parse(result.structuredContent).authors;
    expect(authors[1]).toMatchObject({ ratings_count: 241, ratings_average: 4.26556 });
    expect(authors[5]).toMatchObject({ ratings_average: 1 });
    for (const i of [0, 2, 3, 4, 6, 7, 8]) expect(authors[i]).not.toHaveProperty('ratings_average');
    for (const i of [5, 6, 7, 8]) expect(authors[i]).not.toHaveProperty('ratings_count');
    expect(authors[0]).toMatchObject({ ratings_count: 0 });
    const text = JSON.stringify(result.content);
    expect(text.match(/Ratings: \d+/g)).toEqual([
      'Ratings: 0',
      'Ratings: 241',
      'Ratings: 0',
      'Ratings: 2',
      'Ratings: 3',
    ]);
    expect(text.match(/Rating: [\d.]+/g)).toEqual(['Rating: 4.26556', 'Rating: 1']);
  });

  it('forwards rating sort and preserves provider order and precision even on a later page', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      Response.json({
        numFound: 20,
        start: 3,
        docs: [
          { key: '/works/OL17091839W', title: 'The Martian', ratings_average: 4.3960114 },
          { key: '/works/OL17332479W', title: 'Six of Crows', ratings_average: 4.5416665 },
        ],
      }),
    );
    const result = await runToolContract(openlibrarySearchBooks, {
      subject: 'science fiction',
      sort: 'rating',
      offset: 3,
      limit: 2,
    });
    const params = new URL(String(fetch.mock.calls[0]?.[0])).searchParams;
    expect(params.get('sort')).toBe('rating');
    expect(params.get('offset')).toBe('3');
    expect(result.structuredContent).toMatchObject({
      works: [
        { work_id: 'OL17091839W', ratings_average: 4.3960114 },
        { work_id: 'OL17332479W', ratings_average: 4.5416665 },
      ],
    });
    expect(JSON.stringify(result.content)).toMatch(/Rating: 4\.3960114.*Rating: 4\.5416665/);
  });
});
