#!/usr/bin/env node
/**
 * ccsearch — ask the local keyword index a question and see what it finds.
 *
 * A diagnostic tool like ccinspect: it shows which code would be handed to an
 * answer model, and how fast. It makes no network calls.
 */

import { parseArgs } from 'node:util';

import { openRepository } from './repository.js';

const USAGE = `ccsearch — search a repository with the local keyword index.

Usage:
  ccsearch <path> "<question>" ["<question>" ...] [--rebuild] [--index FILE] [--limit N]
           [--prefer PATH] [--text]

Options:
  --rebuild      Index the repository again first. Needed after files change.
  --index FILE   Where the index is stored (default: your app-data folder).
  --limit N      Results per question (default 10).
  --prefer PATH  Rank paths starting with PATH higher. Repeat for several.
  --text         Print the matching code as well as its location.
`;

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      rebuild: { type: 'boolean', default: false },
      index: { type: 'string' },
      limit: { type: 'string', default: '10' },
      prefer: { type: 'string', multiple: true, default: [] },
      text: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  const [repository, ...questions] = positionals;
  const limit = Number(values.limit);
  if (values.help || !repository || questions.length === 0 || !(limit > 0)) {
    console.log(USAGE);
    process.exitCode = values.help ? 0 : 1;
    return;
  }

  const index = await openRepository(repository, values);
  try {
    for (const question of questions) {
      const startedAt = performance.now();
      const hits = index.search(question, { limit, prefer: values.prefer });
      const elapsed = performance.now() - startedAt;
      console.log(`\n${question}  (${elapsed.toFixed(1)} ms)`);
      if (hits.length === 0) console.log('  Nothing found.');
      hits.forEach((hit, i) => {
        console.log(`  ${i + 1}. ${hit.path}:${hit.startLine}-${hit.endLine}`);
        if (values.text) console.log(hit.text.replace(/^/gm, '       '));
      });
    }
  } finally {
    index.close();
  }
}

main().catch((error: unknown) => {
  console.error(`ccsearch: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
