/**
 * Streaming transcription through Deepgram, behind the TranscriptionProvider contract.
 *
 * One instance and one socket per audio source, so "call" and "me" fail, reconnect and are labelled
 * independently. Nothing here logs or stores audio, transcript text or the key.
 */

import type {
  AudioFrame,
  AudioSourceKind,
  EventEnvelope,
  EventType,
  Listener,
  TranscriptionProvider,
  TranscriptSegment,
  Unsubscribe,
} from '@call-copilot/contracts';
import {
  DEFAULT_DEEPGRAM_CONFIG,
  deepgramListenUrl,
  type DeepgramConfig,
} from './deepgram-config.js';
import { checkDeepgramKey, type KeyCheck } from './deepgram-key.js';

/** The part of the standard WebSocket this adapter uses, so tests can supply a fake. */
export type SocketLike = {
  binaryType: string;
  readonly bufferedAmount: number;
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: (() => void) | null;
  onclose: ((event: { code: number }) => void) | null;
  send(data: string | ArrayBuffer): void;
  close(): void;
};

export type DeepgramOptions = {
  readonly key: string;
  readonly source: AudioSourceKind;
  readonly sessionId: string;
  readonly config?: Partial<DeepgramConfig>;
  readonly openSocket?: (url: string, protocols: string[]) => SocketLike;
  readonly checkKey?: (key: string) => Promise<KeyCheck>;
};

type ConnectionState = { state: 'connected' | 'reconnecting' | 'closed'; epoch: number };
type StreamError = { code: string; message: string; retryable: boolean };

type Epoch = {
  readonly number: number;
  readonly socket: SocketLike;
  open: boolean;
  /** Capture time of the first audio sent; Deepgram's own times count from there. */
  baseMs: number | undefined;
  sequence: number;
  revision: number;
  /** Last final segment whose turn has not been ended yet. */
  unended: TranscriptSegment | undefined;
};

