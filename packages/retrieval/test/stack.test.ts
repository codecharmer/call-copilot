import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, expect, it } from 'vitest';

import { buildEvidence, buildIndex, RepositoryIndex } from '../src/index.js';

let work: string;

function write(relative: string, text: string): void {
  const target = join(work, 'repo', relative);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, text);
}

async function open(): Promise<RepositoryIndex> {
  await buildIndex(join(work, 'repo'), join(work, 'i.sqlite'));
  return new RepositoryIndex(join(work, 'i.sqlite'));
}

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'stack-'));
  mkdirSync(join(work, 'repo'));
});
afterEach(() => rmSync(work, { recursive: true, force: true }));

it('prefers the installed version and marks declared ranges as inexact', async () => {
  write('package.json', JSON.stringify({ dependencies: { react: '^19.0.0', lodash: '^4.0.0' } }));
  write(
    'package-lock.json',
    JSON.stringify({ packages: { 'node_modules/react': { version: '19.2.1' } } }),
  );
  const index = await open();
  const facts = index.stack();
  index.close();
  expect(facts.find((f) => f.name === 'react')).toMatchObject({ version: '19.2.1', exact: true });
  expect(facts.find((f) => f.name === 'lodash')).toMatchObject({ version: '^4.0.0', exact: false });
});

it('reads WordPress components, their requirements and the host', async () => {
  write('vip-config/vip-config.php', '<?php\n');
  write('plugins/a/a.php', '<?php\n/**\n * Plugin Name: Acme Search\n * Version: 2.1.0\n */\n');
  write('plugins/a/helper.php', '<?php\n// nothing here\n');
  write(
    'themes/t/style.css',
    '/*\nTheme Name: Acme\nRequires at least: 6.9\nRequires PHP: 8.4\nVersion: 1.0.0\n*/\n',
  );
  const index = await open();
  const facts = index.stack().map((f) => [f.factId, f.kind, f.name, f.version]);
  index.close();
  expect(facts).toEqual([
    ['T1', 'platform', 'WordPress VIP', undefined],
    ['T2', 'platform', 'WordPress', '>=6.9'],
    ['T3', 'runtime', 'PHP', '>=8.4'],
    ['T4', 'theme', 'Acme', '1.0.0'],
    ['T5', 'plugin', 'Acme Search', '2.1.0'],
  ]);
});

it('counts what the size limit drops', async () => {
  const deps = Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`p${i}`, '1.0.0']));
  write('a/package.json', JSON.stringify({ dependencies: { react: '18.3.1', ...deps } }, null, 2));
  write('b/package.json', JSON.stringify({ dependencies: { react: '17.0.2' } }));
  const built = await buildIndex(join(work, 'repo'), join(work, 'i.sqlite'));
  expect(built.stackFacts).toBe(400);
  expect(built.stackFactsOmitted).toBe(2);
});

it('survives broken manifests and changes the generation when a lockfile changes', async () => {
  write('broken/package.json', '{ nope');
  write('package.json', JSON.stringify({ dependencies: { react: '^19.0.0' } }));
  const first = await open();
  write(
    'package-lock.json',
    JSON.stringify({ packages: { 'node_modules/react': { version: '19.2.1' } } }),
  );
  first.close();
  const second = await open();
  second.close();
  expect(second.generationId).not.toBe(first.generationId);
});

it('keeps evidence inside the token budget with sequential source IDs', async () => {
  for (let i = 0; i < 12; i += 1) {
    write(`src/f${i}.ts`, `export function invoice${i}() {}\n// invoice total\n`.repeat(20));
  }
  const index = await open();
  const pack = buildEvidence(
    index,
    { requestId: 'r', revision: 0, originalText: 'invoice', query: 'invoice', source: 'manual' },
    { tokenBudget: 1500 },
  );
  index.close();
  expect(pack.tokensUsed).toBeLessThanOrEqual(1500);
  expect(pack.items.length).toBeGreaterThan(1);
  expect(pack.items.map((i) => i.sourceId)).toEqual(pack.items.map((_, i) => `S${i + 1}`));
});
