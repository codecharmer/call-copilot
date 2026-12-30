/**
 * Keyword search over a built index.
 *
 * Every hit comes from one immutable index generation and carries the exact
 * path and lines it was read from, so it can be cited as is.
 */

import type { StackFact } from '@call-copilot/contracts';
import { queryTerms } from '@call-copilot/indexer';

import { INDEX_SCHEMA_VERSION } from './build.js';
import { openDatabase, type Database } from './sqlite.js';

export type SearchHit = {
  readonly chunkId: string;
  readonly path: string;
  readonly fileHash: string;
  /** 1-based, inclusive. */
  readonly startLine: number;
  readonly endLine: number;
  readonly language: string;
  readonly symbols: readonly string[];
  readonly estimatedTokens: number;
  readonly text: string;
  /** Higher is better. Only comparable within one search. */
  readonly score: number;
};

export type SearchOptions = {
  readonly limit?: number;
  /** At most this many hits from one file, so one large file cannot fill the list. */
  readonly perFile?: number;
  /**
   * Path prefixes holding the team's own code, e.g. `plugins/acme-`. Many
   * repositories check in third-party code too; without this, a large vendor
   * plugin that uses the same words outranks the team's implementation.
   */
  readonly prefer?: readonly string[];
};

/** BM25 column weights: path, symbols, body, split. A definition outranks a mention. */
const WEIGHTS = '4.0, 6.0, 1.0, 1.0';
/** Fetched before reranking. */
const CANDIDATES = 400;
const PREFERRED_WEIGHT = 1.5;

/** Behaviour questions are answered by implementation first (DESIGN.md §8). */
function sourceWeight(path: string, language: string): number {
  if (/(^|\/)(tests?|__tests__|spec|e2e|fixtures)\/|[.-](test|spec)\.[a-z]+$/i.test(path)) {
    return 0.6;
  }
  if (language === 'markdown' || language === 'text') return 0.7;
  if (language === 'json' || language === 'xml' || language === 'css' || language === 'scss') {
    return 0.6;
  }
  return 1;
}

/** Terms are quoted so repository or transcript text can never act as FTS5 syntax. */
function toMatchExpression(terms: readonly string[]): string {
  return terms.map((term) => `"${term.replaceAll('"', '""')}"`).join(' OR ');
}

type Row = {
  id: string;
  path: string;
  file_hash: string;
  start_line: number;
  end_line: number;
  language: string;
  symbols: string;
  tokens: number;
  text: string;
  rank: number;
};

/** The file was written by another version; building it again fixes it. */
export class UnsupportedIndexError extends Error {}

export class RepositoryIndex {
  readonly generationId: string;
  readonly repositoryId: string;
  /** Set when the index does not cover the whole repository. */
  readonly incomplete: string | undefined;
  readonly #db: Database;

  constructor(indexPath: string) {
    this.#db = openDatabase(indexPath, { readOnly: true });
    try {
      const schema = this.#meta('schema');
      if (schema !== INDEX_SCHEMA_VERSION) {
        throw new UnsupportedIndexError(
          `Index format ${schema ?? 'unknown'} is not supported; rebuild it (expected ${INDEX_SCHEMA_VERSION}).`,
        );
      }
      this.generationId = this.#meta('generation') ?? '';
      this.repositoryId = this.#meta('root') ?? '';
      this.incomplete = this.#meta('incomplete');
    } catch (error) {
      this.#db.close();
      throw error;
    }
  }

  search(question: string, options: SearchOptions = {}): SearchHit[] {
    const limit = options.limit ?? 10;
    const perFile = options.perFile ?? 2;
    const prefer = options.prefer ?? [];
    const terms = queryTerms(question);
    if (terms.length === 0) return [];

    const rows = this.#db
      .prepare(
        `SELECT c.id, c.path, c.file_hash, c.start_line, c.end_line, c.language, c.symbols, c.tokens, c.text, f.rank
         FROM (
           SELECT rowid, bm25(chunk_fts, ${WEIGHTS}) AS rank
           FROM chunk_fts WHERE chunk_fts MATCH ? ORDER BY rank LIMIT ${CANDIDATES}
         ) f JOIN chunks c ON c.rowid = f.rowid`,
      )
      .all(toMatchExpression(terms)) as unknown as Row[];

    const ranked = rows
      .map((row) => {
        const preferred = prefer.some((prefix) => row.path.startsWith(prefix));
        const weight = sourceWeight(row.path, row.language) * (preferred ? PREFERRED_WEIGHT : 1);
        return { row, score: -row.rank * weight };
      })
      .sort((a, b) => b.score - a.score || (a.row.id < b.row.id ? -1 : 1));

    const perFileCount = new Map<string, number>();
    const hits: SearchHit[] = [];
    for (const { row, score } of ranked) {
      const used = perFileCount.get(row.path) ?? 0;
      if (used >= perFile) continue;
      perFileCount.set(row.path, used + 1);
      hits.push({
        chunkId: row.id,
        path: row.path,
        fileHash: row.file_hash,
        startLine: row.start_line,
        endLine: row.end_line,
        language: row.language,
        symbols: row.symbols.split(' ').filter((s) => s.length > 0),
        estimatedTokens: row.tokens,
        text: row.text,
        score,
      });
      if (hits.length >= limit) break;
    }
    return hits;
  }

  /** Technologies the project declares, most identifying first. */
  stack(): StackFact[] {
    const rows = this.#db.prepare('SELECT fact FROM stack ORDER BY position').all() as {
      fact: string;
    }[];
    return rows.map((row) => JSON.parse(row.fact) as StackFact);
  }

  close(): void {
    this.#db.close();
  }

  #meta(key: string): string | undefined {
    const row = this.#db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as
      | { value: string }
      | undefined;
    return row?.value;
  }
}
