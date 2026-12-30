import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildIndex, extractSymbols, RepositoryIndex } from '../src/index.js';

let work: string;
let repo: string;
let indexPath: string;

function write(relative: string, text: string): void {
  const target = join(repo, relative);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, text);
}

async function withIndex<T>(use: (index: RepositoryIndex) => T): Promise<T> {
  await buildIndex(repo, indexPath);
  const index = new RepositoryIndex(indexPath);
  try {
    return use(index);
  } finally {
    index.close();
  }
}

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'retrieval-'));
  repo = join(work, 'repo');
  indexPath = join(work, 'indexes', 'repo.sqlite');
  mkdirSync(repo);
});

afterEach(() => rmSync(work, { recursive: true, force: true }));

describe('RepositoryIndex.search', () => {
  it('finds a camelCase function from its spoken form, with exact lines', async () => {
    write('src/a.ts', 'export const other = 1;\n');
    write(
      'src/hooks.ts',
      '// top\nexport function processWebhook(req: unknown) {\n  return req;\n}\n',
    );
    const hits = await withIndex((i) => i.search('how does process webhook work?'));
    expect(hits[0]).toMatchObject({ path: 'src/hooks.ts', startLine: 1 });
    expect(hits[0]?.text).toContain('processWebhook');
  });

  it('matches a different word ending', async () => {
    write('src/auth.php', '<?php\nfunction check_permission() { return true; }\n');
    const hits = await withIndex((i) => i.search('where are permissions checked?'));
    expect(hits[0]?.path).toBe('src/auth.php');
  });

  it('ranks the definition above a mention, and implementation above tests', async () => {
    write('src/caller.ts', 'import { syncOrders } from "./sync";\nsyncOrders();\nsyncOrders();\n');
    write('src/sync.ts', 'export function syncOrders() {\n  return 1;\n}\n');
    write('test/sync.test.ts', 'function syncOrdersTest() { syncOrders(); syncOrders(); }\n');
    const paths = await withIndex((i) => i.search('sync orders').map((h) => h.path));
    expect(paths[0]).toBe('src/sync.ts');
  });

  it('returns nothing when no term matches or only stop words are given', async () => {
    write('src/a.ts', 'export const value = 1;\n');
    await withIndex((i) => {
      expect(i.search('kubernetes ingress')).toEqual([]);
      expect(i.search('what is this?')).toEqual([]);
    });
  });

  it('treats query punctuation as text, not search syntax', async () => {
    write('src/a.ts', 'export const value = 1;\n');
    await withIndex((i) => {
      expect(() => i.search('value" OR NEAR(* AND path: "x')).not.toThrow();
    });
  });

  it('limits hits per file', async () => {
    write('src/big.ts', 'const invoiceTotal = compute(invoice, tax);\n'.repeat(600));
    write('src/small.ts', 'export function invoice() {}\n');
    const hits = await withIndex((i) => i.search('invoice'));
    expect(hits.filter((h) => h.path === 'src/big.ts').length).toBeLessThanOrEqual(2);
    expect(hits.some((h) => h.path === 'src/small.ts')).toBe(true);
  });
});

describe('prefer', () => {
  it('ranks the team’s own code above similar third-party code', async () => {
    write('plugins/vendor-seo/redirect.php', '<?php\nfunction redirect_country() {}\n');
    write('plugins/zz-own/geo.php', '<?php\nfunction redirect_country() {}\n// more words here\n');
    await withIndex((i) => {
      expect(i.search('redirect country')[0]?.path).toBe('plugins/vendor-seo/redirect.php');
      expect(i.search('redirect country', { prefer: ['plugins/zz-'] })[0]?.path).toBe(
        'plugins/zz-own/geo.php',
      );
    });
  });
});

describe('buildIndex', () => {
  it('never stores a secret value', async () => {
    const key = `AIza${'Sy1234567890abcdefghijklmnopqrstuvw'.slice(0, 35)}`;
    write('src/map.php', `<?php\n$maps_key = '${key}';\n`);
    const result = await buildIndex(repo, indexPath);
    expect(result.redactions).toBeGreaterThan(0);
    const index = new RepositoryIndex(indexPath);
    const hits = index.search('maps key');
    index.close();
    expect(hits).toHaveLength(1);
    expect(hits[0]?.text).not.toContain(key);
  });

  it('keeps the generation ID until a file changes, and leaves no temporary files', async () => {
    write('src/a.ts', 'export const a = 1;\n');
    const first = await buildIndex(repo, indexPath);
    const second = await buildIndex(repo, indexPath);
    write('src/a.ts', 'export const a = 2;\n');
    const third = await buildIndex(repo, indexPath);
    expect(second.generationId).toBe(first.generationId);
    expect(third.generationId).not.toBe(first.generationId);
    expect(readdirSync(dirname(indexPath))).toEqual(['repo.sqlite']);
  });
});

describe('extractSymbols', () => {
  it('finds declarations across the first languages', () => {
    const text = [
      'function wp_do_thing( $a ) {}',
      'final class OrderSync {}',
      'const load = async (id) => id;',
      'async def fetch_user(x):',
      'callOnly();',
    ].join('\n');
    expect(extractSymbols(text).sort()).toEqual(['OrderSync', 'fetch_user', 'load', 'wp_do_thing']);
  });
});