export class DeepgramTranscription implements TranscriptionProvider {
  private readonly config: DeepgramConfig;
  private readonly segmentListeners = new Set<(segment: TranscriptSegment) => void>();
  private readonly stateListeners = new Set<Listener<ConnectionState>>();
  private readonly errorListeners = new Set<Listener<StreamError>>();
  private queue: AudioFrame[] = [];
  private epoch: Epoch | undefined;
  private epochs = 0;
  private failures = 0;
  private lastSentAt = 0;
  private closing = false;
  private keepAlive: ReturnType<typeof setInterval> | undefined;
  private retry: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly options: DeepgramOptions) {
    this.config = { ...DEFAULT_DEEPGRAM_CONFIG, ...options.config };
  }

  /** Resolves once audio can flow. Rejects on a bad key or when the first connection fails. */
  async connect(): Promise<void> {
    if (this.epoch || this.closing) throw new Error('This stream was already started');
    const check = await (this.options.checkKey ?? checkDeepgramKey)(this.options.key);
    if (check === 'rejected') throw new Error('Deepgram rejected the API key');
    if (check === 'unreachable') throw new Error('Could not reach Deepgram');
    if (this.closing) throw new Error('Stopped before connecting');
    await this.openEpoch();
    this.keepAlive = setInterval(() => {
      const epoch = this.epoch;
      if (epoch?.open && Date.now() - this.lastSentAt >= this.config.keepAliveMs) {
        // Must be a text frame.
        epoch.socket.send(JSON.stringify({ type: 'KeepAlive' }));
      }
    }, this.config.keepAliveMs);
  }

  sendAudio(frame: AudioFrame): void {
    if (this.closing) return;
    if (frame.sampleRateHz !== this.config.sampleRateHz || frame.channels !== 1) {
      throw new Error(`Expected mono audio at ${this.config.sampleRateHz} Hz`);
    }
    if (this.epoch && this.isStalled(this.epoch)) {
      // Audio is piling up unsent. Start over with current audio instead of replaying it late.
      this.retire(this.epoch);
      this.scheduleReconnect();
    }
    if (this.epoch?.open) {
      this.sendNow(this.epoch, frame);
      return;
    }
    this.queue.push(frame);
    while (frame.timestampMs - this.queue[0]!.timestampMs > this.config.maxQueueMs) {
      this.queue.shift();
    }
  }

  /** Stops taking audio at once, then waits briefly for the last words. */
  async close(): Promise<void> {
    if (this.closing) return;
    this.closing = true;
    clearInterval(this.keepAlive);
    clearTimeout(this.retry);
    this.queue = [];
    const epoch = this.epoch;
    if (epoch?.open) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, this.config.closeTimeoutMs);
        epoch.socket.onclose = () => {
          clearTimeout(timer);
          resolve();
        };
        epoch.socket.send(JSON.stringify({ type: 'CloseStream' }));
      });
    }
    this.retire(epoch);
    this.emitState('closed');
  }

  onSegment(listener: (segment: TranscriptSegment) => void): Unsubscribe {
    this.segmentListeners.add(listener);
    return () => this.segmentListeners.delete(listener);
  }

  onConnectionState(listener: Listener<ConnectionState>): Unsubscribe {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  onError(listener: Listener<StreamError>): Unsubscribe {
    this.errorListeners.add(listener);
    return () => this.errorListeners.delete(listener);
  }

  private openEpoch(): Promise<void> {
    const open = this.options.openSocket ?? defaultSocket;
    // Documented alternative to an Authorization header, which WebSocket cannot set.
    const socket = open(deepgramListenUrl(this.config), ['token', this.options.key]);
    socket.binaryType = 'arraybuffer';
    const epoch: Epoch = {
      number: ++this.epochs,
      socket,
      open: false,
      baseMs: undefined,
      sequence: 0,
      revision: 0,
      unended: undefined,
    };
    this.epoch = epoch;

    return new Promise((resolve, reject) => {
      const lost = () => {
        clearTimeout(timer);
        reject(new Error('Could not open the Deepgram stream'));
        if (this.epoch !== epoch) return;
        const wasOpen = epoch.open;
        this.retire(epoch);
        // The first connection belongs to connect(), which reports its own failure.
        if (!this.closing && (wasOpen || epoch.number > 1)) this.scheduleReconnect();
      };
      const timer = setTimeout(lost, this.config.connectTimeoutMs);
      socket.onopen = () => {
        if (this.epoch !== epoch) return;
        clearTimeout(timer);
        epoch.open = true;
        this.lastSentAt = Date.now();
        const waiting = this.queue;
        this.queue = [];
        for (const frame of waiting) this.sendNow(epoch, frame);
        this.emitState('connected');
        resolve();
      };
      socket.onmessage = (event) => {
        if (this.epoch === epoch) this.receive(epoch, event.data);
      };
      socket.onerror = lost;
      socket.onclose = lost;
    });
  }

  private isStalled(epoch: Epoch): boolean {
    const bytesPerMs = (this.config.sampleRateHz * 2) / 1000;
    return epoch.open && epoch.socket.bufferedAmount > this.config.maxQueueMs * bytesPerMs;
  }

  private scheduleReconnect(): void {
    const delay = this.config.reconnectDelaysMs[this.failures++];
    if (delay === undefined) {
      this.closing = true;
      clearInterval(this.keepAlive);
      this.queue = [];
      this.emitError('stream-lost', 'Lost the connection to Deepgram', false);
      this.emitState('closed');
      return;
    }
    this.emitState('reconnecting');
    this.retry = setTimeout(() => {
      // A failure schedules the next attempt itself.
      this.openEpoch().catch(() => {});
    }, delay);
  }

  private sendNow(epoch: Epoch, frame: AudioFrame): void {
    epoch.baseMs ??= frame.timestampMs;
    epoch.socket.send(frame.pcm);
    this.lastSentAt = Date.now();
  }

  private receive(epoch: Epoch, data: unknown): void {
    let message: unknown;
    try {
      message = typeof data === 'string' ? JSON.parse(data) : undefined;
    } catch {
      message = undefined;
    }
    if (!isRecord(message)) return;
    // Any message proves the stream works, so the next outage starts with short waits again.
    this.failures = 0;
    if (message['type'] === 'Results') this.receiveResults(epoch, message);
    else if (message['type'] === 'UtteranceEnd') this.endTurn(epoch);
    else if (message['type'] === 'Error') {
      // Never the provider's own text: it may echo what was sent.
      this.emitError('provider-error', 'Deepgram reported an error', true);
    }
  }

  private receiveResults(epoch: Epoch, message: Record<string, unknown>): void {
    const text = transcriptOf(message);
    const isFinal = message['is_final'] === true;
    const isTurnEnd = isFinal && message['speech_final'] === true;
    if (!text) {
      // An empty final result still closes the segment, and may be the only sign the turn ended.
      if (isTurnEnd) this.endTurn(epoch);
      return;
    }
    const startMs = (epoch.baseMs ?? 0) + numberOf(message['start']) * 1000;
    const segment: TranscriptSegment = {
      source: this.options.source,
      streamEpoch: epoch.number,
      sequence: epoch.sequence,
      text,
      startMs,
      endMs: startMs + numberOf(message['duration']) * 1000,
      isFinal,
      isTurnEnd,
      revision: epoch.revision++,
    };
    if (isFinal) {
      epoch.sequence++;
      epoch.revision = 0;
      epoch.unended = isTurnEnd ? undefined : segment;
    }
    this.emitSegment(segment);
  }

  /** Marks the last final segment as the end of a turn, unless speech_final already did. */
  private endTurn(epoch: Epoch): void {
    const last = epoch.unended;
    if (!last) return;
    epoch.unended = undefined;
    this.emitSegment({ ...last, isTurnEnd: true, revision: last.revision + 1 });
  }

  private retire(epoch: Epoch | undefined): void {
    if (!epoch) return;
    epoch.open = false;
    if (this.epoch === epoch) this.epoch = undefined;
    const { socket } = epoch;
    socket.onopen = socket.onmessage = socket.onclose = null;
    // Closing a socket that is still connecting raises one more error event.
    socket.onerror = () => {};
    socket.close();
  }

  private emitSegment(segment: TranscriptSegment): void {
    for (const listener of this.segmentListeners) listener(segment);
  }

  private emitState(state: ConnectionState['state']): void {
    const event = this.envelope('capture.status', { state, epoch: this.epochs });
    for (const listener of this.stateListeners) listener(event);
  }

  private emitError(code: string, message: string, retryable: boolean): void {
    const event = this.envelope('operation.failed', { code, message, retryable });
    for (const listener of this.errorListeners) listener(event);
  }

  private envelope<T>(type: EventType, payload: T): EventEnvelope<T> {
    return {
      eventId: crypto.randomUUID(),
      sessionId: this.options.sessionId,
      timestampMs: Date.now(),
      type,
      payload,
    };
  }
}

function defaultSocket(url: string, protocols: string[]): SocketLike {
  return new WebSocket(url, protocols) as unknown as SocketLike;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function numberOf(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function transcriptOf(message: Record<string, unknown>): string {
  const channel = message['channel'];
  const alternatives = isRecord(channel) ? channel['alternatives'] : undefined;
  const first: unknown = Array.isArray(alternatives) ? alternatives[0] : undefined;
  const text = isRecord(first) ? first['transcript'] : undefined;
  return typeof text === 'string' ? text.trim() : '';
}
