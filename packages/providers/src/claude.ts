/** Claude as an `AnswerProvider`. It is given no tools, so it can only write text. */

import Anthropic from '@anthropic-ai/sdk';
import type { AnswerProvider } from '@call-copilot/contracts';

import { DEFAULT_ANSWER_CONFIG, type AnswerConfig } from './config.js';
import { ANSWER_INSTRUCTIONS, renderQuestion, renderStack } from './prompt.js';

export type ClaudeAnswerOptions = {
  readonly apiKey: string;
  readonly config?: Partial<AnswerConfig>;
  /** Replaces the network in tests. */
  readonly fetch?: typeof fetch;
};

type AnswerInput = Parameters<AnswerProvider['streamAnswer']>[0];
type AnswerEvent =
  ReturnType<AnswerProvider['streamAnswer']> extends AsyncIterable<infer E> ? E : never;

/** Messages are ours, never the provider's, which can quote the request. */
function describe(error: unknown): { code: string; message: string } {
  if (error instanceof Anthropic.AuthenticationError) {
    return { code: 'auth', message: 'Claude rejected the API key.' };
  }
  if (error instanceof Anthropic.PermissionDeniedError) {
    return { code: 'permission', message: 'This API key may not use the selected Claude model.' };
  }
  if (error instanceof Anthropic.NotFoundError) {
    return { code: 'model', message: 'The selected Claude model was not found.' };
  }
  if (error instanceof Anthropic.RateLimitError) {
    return { code: 'rate_limit', message: 'Claude rate limit reached. Try again shortly.' };
  }
  if (error instanceof Anthropic.APIConnectionTimeoutError) {
    return { code: 'timeout', message: 'Claude took too long to respond.' };
  }
  if (error instanceof Anthropic.APIConnectionError) {
    return { code: 'network', message: 'Could not reach Claude.' };
  }
  if (error instanceof Anthropic.BadRequestError) {
    return {
      code: 'request',
      message:
        'Claude refused the request (400). Check the account’s credit, its data-retention setting and the model settings.',
    };
  }
  if (error instanceof Anthropic.APIError) {
    return { code: 'provider', message: `Claude returned an error (${error.status ?? 'stream'}).` };
  }
  return { code: 'unknown', message: 'The answer stopped unexpectedly.' };
}

export class ClaudeAnswerProvider implements AnswerProvider {
  readonly #client: Anthropic;
  readonly #config: AnswerConfig;
  readonly #active = new Map<string, AbortController>();

  constructor(options: ClaudeAnswerOptions) {
    this.#config = { ...DEFAULT_ANSWER_CONFIG, ...options.config };
    // Set explicitly so environment variables cannot redirect code excerpts or
    // substitute another credential.
    this.#client = new Anthropic({
      apiKey: options.apiKey,
      authToken: null,
      baseURL: 'https://api.anthropic.com',
      timeout: this.#config.timeoutMs,
      maxRetries: 1,
      ...(options.fetch ? { fetch: options.fetch } : {}),
    });
  }

  async *streamAnswer(input: AnswerInput): AsyncGenerator<AnswerEvent> {
    const { requestId } = input.question;
    const controller = new AbortController();
    this.#active.get(requestId)?.abort();
    this.#active.set(requestId, controller);
    let partial = false;

    try {
      yield { type: 'answer.sources', sourceIds: input.evidence.items.map((i) => i.sourceId) };

      const { model, effort, maxTokens } = this.#config;
      const request = {
        model,
        max_tokens: maxTokens,
        output_config: { effort },
        system: [
          { type: 'text' as const, text: ANSWER_INSTRUCTIONS },
          {
            type: 'text' as const,
            text: renderStack(input.stack),
            cache_control: { type: 'ephemeral' as const, ttl: '1h' as const },
          },
        ],
        messages: [{ role: 'user' as const, content: renderQuestion(input) }],
      };
      // If a safety check declines, the API retries on another Claude model
      // inside the same call. Haiku has no such fallback.
      const stream = this.#client.beta.messages.stream(
        model.includes('haiku')
          ? request
          : { ...request, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' },
        { signal: controller.signal },
      );

      for await (const event of stream) {
        if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
          partial = true;
          yield { type: 'answer.delta', text: event.delta.text };
        }
      }

      const message = await stream.finalMessage();
      if (message.stop_reason !== 'end_turn') {
        yield {
          type: 'operation.failed',
          code: message.stop_reason ?? 'unknown',
          message:
            message.stop_reason === 'refusal'
              ? 'Claude declined to answer this.'
              : 'The answer was cut off before it finished.',
          partial,
        };
        return;
      }
      const { usage } = message;
      yield {
        type: 'answer.completed',
        usage: {
          provider: 'claude',
          model: message.model,
          inputTokens: usage.input_tokens,
          outputTokens: usage.output_tokens,
          cacheReadTokens: usage.cache_read_input_tokens ?? 0,
          cacheWriteTokens: usage.cache_creation_input_tokens ?? 0,
        },
      };
    } catch (error) {
      if (controller.signal.aborted) yield { type: 'answer.canceled' };
      else yield { type: 'operation.failed', ...describe(error), partial };
    } finally {
      // Also stops the request when the consumer stops reading early.
      controller.abort();
      if (this.#active.get(requestId) === controller) this.#active.delete(requestId);
    }
  }

  cancel(requestId: string): void {
    this.#active.get(requestId)?.abort();
  }
}
