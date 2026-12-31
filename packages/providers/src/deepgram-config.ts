/** Deepgram settings in one place (ADR 0005). */

export type DeepgramConfig = {
  readonly model: string;
  readonly language: string;
  /** Silence after speech before Deepgram finalizes and marks the end of a turn. */
  readonly endpointingMs: number;
  /** Fallback turn end from word timings, for noisy audio. Deepgram's minimum is 1000. */
  readonly utteranceEndMs: number;
  /** Keeps audio out of Deepgram's model training, and out of its storage. Affects the price. */
  readonly optOutOfTraining: boolean;
  /** Product and code names Deepgram should listen for. */
  readonly keyterms: readonly string[];
  readonly sampleRateHz: number;
  /** Audio held while (re)connecting. Older audio is dropped, never replayed late. */
  readonly maxQueueMs: number;
  readonly connectTimeoutMs: number;
  readonly keepAliveMs: number;
  /** How long close() waits for the last words. */
  readonly closeTimeoutMs: number;
  /** Wait before each reconnect attempt. When they run out, the stream fails. */
  readonly reconnectDelaysMs: readonly number[];
};

export const DEFAULT_DEEPGRAM_CONFIG: DeepgramConfig = {
  model: 'nova-3',
  language: 'en',
  endpointingMs: 300,
  utteranceEndMs: 1000,
  optOutOfTraining: true,
  keyterms: [],
  sampleRateHz: 16_000,
  maxQueueMs: 2_000,
  connectTimeoutMs: 8_000,
  keepAliveMs: 4_000,
  closeTimeoutMs: 2_000,
  reconnectDelaysMs: [250, 500, 1_000, 2_000, 4_000, 8_000],
};

export function deepgramListenUrl(config: DeepgramConfig): string {
  const url = new URL('wss://api.deepgram.com/v1/listen');
  const set = (name: string, value: string | number | boolean) =>
    url.searchParams.set(name, String(value));
  set('model', config.model);
  set('language', config.language);
  set('encoding', 'linear16');
  set('sample_rate', config.sampleRateHz);
  set('channels', 1);
  set('interim_results', true);
  set('punctuate', true);
  set('endpointing', config.endpointingMs);
  set('utterance_end_ms', config.utteranceEndMs);
  set('mip_opt_out', config.optOutOfTraining);
  for (const term of config.keyterms) url.searchParams.append('keyterm', term);
  return url.toString();
}
