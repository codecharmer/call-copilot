import type { TranscriptSegment } from '@call-copilot/contracts';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  checkDeepgramKey,
  DEFAULT_DEEPGRAM_CONFIG,
  deepgramListenUrl,
  DeepgramTranscription,
  type SocketLike,
} from '../src/index.js';

class FakeSocket implements SocketLike {
  static all: FakeSocket[] = [];
  binaryType = '';
  bufferedAmount = 0;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  sent: Array<string | ArrayBuffer> = [];
  closed = false;
  constructor(
    readonly url: string,
    readonly protocols: string[],
  ) {
    FakeSocket.all.push(this);
  }
  send(data: string | ArrayBuffer) {
    this.sent.push(data);
  }
  close() {
    this.closed = true;
  }
  say(message: object) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
  result(transcript: string, flags: { final?: boolean; end?: boolean; start?: number } = {}) {
    this.say({
      type: 'Results',
      start: flags.start ?? 0,
      duration: 1,
      is_final: flags.final ?? false,
      speech_final: flags.end ?? false,
      channel: { alternatives: [{ transcript }] },
    });
  }
}

const KEY = 'not-a-real-key';
const frame = (timestampMs: number) => ({
  source: 'call' as const,
  timestampMs,
  sampleRateHz: 16_000,
  channels: 1,
  pcm: new ArrayBuffer(4),
});
const socket = (index: number) => FakeSocket.all[index]!;

function create() {
  const stream = new DeepgramTranscription({
    key: KEY,
    source: 'call',
    sessionId: 's',
    openSocket: (url, protocols) => new FakeSocket(url, protocols),
    checkKey: async () => 'ok',
  });
  const segments: TranscriptSegment[] = [];
  const states: string[] = [];
  const errors: string[] = [];
  stream.onSegment((s) => segments.push(s));
  stream.onConnectionState((e) => states.push(`${e.payload.state}:${e.payload.epoch}`));
  stream.onError((e) => errors.push(e.payload.code));
  return { stream, segments, states, errors };
}

async function connected() {
  const made = create();
  const ready = made.stream.connect();
  await vi.advanceTimersByTimeAsync(0);
  socket(0).onopen?.();
  await ready;
  return made;
}

beforeEach(() => {
  vi.useFakeTimers();
  FakeSocket.all = [];
});
afterEach(() => vi.useRealTimers());

test('asks for what the pipeline needs and keeps the key out of the URL', async () => {
  await connected();
  const url = new URL(socket(0).url);
  expect(Object.fromEntries(url.searchParams)).toMatchObject({
    model: 'nova-3',
    encoding: 'linear16',
    sample_rate: '16000',
    interim_results: 'true',
    mip_opt_out: 'true',
  });
  expect(socket(0).url).not.toContain(KEY);
  expect(socket(0).protocols).toEqual(['token', KEY]);
});

test('repeats keyterm for each term', () => {
  const url = deepgramListenUrl({ ...DEFAULT_DEEPGRAM_CONFIG, keyterms: ['wp_query', 'ACF Pro'] });
  expect(new URL(url).searchParams.getAll('keyterm')).toEqual(['wp_query', 'ACF Pro']);
});

test('revises interim text, then moves to the next segment', async () => {
  const { stream, segments } = await connected();
  stream.sendAudio(frame(5_000));
  socket(0).result('where is');
  socket(0).result('where is the');
  socket(0).result('Where is the login?', { final: true });
  socket(0).result('and the', { start: 2 });
  expect(segments.map((s) => [s.sequence, s.revision, s.isFinal])).toEqual([
    [0, 0, false],
    [0, 1, false],
    [0, 2, true],
    [1, 0, false],
  ]);
  // Deepgram's clock is mapped back onto the capture clock.
  expect(segments[3]).toMatchObject({ startMs: 7_000, endMs: 8_000, source: 'call' });
});

test('speech_final ends the turn once, even if UtteranceEnd follows', async () => {
  const { segments } = await connected();
  socket(0).result('first part', { final: true });
  socket(0).result('second part', { final: true, end: true });
  socket(0).say({ type: 'UtteranceEnd', last_word_end: 1 });
  expect(segments.map((s) => s.isTurnEnd)).toEqual([false, true]);
});

test.each([
  ['an empty speech_final', (s: FakeSocket) => s.result('', { final: true, end: true })],
  ['UtteranceEnd alone', (s: FakeSocket) => s.say({ type: 'UtteranceEnd' })],
])('%s re-issues the last final segment as the turn end', async (_name, end) => {
  const { segments } = await connected();
  socket(0).result('is it cached?', { final: true });
  end(socket(0));
  expect(segments).toHaveLength(2);
  expect(segments[1]).toMatchObject({ text: 'is it cached?', sequence: 0, isTurnEnd: true });
  expect(segments[1]!.revision).toBeGreaterThan(segments[0]!.revision);
});

