/**
 * @fileoverview Startup policy, page boundaries, and exactly-once clamp telemetry.
 * @module tests/tools/limit-policy.test
 */

import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from '@cyanheads/mcp-ts-core';
import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { openlibraryGetEditions } from '@/mcp-server/tools/definitions/openlibrary-get-editions.tool.js';
import { openlibraryGetSubject } from '@/mcp-server/tools/definitions/openlibrary-get-subject.tool.js';
import { openlibrarySearchAuthors } from '@/mcp-server/tools/definitions/openlibrary-search-authors.tool.js';
import { openlibrarySearchBooks } from '@/mcp-server/tools/definitions/openlibrary-search-books.tool.js';
import { initOpenLibraryService } from '@/services/open-library/open-library-service.js';

const telemetry = vi.hoisted(() => ({ add: vi.fn(), create: vi.fn() }));
vi.mock('@cyanheads/mcp-ts-core/utils', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  createCounter: telemetry.create.mockImplementation(() => ({ add: telemetry.add })),
}));

describe('limit policy', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
    telemetry.create.mockClear();
    telemetry.add.mockClear();
  });

  it.each([true, false])(
    'preserves lower and finite integer bounds with clamping=%s',
    async (enabled) => {
      vi.stubEnv('OPENLIBRARY_CLAMP_LIMITS', String(enabled));
      const { paginationLimit } = await import('@/mcp-server/tools/limit-policy.js');
      const schema = paginationLimit(20);
      for (const invalid of [
        0,
        -1,
        1.5,
        Number.NaN,
        Number.POSITIVE_INFINITY,
        Number.NEGATIVE_INFINITY,
        Number.MAX_SAFE_INTEGER + 1,
        '2',
        null,
      ]) {
        expect(schema.safeParse(invalid).success).toBe(false);
      }
      expect(schema.parse(undefined)).toBe(20);
      expect(schema.parse(1)).toBe(1);
      expect(schema.parse(100)).toBe(100);
      expect(schema.safeParse(101).success).toBe(enabled);
      expect(z.toJSONSchema(schema).maximum).toBe(enabled ? Number.MAX_SAFE_INTEGER : 100);
    },
  );

  it('records exactly once per shortened request and composes every notice', async () => {
    const {
      applyPaginationLimit,
      paginationLimitNotice,
      composeNotices,
      AUTHOR_SEARCH_PAGE_CEILING,
      PAGE_CEILING,
      INSIDE_PAGE_CEILING,
    } = await import('@/mcp-server/tools/limit-policy.js');
    expect(PAGE_CEILING).toBe(1000);
    expect(AUTHOR_SEARCH_PAGE_CEILING).toBe(2500);
    expect(INSIDE_PAGE_CEILING).toBe(100);
    const ctx = createMockContext();
    const log = vi.spyOn(ctx.log, 'notice');
    expect(telemetry.create).not.toHaveBeenCalled();
    expect(
      applyPaginationLimit(2500, AUTHOR_SEARCH_PAGE_CEILING, 'openlibrary_search_authors', ctx),
    ).toBe(2500);
    expect(
      applyPaginationLimit(101, AUTHOR_SEARCH_PAGE_CEILING, 'openlibrary_search_authors', ctx),
    ).toBe(101);
    expect(applyPaginationLimit(100, 100, 'openlibrary_search_inside', ctx)).toBe(100);
    expect(telemetry.create).not.toHaveBeenCalled();
    expect(
      applyPaginationLimit(2501, AUTHOR_SEARCH_PAGE_CEILING, 'openlibrary_search_authors', ctx),
    ).toBe(2500);
    expect(log).toHaveBeenCalledExactlyOnceWith('Applied Open Library request limit', {
      tool: 'openlibrary_search_authors',
      requested: 2501,
      applied: 2500,
    });
    expect(telemetry.create).toHaveBeenCalledTimes(1);
    expect(telemetry.add).toHaveBeenCalledExactlyOnceWith(1, {
      tool: 'openlibrary_search_authors',
    });
    expect(applyPaginationLimit(101, 100, 'openlibrary_search_inside', ctx)).toBe(100);
    expect(log).toHaveBeenLastCalledWith('Applied Open Library request limit', {
      tool: 'openlibrary_search_inside',
      requested: 101,
      applied: 100,
    });
    expect(telemetry.add).toHaveBeenLastCalledWith(1, { tool: 'openlibrary_search_inside' });
    expect(telemetry.add).toHaveBeenCalledTimes(2);

    expect(paginationLimitNotice(1001, 1000, 20, 1000, 5000)).toBe(
      'Requested limit 1001; applied limit 1000. Next offset: 1020.',
    );
    expect(paginationLimitNotice(101, 100, 20, 7, 900)).toBe(
      'Requested limit 101; applied limit 100. Next offset: 27.',
    );
    // A page that reaches the end, or an empty one at or past it, has no next offset to name.
    expect(paginationLimitNotice(1001, 1000, 4000, 1000, 5000)).toBe(
      'Requested limit 1001; applied limit 1000.',
    );
    expect(paginationLimitNotice(1001, 1000, 20, 0, 20)).toBe(
      'Requested limit 1001; applied limit 1000.',
    );
    expect(paginationLimitNotice(1001, 1000, 5000, 0, 161)).toBe(
      'Requested limit 1001; applied limit 1000.',
    );
    expect(paginationLimitNotice(101, 101, 20, 7, 900)).toBeUndefined();
    expect(paginationLimitNotice(1000, 1000, 20, 7, 900)).toBeUndefined();
    expect(
      composeNotices(undefined, 'Merged author.', paginationLimitNotice(1001, 1000, 20, 7, 900)),
    ).toBe('Merged author. Requested limit 1001; applied limit 1000. Next offset: 27.');
    expect(composeNotices(undefined)).toBeUndefined();
  });

  it('words the past-end disclosure once for every page tool', async () => {
    const { emptyPageNotice } = await import('@/mcp-server/tools/limit-policy.js');
    expect(
      emptyPageNotice(5000, 161, '161 works matched', 'the search criteria themselves matched'),
    ).toBe(
      'Offset 5000 is past the end of the result set — 161 works matched, so the last offset that returns a result is 160. Retry with a lower offset; the search criteria themselves matched.',
    );
    expect(emptyPageNotice(1, 1, '1 edition belongs to OL1W')).toBe(
      'Offset 1 is past the end of the result set — 1 edition belongs to OL1W, so the last offset that returns a result is 0. Retry with a lower offset.',
    );
  });
});

