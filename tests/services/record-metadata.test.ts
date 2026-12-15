/**
 * @fileoverview Record metadata from Open Library JSON through tool and resource output.
 * @module tests/services/record-metadata.test
 */

import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openlibraryAuthorResource } from '@/mcp-server/resources/definitions/openlibrary-author.resource.js';
import { openlibraryWorkResource } from '@/mcp-server/resources/definitions/openlibrary-work.resource.js';
import { openlibraryGetAuthor } from '@/mcp-server/tools/definitions/openlibrary-get-author.tool.js';
import { openlibraryGetAuthorWorks } from '@/mcp-server/tools/definitions/openlibrary-get-author-works.tool.js';
import { openlibraryGetEdition } from '@/mcp-server/tools/definitions/openlibrary-get-edition.tool.js';
import { openlibraryGetEditions } from '@/mcp-server/tools/definitions/openlibrary-get-editions.tool.js';
import { openlibraryGetWork } from '@/mcp-server/tools/definitions/openlibrary-get-work.tool.js';
import { initOpenLibraryService } from '@/services/open-library/open-library-service.js';

beforeEach(() => {
  initOpenLibraryService();
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected fetch'));
});

afterEach(() => vi.restoreAllMocks());

it('preserves numeric pages separately from the catalog description', async () => {
  vi.mocked(fetch).mockResolvedValueOnce(
    Response.json({
      size: 2,
      entries: [
        { key: '/books/OL1M', number_of_pages: 712 },
        { key: '/books/OL2M', number_of_pages: null },
      ],
    }),
  );
  const result = await runToolContract(openlibraryGetEditions, { work_id: 'OL1W' });
  const { editions } = openlibraryGetEditions.output.parse(result.structuredContent);
  expect(editions[0]).toMatchObject({ edition_id: 'OL1M', page_count: 712 });
  expect(editions[1]).not.toHaveProperty('page_count');
  expect(JSON.stringify(result.content)).toContain('Pages: 712');
  expect(fetch).toHaveBeenCalledTimes(1);
});

const modified = '2026-05-15T12:06:43.530406';
const metadata = { revision: 3, latest_revision: 9, last_modified: { value: modified } };
const statement = 'lxiv, xxii, 712 pages, 1 unnumbered leaf of plates';

