/**
 * @fileoverview Domain types for the Open Library service.
 * @module services/open-library/types
 */

/** Work-level record as returned by the search API. */
export type SearchWork = {
  work_id: string;
  title: string;
  author_names: string[];
  author_ids: string[];
  first_publish_year?: number;
  edition_count: number;
  cover_id?: number;
  subjects?: string[];
  ebook_access: 'no_ebook' | 'unclassified' | 'printdisabled' | 'borrowable' | 'public';
  has_fulltext: boolean;
  ratings_average?: number;
  /**
   * Present when include_availability is true; null when Open Library returned
   * no availability for the work (always the case without an IA item, and
   * sometimes the case with one).
   */
  availability?: WorkAvailability | null | undefined;
  ia_identifiers: string[];
  matching_edition?: {
    edition_id: string;
    title?: string;
    languages?: string[];
    publishers?: string[];
  };
  matching_edition_count?: number;
};

/**
 * Reading availability from Internet Archive. Upstream leaves flags null or
 * absent on some works, so every flag is optional — an omitted flag is unknown,
 * never `false`. `status` is always present: `"unknown"` when upstream sent
 * none, and a bare `"error"` when the lending lookup failed.
 */
export type WorkAvailability = {
  status: string;
  available_to_browse?: boolean;
  available_to_borrow?: boolean;
  available_to_waitlist?: boolean;
  is_readable?: boolean;
  is_lendable?: boolean;
  is_previewable?: boolean;
  is_restricted?: boolean;
  openlibrary_edition?: string;
};

/** Full work detail. */
export type WorkDetail = {
  work_id: string;
  title: string;
  description?: string | undefined;
  subjects: string[];
  subject_places: string[];
  subject_times: string[];
  subject_people: string[];
  cover_ids: number[];
  author_ids: string[];
  created?: string;
  last_modified?: string;
};

/** A contributor credited on one edition — a translator, editor, illustrator, and so on. */
export type EditionContributor = {
  name: string;
  role?: string;
};

/**
 * Edition-level title and credit evidence, carried verbatim by both edition
 * shapes. Each field is absent when the record leaves it missing or empty.
 * `contributions` holds the legacy free-text credit strings, kept beside the
 * structured `contributors` rather than merged into them: a record can carry
 * both, and either can name people the other omits. `translated_from` holds
 * language codes in the form `languages` uses.
 */
export type EditionCredits = {
  subtitle?: string;
  by_statement?: string;
  contributors?: EditionContributor[];
  contributions?: string[];
  translated_from?: string[];
};

/** Edition summary within a work's edition list. */
export type EditionSummary = EditionCredits & {
  edition_id: string;
  title: string;
  /** Only the edition's own usable author keys, in catalog order. */
  author_ids: string[];
  publish_date?: string;
  physical_format?: string;
  edition_name?: string;
  publishers: string[];
  languages: string[];
  isbn_10: string[];
  isbn_13: string[];
  page_count?: number;
  cover_ids: number[];
  work_id?: string;
};

/**
 * An author credited on an edition. `source` records where the attribution came
 * from: `'edition'` when the edition record itself lists the author, `'work'`
 * when it was recovered from the parent work (Open Library records authorship at
 * the work level for many editions).
 */
export type EditionAuthor = {
  name: string;
  author_id?: string | undefined;
  source: 'edition' | 'work';
};

/** Full edition detail. */
export type EditionDetail = EditionCredits & {
  edition_id: string;
  title: string;
  authors: EditionAuthor[];
  publish_date?: string | undefined;
  publishers: string[];
  language?: string | undefined;
  languages?: string[];
  physical_format?: string;
  edition_name?: string;
  isbn_10: string[];
  isbn_13: string[];
  oclc: string[];
  lccn: string[];
  lc_classifications: string[];
  page_count?: number | undefined;
  description?: string | undefined;
  cover_ids: number[];
  work_id?: string | undefined;
  ebook_url?: string | undefined;
};

/**
 * One resolved row of an identifier batch: the caller's identifier exactly as
 * supplied — never the canonicalized bibkey — and the edition it named. Distinct
 * identifiers naming one edition each get their own row.
 */
export type ResolvedEdition = { identifier: string } & EditionDetail;

/**
 * Editions in a batch whose author enrichment fell short, by edition ID.
 * `failed` = a work or author lookup for the edition failed upstream;
 * `skipped` = its lookups were not issued because an earlier one in the batch
 * had failed, or the call's time budget ran out. Such an edition has no
 * authors, or credits named by author ID.
 */
export type AuthorLookupGaps = {
  failed: string[];
  skipped: string[];
};

/** Author search result. */
export type AuthorSearchResult = {
  author_id: string;
  name: string;
  alternate_names: string[];
  birth_date?: string;
  death_date?: string;
  top_work?: string;
  work_count: number;
  top_subjects: string[];
  ratings_average?: number;
};

/** Full author detail. */
export type AuthorDetail = {
  author_id: string;
  name: string;
  personal_name?: string | undefined;
  fuller_name?: string | undefined;
  bio?: string | undefined;
  birth_date?: string | undefined;
  death_date?: string | undefined;
  photo_ids: number[];
  remote_ids: {
    wikidata?: string | undefined;
    viaf?: string | undefined;
    isni?: string | undefined;
    goodreads?: string | undefined;
    librarything?: string | undefined;
  };
};

/** Work summary in author works list. */
export type AuthorWork = {
  work_id: string;
  title: string;
  first_publish_date?: string;
  cover_ids: number[];
};

/** Work summary in a subject's work list. */
export type SubjectWork = {
  work_id: string;
  title: string;
  author_names: string[];
  edition_count: number;
  cover_id?: number;
};

/** Identifier type for edition lookup. */
export type EditionIdType = 'isbn' | 'oclc' | 'lccn' | 'olid';

/**
 * A full-text match inside a scanned Internet Archive book. The index keys on IA
 * items rather than Open Library works, so `ia_identifier` is the only join back
 * to the catalogue — it matches the `ia_identifiers` that search results carry.
 * `title` and `creator` come from the IA item's own metadata, which is sparse:
 * either can be absent on a real hit.
 */
export type InsideMatch = {
  ia_identifier: string;
  title?: string | undefined;
  creator?: string | undefined;
  snippets: string[];
  score: number;
};

/**
 * How a full-text answer fell short of the whole index. The search answers with
 * the hits it gathered when it hits its time limit or shards fail to respond, so
 * the matches and the total can be short of what a complete search returns.
 */
export type InsidePartialAnswer = {
  /** The search stopped at the index's time limit. */
  timedOut: boolean;
  /** Shards that did not answer; 0 when only the time limit cut the search short. */
  shardsFailed: number;
  /** Shards the search ran on, when the index reported the count. */
  shardsTotal?: number;
};
