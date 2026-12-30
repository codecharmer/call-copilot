/**
 * Check an answer's source markers against what was actually supplied.
 *
 * A marker that resolves means the excerpt exists, not that it supports the
 * claim, so nothing here may be shown as "verified" (DESIGN.md §8).
 */

import type { EvidencePack, StackFact } from '@call-copilot/contracts';

export type Citation = {
  readonly marker: string;
  readonly path: string;
  readonly startLine?: number;
  readonly endLine?: number;
};

export type CitationReport = {
  readonly resolved: Citation[];
  /** Markers naming a source, fact or line that was never supplied. */
  readonly unresolved: string[];
  readonly usesGeneralKnowledge: boolean;
};

const BRACKET = /\[([^\][]+)\]/g;
const REFERENCE = /^(?:(S\d+)(?::(\d+)(?:\s*[-–]\s*(\d+))?)?|(T\d+))$/;

export function checkCitations(
  answer: string,
  evidence: EvidencePack,
  stack: readonly StackFact[],
): CitationReport {
  const sources = new Map(evidence.items.map((item) => [item.sourceId, item.chunk]));
  const facts = new Map(stack.map((fact) => [fact.factId, fact]));
  const resolved = new Map<string, Citation>();
  const unresolved = new Set<string>();
  let usesGeneralKnowledge = false;

  for (const bracket of answer.matchAll(BRACKET)) {
    for (const part of (bracket[1] as string).split(/[,;]/)) {
      const marker = part.trim();
      if (marker.toLowerCase() === 'general') {
        usesGeneralKnowledge = true;
        continue;
      }
      const match = REFERENCE.exec(marker);
      if (!match) continue; // ordinary brackets, such as an array index

      const fact = match[4] ? facts.get(match[4]) : undefined;
      if (fact) {
        resolved.set(marker, { marker, path: fact.path });
        continue;
      }
      const chunk = match[1] ? sources.get(match[1]) : undefined;
      const start = match[2] ? Number(match[2]) : chunk?.startLine;
      const end = match[3] ? Number(match[3]) : match[2] ? start : chunk?.endLine;
      if (
        !chunk ||
        start === undefined ||
        end === undefined ||
        start > end ||
        start < chunk.startLine ||
        end > chunk.endLine
      ) {
        unresolved.add(marker);
        continue;
      }
      resolved.set(marker, { marker, path: chunk.relativePath, startLine: start, endLine: end });
    }
  }

  return { resolved: [...resolved.values()], unresolved: [...unresolved], usesGeneralKnowledge };
}
