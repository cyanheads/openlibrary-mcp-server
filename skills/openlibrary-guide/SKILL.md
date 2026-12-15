---
name: openlibrary-guide
description: Use with openlibrary_* tools when identifying a book from a passage, selecting a particular edition, resolving bibliographies, or checking reading availability. Guides catalog identity, edition evidence, incomplete metadata, and no-match recovery.
license: Apache-2.0
metadata:
  author: "cyanheads"
  version: "1.3"
---

## Scope

Use Open Library for book discovery, bibliographic metadata, author catalogs, and links to Internet Archive copies. Metadata search finds catalog records; passage search covers scanned book text indexed by Internet Archive. Neither establishes coverage of every published book. The server is keyless and read-only; personal library management and borrowing transactions are outside its scope.

## Identifiers

Work lookups require an OL…W ID. Book search and subject browsing can also find standalone editions under an OL…M index key in `work_id`. Pass that row’s `edition_id` to `openlibrary_get_edition` with `id_type: "olid"`. Edition lists yield edition IDs for detailed lookup; identifier lookup can return a parent work ID when the catalog records one. Author search, work records and edition lists yield author IDs. Author details yield photo IDs and external authority identifiers. Keep those external identifiers separate from Open Library IDs.

Passage search yields Internet Archive item identifiers, also found among a catalog search result's IA identifiers, and a catalog search with query `ia:<ia_identifier>` returns the work holding that scan. An IA item identifies a scan, not an Open Library work or edition. Cover IDs come from book records; photo IDs come from author records.

## Gates

- Verify the edition before asserting a particular translation, publisher, date, format, or printing. Work-level search matches establish a candidate work; they do not establish that one edition satisfies every requested condition. Missing edition metadata remains unknown.
- Check unresolved identifiers and author-recovery notices before calling a bibliography complete. A credit recovered from the parent work does not establish an edition-specific translator, editor, or other contributor; an edition's own `contributors` and `contributions` do, and `contributions` can name people `contributors` omits, so read both. An empty author list accompanied by a recovery notice is incomplete evidence.
- A search needs a non-blank query, title, author, subject, publisher, or isbn; blank criteria count as absent, and a language or sort alone searches nothing. Omit hyphen-only ISBN placeholders. When the search warns about an unusual ISBN or symbol-only filter, verify the returned edition before relying on the match.
- Put a `*` wildcard at the end of a term (`story*`). An unquoted, unfielded term like `*story` fails locally with `leading_wildcard`. Move the `*` and retry. A nonblank query shorter than three characters reaches Open Library and can fail with `invalid_search_query`.
- When every identifier in an `openlibrary_get_edition` batch comes back `not_found`, retry the call once before treating them as absent: Open Library answers a failure of its batch lookup exactly as it answers a miss.
- Request live availability before answering whether a copy can be read or borrowed now. Missing flags, absent availability, and an availability error are unknowns. An IA item or reading URL alone does not prove unrestricted access.
- Compare the total with the returned page and its offset before treating an empty page as no matches. A timeout or upstream failure says nothing about whether a book or passage exists. Even a genuine zero-match result establishes only that the current query found nothing in this index.
- Use the canonical work or author ID returned after a merge for subsequent lookups.
- Treat a cover URL as a candidate image link. The URL tool does not fetch the image; verify the image separately before claiming a cover exists.

## Core chain

For a book known by title or author, identify the intended work, inspect its metadata, then inspect its editions when the question concerns a particular publication. Resolve author IDs separately when names or biographical details are needed. For a known ISBN or other edition identifier, start with edition lookup and follow its parent work only when that link is present.

## Workflows

### Select a translation or printing

