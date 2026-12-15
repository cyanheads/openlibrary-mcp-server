<div align="center">
  <h1>@cyanheads/openlibrary-mcp-server</h1>
  <p><b>Search books and authors, fetch editions, browse subjects, and resolve cover images from Open Library via MCP. STDIO or Streamable HTTP.</b>
  <div>10 Tools • 2 Catalog Resources • 1 Agent Skill</div>
  </p>
</div>

<div align="center">

[![Version](https://img.shields.io/badge/Version-0.4.4-blue.svg?style=flat-square)](./CHANGELOG.md) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![Docker](https://img.shields.io/badge/Docker-ghcr.io-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/users/cyanheads/packages/container/package/openlibrary-mcp-server) [![MCP SDK](https://img.shields.io/badge/MCP%20SDK-^2.5.0-green.svg?style=flat-square)](https://modelcontextprotocol.io/) [![npm](https://img.shields.io/npm/v/@cyanheads/openlibrary-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/openlibrary-mcp-server) [![TypeScript](https://img.shields.io/badge/TypeScript-^7.0.2-3178C6.svg?style=flat-square)](https://www.typescriptlang.org/) [![Bun](https://img.shields.io/badge/Bun-v1.4.4-blueviolet.svg?style=flat-square)](https://bun.sh/)

</div>

<div align="center">

[![Install in Claude Desktop](https://img.shields.io/badge/Install_in-Claude_Desktop-D97757?style=for-the-badge&logo=anthropic&logoColor=white)](https://github.com/cyanheads/openlibrary-mcp-server/releases/latest/download/openlibrary-mcp-server.mcpb) [![Install in Codex](https://img.shields.io/badge/Install_in-Codex-000000?style=for-the-badge&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyByb2xlPSJpbWciIHZpZXdCb3g9IjAgMCAyNCAyNCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48dGl0bGU%2BT3BlbkFJPC90aXRsZT48cGF0aCBmaWxsPSJ3aGl0ZSIgZD0iTTIyLjI4MTkgOS44MjExYTUuOTg0NyA1Ljk4NDcgMCAwIDAtLjUxNTctNC45MTA4IDYuMDQ2MiA2LjA0NjIgMCAwIDAtNi41MDk4LTIuOUE2LjA2NTEgNi4wNjUxIDAgMCAwIDQuOTgwNyA0LjE4MThhNS45ODQ3IDUuOTg0NyAwIDAgMC0zLjk5NzcgMi45IDYuMDQ2MiA2LjA0NjIgMCAwIDAgLjc0MjcgNy4wOTY2IDUuOTggNS45OCAwIDAgMCAuNTExIDQuOTEwNyA2LjA1MSA2LjA1MSAwIDAgMCA2LjUxNDYgMi45MDAxQTUuOTg0NyA1Ljk4NDcgMCAwIDAgMTMuMjU5OSAyNGE2LjA1NTcgNi4wNTU3IDAgMCAwIDUuNzcxOC00LjIwNTggNS45ODk0IDUuOTg5NCAwIDAgMCAzLjk5NzctMi45MDAxIDYuMDU1NyA2LjA1NTcgMCAwIDAtLjc0NzUtNy4wNzI5em0tOS4wMjIgMTIuNjA4MWE0LjQ3NTUgNC40NzU1IDAgMCAxLTIuODc2NC0xLjA0MDhsLjE0MTktLjA4MDQgNC43NzgzLTIuNzU4MmEuNzk0OC43OTQ4IDAgMCAwIC4zOTI3LS42ODEzdi02LjczNjlsMi4wMiAxLjE2ODZhLjA3MS4wNzEgMCAwIDEgLjAzOC4wNTJ2NS41ODI2YTQuNTA0IDQuNTA0IDAgMCAxLTQuNDk0NSA0LjQ5NDR6bS05LjY2MDctNC4xMjU0YTQuNDcwOCA0LjQ3MDggMCAwIDEtLjUzNDYtMy4wMTM3bC4xNDIuMDg1MiA0Ljc4MyAyLjc1ODJhLjc3MTIuNzcxMiAwIDAgMCAuNzgwNiAwbDUuODQyOC0zLjM2ODV2Mi4zMzI0YS4wODA0LjA4MDQgMCAwIDEtLjAzMzIuMDYxNUw5Ljc0IDE5Ljk1MDJhNC40OTkyIDQuNDk5MiAwIDAgMS02LjE0MDgtMS42NDY0ek0yLjM0MDggNy44OTU2YTQuNDg1IDQuNDg1IDAgMCAxIDIuMzY1NS0xLjk3MjhWMTEuNmEuNzY2NC43NjY0IDAgMCAwIC4zODc5LjY3NjVsNS44MTQ0IDMuMzU0My0yLjAyMDEgMS4xNjg1YS4wNzU3LjA3NTcgMCAwIDEtLjA3MSAwbC00LjgzMDMtMi43ODY1QTQuNTA0IDQuNTA0IDAgMCAxIDIuMzQwOCA3Ljg3MnptMTYuNTk2MyAzLjg1NThMMTMuMTAzOCA4LjM2NCAxNS4xMTkyIDcuMmEuMDc1Ny4wNzU3IDAgMCAxIC4wNzEgMGw0LjgzMDMgMi43OTEzYTQuNDk0NCA0LjQ5NDQgMCAwIDEtLjY3NjUgOC4xMDQydi01LjY3NzJhLjc5Ljc5IDAgMCAwLS40MDctLjY2N3ptMi4wMTA3LTMuMDIzMWwtLjE0Mi0uMDg1Mi00Ljc3MzUtMi43ODE4YS43NzU5Ljc3NTkgMCAwIDAtLjc4NTQgMEw5LjQwOSA5LjIyOTdWNi44OTc0YS4wNjYyLjA2NjIgMCAwIDEgLjAyODQtLjA2MTVsNC44MzAzLTIuNzg2NmE0LjQ5OTIgNC40OTkyIDAgMCAxIDYuNjgwMiA0LjY2ek04LjMwNjUgMTIuODYzbC0yLjAyLTEuMTYzOGEuMDgwNC4wODA0IDAgMCAxLS4wMzgtLjA1NjdWNi4wNzQyYTQuNDk5MiA0LjQ5OTIgMCAwIDEgNy4zNzU3LTMuNDUzN2wtLjE0Mi4wODA1TDguNzA0IDUuNDU5YS43OTQ4Ljc5NDggMCAwIDAtLjM5MjcuNjgxM3ptMS4wOTc2LTIuMzY1NGwyLjYwMi0xLjQ5OTggMi42MDY5IDEuNDk5OHYyLjk5OTRsLTIuNTk3NCAxLjQ5OTctMi42MDY3LTEuNDk5N1oiLz48L3N2Zz4%3D)](https://developers.openai.com/codex/mcp) [![Install in GitHub Copilot](https://img.shields.io/badge/Install_in-GitHub_Copilot-000000?style=for-the-badge&logo=githubcopilot&logoColor=white)](https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22openlibrary-mcp-server%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40cyanheads%2Fopenlibrary-mcp-server%22%5D%7D)

[![Framework](https://img.shields.io/badge/Built%20on-@cyanheads/mcp--ts--core-67E8F9?style=flat-square)](https://www.npmjs.com/package/@cyanheads/mcp-ts-core)

**Public Hosted Server:** [https://openlibrary.caseyjhand.com/mcp](https://openlibrary.caseyjhand.com/mcp)

</div>

---

## Overview

Open Library's catalog of 20M+ books, editions, authors, and subjects, plus full-text search inside Internet Archive's scanned books. Search and browse, drill from a work into its editions or an author into their works, and construct cover image URLs.

### Tools

| Tool | Description |
|:---|:---|
| `openlibrary_search_books` | Catalog search with field filters (title, author, subject, publisher, ISBN, language), a provider-selected edition, pagination, and optional live reading availability |
| `openlibrary_get_work` | Fetch a work by Open Library Work ID (OL…W) — title, description, subjects, cover IDs, and author IDs |
| `openlibrary_get_editions` | List editions of a work — publishers, languages, formats, ISBNs, print run details, and edition-level credits (author IDs, subtitle, by-statement, translators and other contributors) |
| `openlibrary_get_edition` | Resolve up to 50 distinct identifiers per call by ISBN-10, ISBN-13, OCLC, LCCN, or Open Library Edition ID (OL…M), reporting misses and unprocessed identifiers |
| `openlibrary_search_authors` | Search authors by name — returns Author IDs, birth/death dates, top works, and subject associations |
| `openlibrary_get_author` | Fetch author detail by Open Library Author ID (OL…A) — bio, dates, photo IDs, and linked identifiers from Wikidata, VIAF, ISNI, Goodreads, and LibraryThing |
| `openlibrary_get_author_works` | List works by an author — titles, cover IDs, and Work OLIDs for drilling into editions or details |
| `openlibrary_get_subject` | Browse works by subject tag — returns matching works with edition counts and cover IDs plus the total work count |
| `openlibrary_search_inside` | Full-text search inside the scanned text of Internet Archive books — returns matching items with snippets |
| `openlibrary_get_cover_url` | Resolve a cover image URL for a book or author photo in S/M/L size — returns a direct HTTPS URL embeddable in markdown |

### Resources

| Resource | Description |
|:---|:---|
| `openlibrary://works/{work_id}` | Work detail by Open Library Work ID — title, description, subjects, cover IDs, and author IDs as injectable context |
| `openlibrary://authors/{author_id}` | Author detail by Open Library Author ID — name, bio, dates, photo IDs, and linked external identifiers as injectable context |

Both resources mirror data also available via `openlibrary_get_work` and `openlibrary_get_author` — useful for clients that don't surface MCP resources.

### Agent skill

[`openlibrary-guide`](./skills/openlibrary-guide/SKILL.md) covers edition selection, bibliography resolution, passage identification, and incomplete metadata. It is included in npm, Docker, and desktop bundles and served through MCP skill discovery and `skill://` resources.

## Capability reference

Paginated tools return at most 1,000 rows per call, except `openlibrary_search_authors` at 2,500 and `openlibrary_search_inside` at 100. Larger positive integer limits are clamped with a notice showing the applied limit and, when the page advances and more results remain, the next offset. If a search, subject or edition page is empty below the reported total, retry that page. `OPENLIBRARY_CLAMP_LIMITS=false` restores schema rejection above 100 rows. Text and structured output carry the same complete domain data, including arrays and numeric precision.

Catalog answers can be served from an in-process cache — records for up to 24 h, edition, author-works, and full-text pages for up to 1 h, searches and subjects for up to 15 min — while `include_availability` is always read live. Work, author and edition details, edition lists, author bibliographies and both record resources include `revision` and `last_modified` when recorded. These identify the catalog record as fetched, so a cached copy can predate the latest edit.

### `openlibrary_search_books` <sub>tool</sub>

- Free-text query with Solr field prefixes (`title:`, `author:`, `subject:`, `publisher:`, `isbn:`, `language:`, plus `key:("/works/<work_id>")`, `ia:<ia_identifier>`, `author_key:<author_id>`, `first_publish_year:[1900 TO 1950]`, `ebook_access:public`) or dedicated filter parameters; 1–1000 results per page (default 10), offset pagination
- Use `query` for free text. The Open Library API spelling `q` also works. Sending both fails before any request, even when their values match
- A search needs at least one non-blank `query`, `title`, `author`, `subject`, `publisher`, or `isbn`; blank criteria count as absent, and `language` or `sort` alone fails as `no_search_criteria` before any request
- An ISBN that becomes blank after stripping hyphens fails as `unsearchable_filter`. Omit it or supply a complete ISBN. Other unusual ISBNs and symbol-only filters can reach the index with a warning
- `sort`: `relevance` (default), `new`, `old`, `rating`, `editions`. `rating` uses Open Library’s `ratings_sortable` score, which accounts for vote count and distribution. A higher `ratings_average` can rank lower. Book and author searches report `ratings_count` when known and omit the average for unrated records
- `language` accepts a 3-letter MARC code, an ISO 639-2/T code (`deu`, `fra`, …) in any case, or a translatable 2-letter ISO code; a code that is neither a MARC code nor an Open Library language record fails as `unknown_language_code` rather than silently matching nothing. Chinese is indexed under both `chi` and `cmn`
- `include_availability` adds live Internet Archive borrow/read status, off by default. Each group of up to 100 records with scans needs one additional search request before retries. Missing flags stay absent. An incomplete lookup, including a missing row for a requested key, leaves `availability: null` and a notice naming the affected records. A record without a scan also returns `null`
- `availability.ia_identifier` identifies the scan checked, even on an error if supplied. It can differ from the selected edition’s scan. `is_printdisabled` is present only when the lookup supplies the flag without an error
- Returns work-level records with edition counts, cover IDs, subjects, and Internet Archive identifiers. Book and subject results keep the index key in `work_id`. For an OL…M key, pass the accompanying `edition_id` to `openlibrary_get_edition` with `id_type: "olid"`. Only OL…W keys work with work lookups
- Optional `matching_edition` and `matching_edition_count` preserve the Search API's selected edition and matching count. The selected edition is provider-ranked; it does not prove that every unfielded search term matches that edition
- A `*` wildcard goes at the end of a term (`story*`); a `query` term outside any field that begins with `*` (`*story`) fails as `leading_wildcard` before any request. Expanding the term across all default fields can exceed Open Library’s search deadline. Quoted phrases, fielded terms (`title:*story`, `subject:*story`), the `title` filter, and queries under three characters (which keep their 422 path to `invalid_search_query`) are sent unchanged
- `invalid_search_query` reports upstream HTTP 422 validation with recovery guidance

---

### `openlibrary_get_work` <sub>tool</sub>

- Fetch by Open Library Work ID (OL…W), optionally `/works/`-prefixed; anything else — an ISBN, an edition or author OLID — fails input validation before any request, naming `openlibrary_get_edition` (`id_type: "isbn"`) as the route from an ISBN to its work
- Returns title, description, subjects (plus place/time/people breakdowns), cover IDs, and author IDs — no author names (use `openlibrary_get_author` or `openlibrary_search_books`)
- A merged work ID stays reachable — the redirect chain is followed to the canonical record, `work_id` reports the canonical ID, and an enrichment notice names both IDs when they differ
- `not_found` when the Work ID doesn't exist or its redirect chain reaches no work

---

### `openlibrary_get_editions` <sub>tool</sub>

- List editions of a work by Work ID (OL…W), optionally `/works/`-prefixed; 1–1000 per page (default 10), offset pagination, with the requested `offset` echoed in the output; an offset at or past the total returns an empty page with a notice naming the last offset that returns a result
- Same `work_id` validation as `openlibrary_get_work` — an ISBN resolves to its work through `openlibrary_get_edition` (`id_type: "isbn"`)
- Returns ISBN-10/13, publishers, languages, numeric `page_count` and verbatim `pagination` when available independently, cover IDs, and edition OLIDs (OL…M), plus `physical_format`, `edition_name`, and the edition-level credits `subtitle`, `by_statement`, `contributors` (name and role), `contributions` (legacy credit strings), and `translated_from` (MARC language codes) when recorded, all verbatim
- A merged work ID stays reachable — the editions of the canonical work come back under its ID in `work_id`, with an enrichment notice naming both IDs; a live work costs at most one request
- `author_ids` lists the edition’s own author IDs in catalog order. An empty list means no usable IDs were recorded. For names and credits recovered from the parent work, use `openlibrary_get_edition`
- `not_found` when the Work ID doesn't exist or its redirect chain reaches no work

---

### `openlibrary_get_edition` <sub>tool</sub>

- Accepts 1–1,000 input strings, deduplicates exact strings, and processes the first 50 distinct identifiers in one upstream batch; the remainder is returned as `unprocessed` for resubmission. Every identifier shares one `id_type`: `isbn` (10 or 13 digits, an ISBN-10 may end in an `X` check digit), `oclc` (numeric), `lccn` (any non-blank string), or `olid` (OL…M). With `OPENLIBRARY_CLAMP_LIMITS=false`, the input array is limited to 50 entries
- `id` and `id_value` are accepted as aliases of `identifiers`, and a single identifier may be sent as a plain string
- Partial success: identifiers that resolve return in `editions` (request order), each row carrying its `identifier` exactly as supplied; the rest land in `unresolved` with `invalid_identifier` (malformed or blank, never sent upstream) or `not_found` (well-formed, no record) — the call fails only when nothing resolves
- Open Library answers a failure of its batch lookup exactly as it answers a miss, so an all-miss batch earns one retry before the identifiers are treated as absent
- `upstream_unavailable` (retryable) when Open Library's batch lookup itself fails — an HTTP error status other than a rate limit, or an HTML page or other body that is not JSON — so an upstream outage never reads as a missing edition
- Authors come inline — the edition's own credits, or ones marked `source: "work"` recovered from the parent work when the edition itself lists none; each distinct parent work and author is looked up once per batch; if those lookups fail, the batch still returns, and an enrichment notice names the editions whose authors are missing or shown by ID
- Returns ISBN-10/13, OCLC, LCCN, LC call numbers, publishers, all cataloged `languages`, `page_count` and `pagination` when available independently, cover IDs, parent work ID, and an Internet Archive `ebook_url` when one exists. The singular `language` remains the first cataloged language; `physical_format`, `edition_name`, and the credits `subtitle`, `by_statement`, `contributors`, `contributions`, and `translated_from` preserve the catalog's wording when present
- If no processed identifier resolves, the typed error also carries every `unprocessed` identifier in its data and recovery hint

---

### `openlibrary_search_authors` <sub>tool</sub>

- Search by name — partial and alternate names match; 1–2500 per page (default 10), offset pagination; a blank query fails as `no_search_criteria`
- Returns Author ID (OL…A), alternate names, birth/death dates, top work, indexed `work_count`, top subjects and ratings. Even with an indexed zero, check `openlibrary_get_author_works` before concluding that an author has no cataloged works. Incomplete counts fail as `incomplete_author_search`

---

### `openlibrary_get_author` <sub>tool</sub>

- Fetch by Author ID (`OL` + digits + `A`, any case), optionally prefixed with `/authors/`. For a name, use `openlibrary_search_authors` to find the ID first
- Returns bio, birth/death dates, photo IDs, and linked identifiers (Wikidata, VIAF, ISNI, Goodreads, LibraryThing)
- A merged author ID stays reachable — the response is the canonical record, and an enrichment notice names the canonical ID when it differs from the one requested
- `invalid_author_id` before any request for names, URLs, work IDs, edition IDs and other malformed values. `not_found` for empty IDs, missing records or redirects that reach no author

---

### `openlibrary_get_author_works` <sub>tool</sub>

- List works by Author ID (OL…A, in any case); 1–1000 per page (default 20), offset pagination, with the requested `offset` echoed in the output; an empty page with a positive total carries a past-end notice
- Returns title, first-publish date, cover IDs, and Work ID (OL…W) per work; for an author's works ranked by edition count, use `openlibrary_search_books` with query `author_key:<author_id>` and sort `editions`
- A merged author ID stays reachable — an enrichment notice names the canonical ID when it differs from the one requested
- The same ID checks as `openlibrary_get_author` apply. Find IDs from names with `openlibrary_search_authors`

---

### `openlibrary_get_subject` <sub>tool</sub>

- Subject name is trimmed, lowercased, and normalized from whitespace to underscores; 1–1000 per page (default 12), offset pagination, with the requested `offset` echoed in the output; an offset at or past the total carries a past-end notice
- A `place:`, `person:`, or `time:` prefix browses a place, person, or period, taking a value from `openlibrary_get_work`'s `subject_places`, `subject_people`, or `subject_times` verbatim (`place:London (England)`); whitespace after the prefix is dropped
- `invalid_subject` rejects a key with no searchable value after normalization, including an empty browse prefix. A missing or invalid count, a malformed list or a positive count without a list raises `upstream_unavailable`
- Returns Open Library’s subject echo, normalized subject key, `subject_type` (`place`, `person`, `time`, or `subject`), total work count, and per-work author names, edition count, and cover ID
- When recorded, `first_publish_year`, `has_fulltext`, `public_scan`, `ia_identifier` and `lending_edition` describe the catalog entry. Check current access with `openlibrary_search_books` using `query` of `key:("/works/<work_id>")` and `include_availability: true`
- A zero count carries a recovery notice suggesting a different word form, synonym, or broader term — subject tags are user-contributed and inconsistent

---

### `openlibrary_search_inside` <sub>tool</sub>

- Full-text search across Internet Archive's scanned book text — the only tool that answers "which book contains this passage?"; quote a phrase for an exact match, unquoted terms match independently
- Usually takes 10–30 s against the live index, far above the metadata tools — reach for it deliberately, not as a general book search
- 1–100 results per page (default 10), offset pagination; each result carries a relevance score comparable only within its own result set. The full-text index serves only its first 10,000 results: a page that would run past them is shortened. Even an exact fit warns when more hits rank beyond the window. An offset of 10000 or more fails as `offset_past_result_window`. A blank query fails as `no_search_criteria`
- Results key on Internet Archive `ia_identifier`, not Open Library work IDs — pass it to `openlibrary_search_books` as query `ia:<ia_identifier>` to reach the work and, in `matching_edition`, the edition holding that scan
- `total` and `totalCount` count hits. Pages can overlap or skip items as rankings change. Count distinct `ia_identifier` values for unique scans. A skipped hit without an identifier still consumes a position, so use the next offset in the notice when supplied
- `upstream_unavailable` (retryable) when the index answers without a result set, so a failed search never reads as "no book contains this"
- An answer the index gave only in part (a timed-out search or failed index shards) returns its hits with a notice that the matches and total may be short and a retry may return more; a partial answer with no hits never claims that no book contains the passage

---

### `openlibrary_get_cover_url` <sub>tool</sub>

- Resolves a cover or author-photo URL from `id` (numeric), `isbn` (10 or 13 digits, an ISBN-10 may end in an `X` check digit), or `olid` (OL…M for `target: "book"`, OL…A for `target: "author"`, in any case — the URL carries it upper-cased); `size` is `S`/`M`/`L` (default `M`)
- Identifiers are validated locally before any request — path separators, `..`, and control characters fail as `invalid_identifier`, and an author lookup by `isbn` fails as `invalid_target`
- The tool constructs the URL without fetching it; a returned URL does not verify that a cover exists
- Output URL is ready to embed directly as `![cover](url)`

---

### `openlibrary://works/{work_id}` <sub>resource</sub>

- Same fields as `openlibrary_get_work`, as injectable `application/json` context for a conversation about a specific book
- A work-OLID-shaped `work_id` in any case is upper-cased before the request
- `work_id` comes from `openlibrary_search_books` or `openlibrary_get_author_works`; a merged ID resolves to the canonical work, whose ID the returned `work_id` carries, and an ID that is not a work (an edition or author OLID) is not found

---

### `openlibrary://authors/{author_id}` <sub>resource</sub>

- Same fields as `openlibrary_get_author`, as injectable `application/json` context for a conversation about a specific author
- Use an `author_id` from `openlibrary_search_authors`. The resource accepts either case and returns the canonical ID after a merge. Names, work IDs and edition IDs fail locally with `invalid_author_id`

## Features

Built on [`@cyanheads/mcp-ts-core`](https://github.com/cyanheads/mcp-ts-core): stdio and Streamable HTTP transports, pluggable auth (`none` / `jwt` / `oauth`), swappable storage (`in-memory`, `filesystem`, `Supabase`, `Cloudflare KV/R2/D1`), structured logging with optional OpenTelemetry tracing.

Open Library-specific:

- Open Library Search, Search Inside (full-text), Books, Authors, and Subjects APIs, cover URL construction, and Internet Archive availability lookups
- Work → editions and author → works drill-down, with explicit OLID cross-links between tool outputs
- Configurable `User-Agent` header (`OPENLIBRARY_USER_AGENT`) identifying the server per Open Library's bot-blocking convention
- Batch edition resolution — up to 50 ISBN/OCLC/LCCN/OLID identifiers in one upstream call, with per-identifier partial-failure reporting
- In-process response cache — work, author, and edition records for up to 24 h, edition, author-works, and full-text pages for 1 h, searches and subjects for 15 min; only complete answers are stored, and availability is never cached
- Timeouts sized per endpoint class (10 s record lookups, 30 s searches, 45 s full-text) inside a 50 s retry budget, so a slow upstream is waited on and a failing one returns a classified error before a typical 60 s client timeout; gateway errors are not retried in a loop

Agent-friendly output:

- Recovery guidance on every empty result — echoes the search criteria and suggests how to broaden a query or which offset to retry
- Merged-record disclosure — `openlibrary_get_author`, `openlibrary_get_author_works`, `openlibrary_get_work`, and `openlibrary_get_editions` follow merge redirects and surface the canonical ID via an enrichment notice when a requested ID was merged
- Per-item partial failure — `openlibrary_get_edition` returns resolved editions alongside typed `unresolved` reasons instead of failing the whole batch
- Complete text and structured output, with clamp and recovery notices preserved on both surfaces

## Getting started

Add the hosted server to Claude Code — no API key required:

```sh
claude mcp add --transport http openlibrary-mcp-server https://openlibrary.caseyjhand.com/mcp
```

Or run it locally:

```sh
claude mcp add openlibrary-mcp-server -- npx -y @cyanheads/openlibrary-mcp-server
```

For other clients, add this to the MCP config file:

```json
{
  "mcpServers": {
    "openlibrary-mcp-server": {
      "command": "npx",
      "args": ["-y", "@cyanheads/openlibrary-mcp-server"]
    }
  }
}
```

For Docker or a source build, see [Running the server](#running-the-server).

## Configuration

| Variable | Description | Default |
|:---|:---|:---|
| `MCP_TRANSPORT_TYPE` | Transport: `stdio` or `http` | `stdio` |
| `MCP_HTTP_PORT` | HTTP server port | `3010` |
| `MCP_HTTP_ENDPOINT_PATH` | HTTP endpoint path where the MCP server is mounted | `/mcp` |
| `MCP_SESSION_MODE` | HTTP session posture: `stateless`, `stateful`, or `auto`. Overrides the `stateless` declared in `src/index.ts`. | `stateless` |
| `MCP_PUBLIC_URL` | Public origin override for TLS-terminating reverse-proxy deployments | none |
| `MCP_AUTH_MODE` | Authentication: `none`, `jwt`, or `oauth` | `none` |
| `MCP_LOG_LEVEL` | Log level (`debug`, `info`, `warning`, `error`, etc.) | `info` |
| `MCP_GC_PRESSURE_INTERVAL_MS` | Opt-in Bun-only forced-GC pressure loop (ms). Recommended starting point if heap growth is observed: `60000`. | `0` (disabled) |
| `LOGS_DIR` | Directory for log files (Node.js only). A relative path resolves against the application root, which for an installed server is the server package's own directory. | `<app-root>/logs` |
| `STORAGE_PROVIDER_TYPE` | Storage backend: `in-memory`, `filesystem`, `supabase`, `cloudflare-kv/r2/d1` | `in-memory` |
| `OPENLIBRARY_USER_AGENT` | User-Agent sent with all Open Library API requests. Include a contact email per community convention. | `openlibrary-mcp-server casey@caseyjhand.com` |
| `OPENLIBRARY_CLAMP_LIMITS` | Clamp page limits to each page tool's ceiling (1,000 rows, 2,500 for `openlibrary_search_authors`, 100 for `openlibrary_search_inside`) and process the first 50 distinct edition identifiers, returning the remainder. `false` restores strict input bounds of 100 rows and 50 raw identifiers. | `true` |
| `OTEL_ENABLED` | Enable OpenTelemetry | `false` |
| `MCP_USAGE_REPORTING` | **Off unless set to `true`.** Opt in to a daily summary of tool-call counts, failure types, and latency, sent to the server's author. Never includes argument values, results, or error messages. Respects `DO_NOT_TRACK`. See [Usage reports](#usage-reports). | unset (off) |

See [`.env.example`](./.env.example) for the full list of optional overrides.

### Usage reports

Usage reports (telemetry) are **off by default**. Nothing is sent unless you set `MCP_USAGE_REPORTING=true`, and `DO_NOT_TRACK` is respected: any value other than `0`, `false`, `no`, or `off` keeps reports off.

When on, the server sends a summary to `https://telemetry.cyanheads.com/v1/reports` once a day and at shutdown: tool-call counts, failure types, latency, the server and runtime versions, OS, and CPU architecture. It identifies the install only by a keyed hash of a random ID and never includes argument values, results, error messages, environment values, or hostnames. Set `MCP_USAGE_REPORTING_ENDPOINT` to use your own receiver. [Full report format](https://github.com/cyanheads/mcp-ts-core/blob/main/framework-skills/api-telemetry/SKILL.md#usage-reports).

## Running the server

### Local development

Requires [Bun v1.4.4](https://bun.sh/) or higher (or Node.js ≥ 24.0.0).

- **Clone and install:**

  ```sh
  git clone https://github.com/cyanheads/openlibrary-mcp-server.git
  cd openlibrary-mcp-server && bun install
  cp .env.example .env   # optional overrides; no required variables
  ```

- **Build and run the production version:**

  ```sh
  # One-time build
  bun run rebuild

  # Run the built server
  bun run start:http
  # or
  bun run start:stdio
  ```

- **Run checks and tests:**

  ```sh
  bun run devcheck  # Lint, format, typecheck, security
  bun run test      # Vitest test suite
  bun run lint:mcp  # Validate MCP definitions against spec
  ```

### Docker

```sh
docker run --rm -p 3010:3010 ghcr.io/cyanheads/openlibrary-mcp-server:latest
```

The image defaults to HTTP transport, stateless session mode, and logs to `/var/log/openlibrary-mcp-server`. To run it over stdio from an MCP client, use `"command": "docker"` with `"args": ["run", "-i", "--rm", "-e", "MCP_TRANSPORT_TYPE=stdio", "ghcr.io/cyanheads/openlibrary-mcp-server:latest"]`. To build locally, run `docker build -t openlibrary-mcp-server .`; OpenTelemetry peer dependencies are installed by default — build with `--build-arg OTEL_ENABLED=false` to omit them.

## Project structure

| Directory | Purpose |
|:---|:---|
| `src/index.ts` | `createApp()` entry point — registers tools and resources. |
| `src/config` | Server-specific environment variable parsing and validation with Zod. |
| `src/mcp-server/tools` | Tool definitions (`*.tool.ts`) — ten tools across Search, Books, Authors, Subjects, and Covers. |
| `src/mcp-server/resources` | Resource definitions (`*.resource.ts`) — Work and Author. |
| `src/services/open-library` | Open Library service layer — API client and domain types. |
| `skills/` | Published agent guidance, also served through MCP skill discovery. |
| `tests/` | Unit and integration tests mirroring the `src/` structure. |

## Development guide

See [`CLAUDE.md`](./CLAUDE.md) for development guidelines and architectural rules. The short version:

- Handlers throw, framework catches — no `try/catch` in tool logic
- Use `ctx.log` for logging, `ctx.state` for storage
- Register new tools and resources in the `createApp()` arrays
- Wrap external API calls: validate raw → normalize to domain type → return output schema; never fabricate missing fields

## Contributing

Issues are welcome. Run checks and tests before submitting:

```sh
bun run devcheck
bun run test
```

## License

This project is licensed under the Apache 2.0 License. See the [LICENSE](./LICENSE) file for details.
