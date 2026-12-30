/**
 * Access to Node's bundled SQLite.
 *
 * `node:sqlite` needs no native package, so a fresh clone works on Intel Macs,
 * Apple silicon and Windows alike. It is loaded through `getBuiltinModule`
 * because Vite 5 (under vitest) strips the `node:` prefix from imports, and
 * `sqlite` only exists with the prefix.
 */

import type { DatabaseSync } from 'node:sqlite';

export type Database = DatabaseSync;

export function openDatabase(path: string, options: { readOnly?: boolean } = {}): Database {
  const sqlite = process.getBuiltinModule('node:sqlite');
  return new sqlite.DatabaseSync(path, { readOnly: options.readOnly ?? false });
}
