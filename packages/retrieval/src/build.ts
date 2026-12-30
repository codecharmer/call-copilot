/**
 * Build a searchable index of one repository.
 *
 * The index is written to a temporary file and renamed into place, so a reader
 * sees either the previous complete generation or the new one, never a partial
 * one (DESIGN.md §6). Secrets are redacted before anything is stored.
 *
 * This rebuilds from scratch. Incremental refresh and git snapshots are not
 * implemented yet.
 */

import { chmodSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';

import {
  buildSplitForm,
  chunkByLines,
  chunkId,
  chunkMarkdown,
  discover,
  generationId,
  hashText,
  looksMinified,
  readTextFile,
  redactSecrets,
  resolveRoot,
  type ManifestEntry,
} from '@call-copilot/indexer';

import { openDatabase } from './sqlite.js';
import { StackCollector } from './stack.js';
import { extractSymbols } from './symbols.js';

/** Bump when the stored layout or its derivation changes. */
export const INDEX_SCHEMA_VERSION = '2';

const VERSIONS = {
  chunker: '1',
  parser: `patterns-${INDEX_SCHEMA_VERSION}`,
  embedding: 'none',
} as const;

export type BuildResult = {
  readonly generationId: string;
  readonly files: number;
  readonly chunks: number;
  readonly skipped: number;
  readonly redactions: number;
  readonly stackFacts: number;
  /** Stack facts dropped by the size limit; never hide a non-zero value. */
  readonly stackFactsOmitted: number;
  /** Set when discovery hit its file limit and the index is incomplete. */
  readonly incomplete?: string;
  readonly elapsedMs: number;
};

const SCHEMA = `
  CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
  CREATE TABLE chunks (
    rowid INTEGER PRIMARY KEY,
    id TEXT NOT NULL,
    path TEXT NOT NULL,
    file_hash TEXT NOT NULL,
    start_line INTEGER NOT NULL,
    end_line INTEGER NOT NULL,
    language TEXT NOT NULL,
    symbols TEXT NOT NULL,
    tokens INTEGER NOT NULL,
    text TEXT NOT NULL
  );
  CREATE TABLE stack (position INTEGER PRIMARY KEY, fact TEXT NOT NULL);
  CREATE VIRTUAL TABLE chunk_fts USING fts5(
    path, symbols, body, split,
    content='', tokenize='porter unicode61'
  );
`;

/** A path or name, plus its split words, so spoken forms match. */
function searchable(text: string): string {
  return `${text} ${buildSplitForm(text)}`;
}

export async function buildIndex(repositoryPath: string, indexPath: string): Promise<BuildResult> {
  const startedAt = performance.now();
  const root = resolveRoot(repositoryPath);
  const { files, skipped, truncated } = await discover(root);

  const temporaryPath = `${indexPath}.${process.pid}.tmp`;
  mkdirSync(dirname(indexPath), { recursive: true, mode: 0o700 });
  rmSync(temporaryPath, { force: true });

  const db = openDatabase(temporaryPath);
  // The index holds a copy of the source. No effect on Windows, where the
  // user's app-data folder is already private.
  chmodSync(temporaryPath, 0o600);
  const manifest: ManifestEntry[] = [];
  const collector = new StackCollector(root.absolute);
  let chunkCount = 0;
  let redactions = 0;
  let notIndexed = skipped.length;
  let generation: string;
  let stackFacts: number;

  try {
    // The file is discarded on any failure, so durability costs buy nothing.
    db.exec('PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF;');
    db.exec(SCHEMA);
    db.exec('BEGIN');

    const insertChunk = db.prepare(
      `INSERT INTO chunks (rowid, id, path, file_hash, start_line, end_line, language, symbols, tokens, text)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const insertFts = db.prepare(
      'INSERT INTO chunk_fts (rowid, path, symbols, body, split) VALUES (?, ?, ?, ?, ?)',
    );

    for (const file of files) {
      const raw = await readTextFile(file);
      if (raw === undefined || looksMinified(raw)) {
        notIndexed += 1;
        continue;
      }

      const { text, findings } = redactSecrets(raw);
      redactions += findings.length;
      collector.visit(file.relativePath, text);

      // Hash what was read, not what was stored, so any edit changes the ID.
      const contentHash = hashText(raw);
      const drafts = file.language === 'markdown' ? chunkMarkdown(text) : chunkByLines(text);
      const ids: string[] = [];

      for (const draft of drafts) {
        const id = chunkId(file.relativePath, contentHash, draft.startLine, draft.endLine);
        const symbols = [...extractSymbols(draft.text), ...(draft.headingPath ?? [])].join(' ');
        chunkCount += 1;
        ids.push(id);

        insertChunk.run(
          chunkCount,
          id,
          file.relativePath,
          contentHash,
          draft.startLine,
          draft.endLine,
          file.language,
          symbols,
          draft.estimatedTokens,
          draft.text,
        );
        insertFts.run(
          chunkCount,
          searchable(file.relativePath),
          searchable(symbols),
          draft.text,
          buildSplitForm(draft.text),
        );
      }

      manifest.push({
        relativePath: file.relativePath,
        contentHash,
        sizeBytes: file.sizeBytes,
        language: file.language,
        chunkIds: ids,
      });
    }

    // Installed versions come from lockfiles, which are not indexed, so the
    // profile is part of what identifies a generation.
    const stack = collector.facts();
    stackFacts = stack.length;
    const insertFact = db.prepare('INSERT INTO stack (position, fact) VALUES (?, ?)');
    stack.forEach((fact, i) => insertFact.run(i, JSON.stringify(fact)));
    generation = generationId(root.absolute, manifest, {
      ...VERSIONS,
      parser: `${VERSIONS.parser}+${hashText(JSON.stringify(stack))}`,
    });
    const insertMeta = db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)');
    insertMeta.run('schema', INDEX_SCHEMA_VERSION);
    insertMeta.run('generation', generation);
    insertMeta.run('root', root.absolute);
    if (truncated) insertMeta.run('incomplete', truncated.message);

    db.exec('COMMIT');
    db.exec("INSERT INTO chunk_fts(chunk_fts) VALUES('optimize')");
  } catch (error) {
    db.close();
    rmSync(temporaryPath, { force: true });
    throw error;
  }

  db.close();
  renameSync(temporaryPath, indexPath);

  return {
    generationId: generation,
    files: manifest.length,
    chunks: chunkCount,
    skipped: notIndexed,
    redactions,
    stackFacts,
    stackFactsOmitted: collector.omitted,
    ...(truncated ? { incomplete: truncated.message } : {}),
    elapsedMs: performance.now() - startedAt,
  };
}
