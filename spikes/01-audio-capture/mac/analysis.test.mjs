import assert from 'node:assert/strict';
import test from 'node:test';
import { FLOOR_DB, judge, measure, toneDb } from './app/analysis.js';

const RATE = 48000;
const HZ = { loud: 1000, quiet: 1700 };

/** Mixes sine parts ([hz, amplitude]) with uniform noise. */
function signal(parts, noise = 0, seconds = 3) {
  const out = new Float32Array(RATE * seconds);
  for (let i = 0; i < out.length; i++) {
    for (const [hz, a] of parts) out[i] += a * Math.sin((2 * Math.PI * hz * i) / RATE);
    out[i] += noise * (Math.random() * 2 - 1);
  }
  return out;
}
const m = (parts, noise) => measure(signal(parts, noise), RATE, HZ);

const ROOM = 0.003;
const good = () => ({
  quiet: { call: m([]), mic: m([], ROOM) },
  loudTone: { call: m([[1000, 0.2]]), mic: m([[1000, 0.02]], ROOM) },
  quietTone: { call: m([[1700, 0.002]]), mic: m([], ROOM) },
  speaking: { call: m([]), mic: m([[220, 0.1]], ROOM) },
});

test('tone level is the peak amplitude in dBFS', () => {
  assert.ok(Math.abs(toneDb(signal([[1000, 0.1]]), 1000, RATE) + 20) < 0.1);
  assert.equal(toneDb(new Float32Array(RATE), 1000, RATE), FLOOR_DB);
});

test('separate sources pass, with speaker bleed reported but not failed', () => {
  for (let i = 0; i < 10; i++) {
    const checks = judge(good());
    assert.ok(checks.callAudioCaptured && checks.micCaptured);
    assert.ok(checks.voiceStaysOutOfCall && checks.callStaysOutOfMic);
    assert.ok(checks.speakerBleedIntoMicDb > 10);
  }
});

test('a dead call stream fails', () => {
  const phases = good();
  for (const phase of Object.values(phases)) phase.call = m([]);
  const checks = judge(phases);
  assert.equal(checks.callAudioCaptured, false);
  assert.equal(checks.callStaysOutOfMic, false);
});

test('a dead microphone fails', () => {
  const phases = good();
  for (const phase of Object.values(phases)) phase.mic = m([]);
  const checks = judge(phases);
  assert.equal(checks.micCaptured, false);
  assert.equal(checks.micDead, true);
  // Silence is not evidence that call sound stays out of the microphone.
  assert.equal(checks.callStaysOutOfMic, false);
});

test('one mixed stream posing as two fails both separation checks', () => {
  const phases = good();
  phases.quietTone.mic = m([[1700, 0.002]], ROOM);
  phases.speaking.call = phases.speaking.mic;
  const checks = judge(phases);
  assert.equal(checks.callStaysOutOfMic, false);
  assert.equal(checks.voiceStaysOutOfCall, false);
});