Narrow metadata search to candidate works, then inspect editions against the user's conditions. Continue through edition pages before concluding that no suitable edition is catalogued. Edition lists and detailed lookups carry edition-level credits: `subtitle`, `by_statement`, `contributors` (translators, editors, illustrators), `contributions` (legacy credit strings), and `translated_from` (the source language as MARC codes). Use them to confirm a translator or source language, and use detailed edition lookup for a candidate that needs closer inspection. Read `pagination` for preliminary pages or plates that `page_count` alone can miss. Either field can appear alone. Record `revision` and `last_modified` when citing a catalog entry, since cached records can predate later edits. Report which conditions the record confirms and which remain unrecorded; do not substitute the work's first publication date for the edition's publication date.

Metadata queries support field prefixes such as `title:`, `author:`, `subject:`, `publisher:`, `isbn:`, and `language:`. In-query language filters use three-letter MARC codes, for example `language:fre`; the dedicated language filter also takes two-letter ISO 639-1 codes and ISO 639-2/T terminology codes such as `deu` or `fra`, in any case, and rejects a code that is neither a MARC code nor an Open Library language record. Chinese is indexed under both `chi` and `cmn`, so search each. For a ratings comparison, report the vote count alongside the mean. Open Library’s `rating` sort weighs the number and distribution of ratings, so the first record need not have the highest mean. Inspect the effective-query echo when supplied before interpreting surprising results.

### Resolve a bibliography

Group edition identifiers by type and resolve each group with openlibrary_get_edition. Each resolved row echoes its `identifier` exactly as supplied, so join rows to the request on it; keep unresolved entries attached to their original input. Correct malformed or blank identifiers; search by title and author when a well-formed identifier has no catalog match. If author recovery is incomplete, retry only the affected editions later rather than treating missing names as anonymous authorship.

### Explore an author's catalog

Resolve names with `openlibrary_search_authors`. Disambiguate people using biographical details and representative works before attributing a catalog to a person. Check `openlibrary_get_author_works` even if the search index reports zero works. Follow the selected author's works into work detail or editions as the question requires. To check an attribution, compare each edition's `author_ids` with the work's. An empty list leaves the edition's authorship unknown, even if a detailed lookup recovers credits from the parent work. Give `place:`, `person:` and `time:` a searchable value. When browsing by subject, change word form, use a synonym, or broaden the term after zero results: the subject tool normalizes case and spacing, so changing only those repeats the same lookup.

### Identify a remembered passage

Use openlibrary_search_inside when the text of a passage is the evidence. Double quotes request an exact phrase; unquoted words search more broadly. A genuine zero match can justify shortening the phrase or removing quotes. Allow for the slower full-text endpoint before switching tactics; an upstream failure calls for retrying later, not rewriting a supposedly unsuccessful query. A notice that the index answered only in part means the matches and total may be short and cannot show absence; retry the same query, which may return more.

Read the returned snippets as evidence of the matched scan. Follow its IA identifier to `https://archive.org/details/{ia_identifier}`. To connect it to Open Library metadata, pass the identifier to openlibrary_search_books as query `ia:<ia_identifier>`, which returns the work and, in `matching_edition`, the edition holding that scan. When that matches nothing, search using the candidate title or creator and compare IA identifiers before asserting that the scan and catalog record correspond. Passage totals count hits. Rankings can change between pages, so count distinct `ia_identifier` values and avoid claiming exhaustive coverage. Follow the suggested offset when hits lack identifiers. The full-text index serves only its first 10,000 results, so narrow or quote the query to reach matches ranked below them. Relevance scores compare hits within that result set; they are not confidence percentages.

### Check reading access or show artwork

A subject’s scan and lending fields reflect catalog metadata. To check current access, call `openlibrary_search_books` with `query` set to `key:("/works/<work_id>")` and `include_availability: true`. Attribute the result to `availability.ia_identifier` when present. The first listed scan and the selected edition can differ from the copy checked. Preserve the reported edition and `is_printdisabled` flag when supplied. A notice naming works whose availability is unknown means the lookup did not complete, not that no copy exists; retry the search. Distinguish freely readable, borrowable, restricted, and unknown access using the returned evidence. Resolve artwork from a record's cover or photo IDs, keeping book covers and author photos separate.
