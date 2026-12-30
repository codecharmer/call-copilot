/** Shared by ccsearch and ccask: find, build and open a repository's index. */

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

import { buildIndex, RepositoryIndex, UnsupportedIndexError } from '@call-copilot/retrieval';

function defaultIndexPath(repository: string): string {
  const base =
    process.platform === 'win32'
      ? (process.env['APPDATA'] ?? join(homedir(), 'AppData', 'Roaming'))
      : process.platform === 'darwin'
        ? join(homedir(), 'Library', 'Application Support')
        : (process.env['XDG_DATA_HOME'] ?? join(homedir(), '.local', 'share'));
  const name = createHash('sha256').update(resolve(repository)).digest('hex').slice(0, 16);
  return join(base, 'call-copilot', `${name}.sqlite`);
}

async function build(repository: string, indexPath: string): Promise<RepositoryIndex> {
  const built = await buildIndex(repository, indexPath);
  console.log(
    `Indexed ${built.files} files (${built.chunks} chunks, ${built.stackFacts} stack facts) in ` +
      `${Math.round(built.elapsedMs)} ms; ${built.skipped} skipped, ` +
      `${built.redactions} possible secrets redacted.`,
  );
  if (built.stackFactsOmitted > 0) {
    console.log(`!! ${built.stackFactsOmitted} stack facts left out by the size limit.`);
  }
  return new RepositoryIndex(indexPath);
}

export async function openRepository(
  repository: string,
  options: { index?: string | undefined; rebuild: boolean },
): Promise<RepositoryIndex> {
  const indexPath = options.index ?? defaultIndexPath(repository);
  let index: RepositoryIndex | undefined;
  if (!options.rebuild && existsSync(indexPath)) {
    try {
      index = new RepositoryIndex(indexPath);
      console.log('Using the saved index. Pass --rebuild if files have changed.');
    } catch (error) {
      if (!(error instanceof UnsupportedIndexError)) throw error;
    }
  }
  index ??= await build(repository, indexPath);
  if (index.incomplete) console.log(`!! INCOMPLETE: ${index.incomplete}`);
  return index;
}
