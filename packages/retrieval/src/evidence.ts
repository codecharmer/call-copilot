/** Select excerpts for one question, within a token budget (DESIGN.md §8). */

import type { AcceptedQuestion, EvidenceItem, EvidencePack } from '@call-copilot/contracts';

import type { RepositoryIndex } from './search.js';

export type EvidenceOptions = {
  readonly prefer?: readonly string[];
  /** Smaller than the design's 10,000 ceiling: a longer prompt delays the first word. */
  readonly tokenBudget?: number;
  readonly maxItems?: number;
};

export function buildEvidence(
  index: RepositoryIndex,
  question: AcceptedQuestion,
  options: EvidenceOptions = {},
): EvidencePack {
  const tokenBudget = options.tokenBudget ?? 6000;
  const maxItems = options.maxItems ?? 8;
  const items: EvidenceItem[] = [];
  let tokensUsed = 0;

  for (const hit of index.search(question.query, {
    limit: maxItems * 2,
    prefer: options.prefer ?? [],
  })) {
    if (items.length >= maxItems) break;
    if (tokensUsed + hit.estimatedTokens > tokenBudget) continue;
    tokensUsed += hit.estimatedTokens;
    items.push({
      sourceId: `S${items.length + 1}`,
      chunk: {
        id: hit.chunkId,
        repositoryId: index.repositoryId,
        generationId: index.generationId,
        relativePath: hit.path,
        fileHash: hit.fileHash,
        startLine: hit.startLine,
        endLine: hit.endLine,
        language: hit.language,
        symbols: [...hit.symbols],
        text: hit.text,
      },
    });
  }

  return {
    requestId: question.requestId,
    repositoryId: index.repositoryId,
    generationId: index.generationId,
    items,
    tokenBudget,
    tokensUsed,
  };
}