it.each(['list', 'detail'])('keeps independent evidence on every edition %s row', async (route) => {
  const entries = [
    { key: '/books/OL1M', number_of_pages: 712, pagination: statement, ...metadata },
    { key: '/books/OL2M', pagination: '  [iv] *leaves*  ', revision: 2 },
    { key: '/books/OL3M', number_of_pages: 13, pagination: '', last_modified: { value: modified } },
    { key: '/books/OL4M', pagination: null, revision: null, last_modified: null },
    { key: '/books/OL5M', pagination: '  ', revision: '8', last_modified: { value: '' } },
    { key: '/books/OL6M', pagination: 17, revision: -1, last_modified: { value: 4 } },
    { key: '/books/OL7M', latest_revision: 99 },
  ];
  const identifiers = entries.map((e) => e.key.slice('/books/'.length));
  const response =
    route === 'list'
      ? { size: 7, entries }
      : Object.fromEntries(entries.map((details, i) => [`OLID:${identifiers[i]}`, { details }]));
  vi.mocked(fetch).mockResolvedValueOnce(Response.json(response));
  const result =
    route === 'list'
      ? await runToolContract(openlibraryGetEditions, { work_id: 'OL1W', limit: 1000 })
      : await runToolContract(openlibraryGetEdition, { identifiers, id_type: 'olid' });
  const { editions } = (
    route === 'list' ? openlibraryGetEditions : openlibraryGetEdition
  ).output.parse(result.structuredContent);
  expect(editions[0]).toMatchObject({ pagination: statement, page_count: 712 });
  expect(editions[0]).toMatchObject({ revision: 3, last_modified: modified });
  expect(editions[0]).not.toHaveProperty('latest_revision');
  expect(editions[1]).toMatchObject({ pagination: '  [iv] *leaves*  ', revision: 2 });
  expect(editions[1]).not.toHaveProperty('page_count');
  expect(editions[1]).not.toHaveProperty('last_modified');
  expect(editions[2]).toMatchObject({ page_count: 13, last_modified: modified });
  for (const row of editions.slice(2)) {
    expect(row).not.toHaveProperty('pagination');
    expect(row).not.toHaveProperty('revision');
  }
  for (const row of editions.slice(3)) expect(row).not.toHaveProperty('last_modified');
  const text = result.content.map((block) => ('text' in block ? block.text : '')).join('\n');
  expect(text).toContain(`**Pagination:** ${statement}`);
  expect(text).toContain('**Pagination:** &#32;&#32;\\[iv\\] \\*leaves\\*&#32;&#32;');
  expect(text).toContain('Pages: 712');
  expect(text).toContain('**Revision:** 3');
  expect(text).toContain(`**Last modified:** ${modified}`);
  for (const label of ['**Pagination:**', '**Revision:**', '**Last modified:**', 'Pages: ']) {
    expect(text.split(label)).toHaveLength(3);
  }
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('keeps each bibliography entry’s own revision and modification time', async () => {
  vi.mocked(fetch).mockResolvedValueOnce(
    Response.json({
      size: 5,
      entries: [
        { key: '/works/OL1W', ...metadata },
        { key: '/works/OL2W', revision: 1 },
        { key: '/works/OL3W', latest_revision: 2 },
      ],
    }),
  );
  const result = await runToolContract(openlibraryGetAuthorWorks, {
    author_id: 'OL1A',
    offset: 2,
    limit: 3,
  });
  const { works } = openlibraryGetAuthorWorks.output.parse(result.structuredContent);
  expect(works[0]).toMatchObject({ revision: 3, last_modified: modified });
  expect(works[1]).toMatchObject({ revision: 1 });
  expect(works[1]).not.toHaveProperty('last_modified');
  expect(works[2]).not.toHaveProperty('revision');
  const text = JSON.stringify(result.content);
  expect(text).toContain('**Revision:** 3');
  expect(text).toContain('**Revision:** 1');
  expect(text).toContain(`**Last modified:** ${modified}`);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it.each(['author', 'work'])(
  'reports the canonical %s metadata on both interfaces',
  async (kind) => {
    const id = kind === 'author' ? 'OL1A' : 'OL1W';
    const key = (n: number) => `/${kind}s/OL${n}${id.at(-1)}`;
    const redirect = (n: number) => ({
      key: key(n),
      type: { key: '/type/redirect' },
      location: key(n + 1),
      revision: 55,
    });
    const record = { key: key(3), type: { key: `/type/${kind}` }, ...metadata };
    for (const value of [redirect(1), redirect(2), record]) {
      vi.mocked(fetch).mockResolvedValueOnce(Response.json(value));
    }
    const result =
      kind === 'author'
        ? await runToolContract(openlibraryGetAuthor, { author_id: id })
        : await runToolContract(openlibraryGetWork, { work_id: id });
    const expected = { revision: 3, last_modified: modified };
    expect(result.structuredContent).toMatchObject(expected);
    const text = JSON.stringify(result.content);
    expect(text).toContain('**Revision:** 3');
    expect(text).toContain(`**Last modified:** ${modified}`);
    expect(fetch).toHaveBeenCalledTimes(3);
    const uri = new URL(`openlibrary:/${key(1)}`);
    const resource =
      kind === 'author'
        ? openlibraryAuthorResource.output!.parse(
            await openlibraryAuthorResource.handler(
              { author_id: id },
              createMockContext({ uri, errors: openlibraryAuthorResource.errors }),
            ),
          )
        : openlibraryWorkResource.output!.parse(
            await openlibraryWorkResource.handler(
              { work_id: id },
              createMockContext({ uri, errors: openlibraryWorkResource.errors }),
            ),
          );
    expect(resource).toMatchObject(expected);
    // The resource reuses the tool's cached chain, including the canonical record.
    expect(fetch).toHaveBeenCalledTimes(3);
  },
);