test('silence and malformed messages produce nothing', async () => {
  const { segments, errors } = await connected();
  socket(0).result('', { final: true, end: true });
  socket(0).onmessage?.({ data: '{nope' });
  socket(0).onmessage?.({ data: new ArrayBuffer(2) });
  socket(0).say({ type: 'Results' });
  expect(segments).toEqual([]);
  expect(errors).toEqual([]);
});

test('a dropped connection reopens as a new epoch with only recent audio', async () => {
  const { stream, segments, states } = await connected();
  const old = socket(0);
  const late = old.onmessage;
  stream.sendAudio(frame(0));
  old.onclose?.({ code: 1011 });
  for (let t = 100; t <= 5_000; t += 100) stream.sendAudio(frame(t));
  await vi.advanceTimersByTimeAsync(250);
  socket(1).onopen?.();
  expect(socket(1).sent).toHaveLength(21);
  late?.({ data: JSON.stringify({ type: 'Results', is_final: true }) });
  socket(1).result('back again', { final: true });
  expect(segments).toHaveLength(1);
  expect(segments[0]).toMatchObject({ streamEpoch: 2, sequence: 0, startMs: 3_000 });
  expect(states).toEqual(['connected:1', 'reconnecting:1', 'connected:2']);
});

test('a stalled connection is replaced instead of sending old audio late', async () => {
  const { stream, states } = await connected();
  socket(0).bufferedAmount = 100_000;
  stream.sendAudio(frame(1));
  expect(socket(0).closed).toBe(true);
  await vi.advanceTimersByTimeAsync(250);
  socket(1).onopen?.();
  expect(socket(1).sent).toHaveLength(1);
  expect(states).toEqual(['connected:1', 'reconnecting:1', 'connected:2']);
});

test('gives up with an error when reconnecting keeps failing', async () => {
  const { stream, states, errors } = await connected();
  socket(0).onclose?.({ code: 1006 });
  for (let i = 1; i <= DEFAULT_DEEPGRAM_CONFIG.reconnectDelaysMs.length; i++) {
    await vi.advanceTimersByTimeAsync(8_000);
    FakeSocket.all.at(-1)!.onerror?.();
  }
  await vi.advanceTimersByTimeAsync(60_000);
  expect(errors).toEqual(['stream-lost']);
  expect(states.at(-1)).toMatch(/^closed/);
  expect(FakeSocket.all).toHaveLength(7);
  stream.sendAudio(frame(1));
});

test('sends a text KeepAlive only when audio stops', async () => {
  const { stream } = await connected();
  for (let t = 0; t < 9_000; t += 1_000) {
    stream.sendAudio(frame(t));
    await vi.advanceTimersByTimeAsync(1_000);
  }
  expect(socket(0).sent.filter((m) => typeof m === 'string')).toEqual([]);
  await vi.advanceTimersByTimeAsync(9_000);
  expect(socket(0).sent).toContain('{"type":"KeepAlive"}');
});

test('close takes no more audio, collects the last words, and does not reconnect', async () => {
  const { stream, segments, states } = await connected();
  const closing = stream.close();
  stream.sendAudio(frame(1));
  expect(socket(0).sent).toEqual(['{"type":"CloseStream"}']);
  socket(0).result('last words', { final: true, end: true });
  socket(0).onclose?.({ code: 1000 });
  await closing;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(segments[0]!.text).toBe('last words');
  expect(states.at(-1)).toBe('closed:1');
  expect(FakeSocket.all).toHaveLength(1);
});

test('close does not hang when Deepgram never answers', async () => {
  const { stream } = await connected();
  const closing = stream.close();
  await vi.advanceTimersByTimeAsync(DEFAULT_DEEPGRAM_CONFIG.closeTimeoutMs);
  await closing;
  expect(socket(0).closed).toBe(true);
});

test('a rejected key fails before any audio stream is opened', async () => {
  const stream = new DeepgramTranscription({
    key: KEY,
    source: 'me',
    sessionId: 's',
    openSocket: (url, protocols) => new FakeSocket(url, protocols),
    checkKey: async () => 'rejected',
  });
  await expect(stream.connect()).rejects.toThrow('rejected the API key');
  expect(FakeSocket.all).toEqual([]);
});

test('a first connection that never opens rejects instead of hanging', async () => {
  const { stream } = create();
  const failed = expect(stream.connect()).rejects.toThrow('Could not open');
  await vi.advanceTimersByTimeAsync(DEFAULT_DEEPGRAM_CONFIG.connectTimeoutMs);
  await failed;
  expect(socket(0).closed).toBe(true);
});

test('tells a bad key from a network problem', async () => {
  const respond = (status: number) => async () => new Response('', { status });
  expect(await checkDeepgramKey(KEY, respond(200))).toBe('ok');
  expect(await checkDeepgramKey(KEY, respond(401))).toBe('rejected');
  expect(await checkDeepgramKey(KEY, respond(503))).toBe('unreachable');
  const offline = async () => Promise.reject(new Error('offline'));
  expect(await checkDeepgramKey(KEY, offline)).toBe('unreachable');
});