const page = { offset: 2, limit: 2501 };
it.each([
  {
    name: 'authors',
    body: { numFound: 10, docs: [] },
    run: () => runToolContract(openlibrarySearchAuthors, { query: 'Austen', ...page }),
  },
  {
    name: 'books',
    body: { numFound: 10, start: 2, docs: [] },
    run: () => runToolContract(openlibrarySearchBooks, { title: 'Emma', ...page }),
  },
  {
    name: 'subjects',
    body: { work_count: 10, works: [] },
    run: () => runToolContract(openlibraryGetSubject, { subject: 'Mystery', ...page }),
  },
  {
    name: 'editions',
    body: { size: 10, entries: [] },
    run: () => runToolContract(openlibraryGetEditions, { work_id: 'OL1W', ...page }),
  },
])('retries an empty page within the $name count without looping', async ({ body, run }) => {
  initOpenLibraryService();
  using spy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json(body));
  const result = await run();
  expect(spy).toHaveBeenCalledOnce();
  expect(result.structuredContent).toMatchObject({ offset: 2, totalCount: 10 });
  for (const surface of [
    JSON.stringify(result.structuredContent),
    JSON.stringify(result.content),
  ]) {
    expect(surface).toContain('applied limit');
    expect(surface).toContain('Retry the same page');
    expect(surface).not.toMatch(/past the end|Next offset/);
  }
});

