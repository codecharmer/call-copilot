/** Provider settings in one place, with pinned model ids (ADR 0005). */

export type AnswerEffort = 'low' | 'medium' | 'high';

export type AnswerConfig = {
  readonly model: string;
  /** Lower effort starts sooner. This is the main speed control. */
  readonly effort: AnswerEffort;
  /** Includes thinking, so it is well above the length of a short answer. */
  readonly maxTokens: number;
  readonly timeoutMs: number;
};

export const DEFAULT_ANSWER_CONFIG: AnswerConfig = {
  model: 'claude-opus-5-6',
  effort: 'low',
  maxTokens: 8000,
  timeoutMs: 60_000,
};
