#!/usr/bin/env node
/**
 * ccask — ask Claude a typed question or describe a problem about a repository.
 *
 * Sends the stack profile and a few code excerpts to Claude. `--dry-run` shows
 * exactly what would be sent and makes no network call.
 */

import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';

import type { AcceptedQuestion } from '@call-copilot/contracts';
import {
  ANSWER_INSTRUCTIONS,
  checkCitations,
  ClaudeAnswerProvider,
  DEFAULT_ANSWER_CONFIG,
  readClaudeKey,
  renderQuestion,
  renderStack,
  SAVE_CLAUDE_KEY_COMMAND,
  type AnswerEffort,
} from '@call-copilot/providers';
import { buildEvidence, type RepositoryIndex } from '@call-copilot/retrieval';

import { openRepository } from './repository.js';

const USAGE = `ccask — ask Claude about a repository.

Usage:
  ccask <path> "<question or problem>" ["<another>" ...] [options]

Options:
  --dry-run        Print what would be sent to Claude. No key or network needed.
  --prefer PATH    Rank paths starting with PATH higher. Repeat for several.
  --model ID       Claude model (default ${DEFAULT_ANSWER_CONFIG.model}). Repeat to compare.
  --effort LEVEL   low, medium or high (default ${DEFAULT_ANSWER_CONFIG.effort}). Low starts sooner.
  --rebuild        Index the repository again first. Needed after files change.
  --index FILE     Where the index is stored (default: your app-data folder).

Save your Claude API key in Keychain once; it asks for the key without showing it:
  ${SAVE_CLAUDE_KEY_COMMAND}
`;

const seconds = (ms: number): string => `${(ms / 1000).toFixed(2)} s`;

async function ask(
  provider: ClaudeAnswerProvider,
  index: RepositoryIndex,
  text: string,
  prefer: readonly string[],
): Promise<boolean> {
  const startedAt = performance.now();
  const question = toQuestion(text);
  const evidence = buildEvidence(index, question, { prefer });
  const stack = index.stack();
  const searchMs = performance.now() - startedAt;

  let answer = '';
  let firstTextMs: number | undefined;
  let firstSentenceMs: number | undefined;
  let ok = false;

  for await (const event of provider.streamAnswer({
    question,
    evidence,
    stack,
    conversationWindow: [],
  })) {
    if (event.type === 'answer.delta') {
      firstTextMs ??= performance.now() - startedAt;
      answer += event.text;
      if (/[.!?](\s*\[[^\]]+\])*[.!?]?\s/.test(answer)) {
        firstSentenceMs ??= performance.now() - startedAt;
      }
      process.stdout.write(event.text);
    } else if (event.type === 'operation.failed') {
      console.log(`\n!! ${event.message}${event.partial ? ' The text above is incomplete.' : ''}`);
    } else if (event.type === 'answer.completed') {
      ok = true;
      const report = checkCitations(answer, evidence, stack);
      console.log('\n');
      for (const c of report.resolved) {
        const lines = c.startLine === undefined ? '' : `:${c.startLine}-${c.endLine}`;
        console.log(`  [${c.marker}] ${c.path}${lines}`);
      }
      if (report.unresolved.length > 0) {
        console.log(`  !! Sources that do not exist: ${report.unresolved.join(', ')}`);
      }
      const total = performance.now() - startedAt;
      const usage = event.usage;
      console.log(
        `\n  ${usage?.model}: search ${seconds(searchMs)}, first text ${seconds(firstTextMs ?? total)}, ` +
          `first sentence ${seconds(firstSentenceMs ?? total)}, finished ${seconds(total)}\n` +
          `  tokens: ${usage?.inputTokens} in, ${usage?.cacheReadTokens} from cache, ` +
          `${usage?.cacheWriteTokens} saved to cache, ${usage?.outputTokens} out`,
      );
    }
  }
  return ok;
}

function toQuestion(text: string): AcceptedQuestion {
  return {
    requestId: randomUUID(),
    revision: 0,
    originalText: text,
    query: text,
    source: 'manual',
  };
}

function isEffort(value: string): value is AnswerEffort {
  return value === 'low' || value === 'medium' || value === 'high';
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      'dry-run': { type: 'boolean', default: false },
      prefer: { type: 'string', multiple: true, default: [] },
      model: { type: 'string', multiple: true, default: [DEFAULT_ANSWER_CONFIG.model] },
      effort: { type: 'string', default: DEFAULT_ANSWER_CONFIG.effort },
      rebuild: { type: 'boolean', default: false },
      index: { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  const [repository, ...questions] = positionals;
  const { effort } = values;
  if (values.help || !repository || questions.length === 0 || !isEffort(effort)) {
    console.log(USAGE);
    process.exitCode = values.help ? 0 : 1;
    return;
  }

  // Read the key first, so a missing one is reported before a slow index build.
  const apiKey = values['dry-run'] ? undefined : await readClaudeKey();
  const index = await openRepository(repository, values);
  try {
    if (apiKey === undefined) {
      console.log(`\n${ANSWER_INSTRUCTIONS}\n\n${renderStack(index.stack())}`);
      for (const text of questions) {
        const question = toQuestion(text);
        const evidence = buildEvidence(index, question, values);
        console.log(`\n${renderQuestion({ question, evidence, conversationWindow: [] })}`);
      }
      return;
    }
    for (const model of values.model) {
      const provider = new ClaudeAnswerProvider({ apiKey, config: { model, effort } });
      for (const text of questions) {
        console.log(`\n> ${text}\n`);
        if (!(await ask(provider, index, text, values.prefer))) process.exitCode = 1;
      }
    }
  } finally {
    index.close();
  }
}

main().catch((error: unknown) => {
  console.error(`ccask: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