describe('real runtime startup policy', () => {
  const project = fileURLToPath(new URL('../../', import.meta.url));
  let scratchRoot: string;
  let bundle: string;
  let server: string;

  beforeAll(() => {
    scratchRoot = mkdtempSync(join(tmpdir(), 'openlibrary-limit-policy-'));
    const built = mkdtempSync(join(scratchRoot, 'startup-'));
    bundle = join(built, 'search-authors.mjs');
    server = join(built, 'index.mjs');
    symlinkSync(join(project, 'node_modules'), join(built, 'node_modules'), 'dir');
    for (const [entry, outfile] of [
      ['./src/mcp-server/tools/definitions/openlibrary-search-authors.tool.ts', bundle],
      ['./src/index.ts', server],
    ] as const) {
      execFileSync(
        'bun',
        ['build', entry, '--target=node', '--packages=external', '--outfile', outfile],
        { cwd: project, timeout: 30_000 },
      );
    }
  });

  afterAll(() => {
    rmSync(scratchRoot, { recursive: true });
  });

  for (const runtime of ['node', 'bun']) {
    it(`${runtime} loads .env before building the advertised schema`, () => {
      const cwd = mkdtempSync(join(scratchRoot, `${runtime}-false-`));
      writeFileSync(join(cwd, '.env'), 'OPENLIBRARY_CLAMP_LIMITS=false\n');
      const env = { ...process.env };
      delete env.OPENLIBRARY_CLAMP_LIMITS;
      // Exercise the failing assertion in the same process without importing the server twice.
      const script = `import assert from 'node:assert/strict'; const {openlibrarySearchAuthors:t}=await import(${JSON.stringify(bundle)}); assert.throws(() => assert.equal(1, 2), {code:'ERR_ASSERTION'}); assert.equal(t.input.safeParse({query:'x',limit:101}).success, false, 'Expected disabled clamp rejection'); assert.equal(t.input.safeParse({query:'x',limit:100}).success, true, 'Expected limit100 acceptance');`;
      const result = spawnSync(runtime, ['--input-type=module', '-e', script], {
        cwd,
        env,
        encoding: 'utf8',
        timeout: 10_000,
      });
      expect(result.stderr).toBe('');
      expect(result.status).toBe(0);
    });

    it(`${runtime} names a malformed clamp setting`, () => {
      const cwd = mkdtempSync(join(scratchRoot, `${runtime}-invalid-`));
      writeFileSync(join(cwd, '.env'), 'OPENLIBRARY_CLAMP_LIMITS=perhaps\n');
      const env = { ...process.env };
      delete env.OPENLIBRARY_CLAMP_LIMITS;
      const result = spawnSync(
        runtime,
        ['--input-type=module', '-e', `await import(${JSON.stringify(bundle)})`],
        { cwd, env, encoding: 'utf8', timeout: 10_000 },
      );
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('OPENLIBRARY_CLAMP_LIMITS');
    });

    // Tool definitions read server config on import, before createApp() opens its
    // startup boundary; a .env that cannot be loaded must still stop startup there.
    it(`${runtime} stops startup on an unreadable .env with the configuration banner`, () => {
      const cwd = mkdtempSync(join(scratchRoot, `${runtime}-unreadable-`));
      mkdirSync(join(cwd, '.env'));
      const env: NodeJS.ProcessEnv = { ...process.env, MCP_TRANSPORT_TYPE: 'stdio' };
      delete env.OPENLIBRARY_CLAMP_LIMITS;
      const result = spawnSync(runtime, [server], {
        cwd,
        env,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 10_000,
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('Configuration error — server failed to start');
      expect(result.stderr).toContain('Failed to load .env from the working directory.');
    });
  }
});
