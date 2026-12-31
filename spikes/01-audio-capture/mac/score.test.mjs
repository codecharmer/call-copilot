import assert from 'node:assert/strict';
import test from 'node:test';
import { judge, SENTENCES, textOf, wordErrorRate } from './transcript-app/score.mjs';

test('word error rate counts wrong, missing and added words, not punctuation or case', () => {
  assert.equal(wordErrorRate('Is it cached?', 'is it cached'), 0);
  assert.equal(wordErrorRate('one two three four', 'one too three four'), 0.25);
  assert.equal(wordErrorRate('one two three four', 'one two'), 0.5);
  assert.equal(wordErrorRate('one two', 'one two three'), 0.5);
  assert.equal(wordErrorRate('one two', ''), 1);
});

test('text uses the latest revision of each segment', () => {
  const segment = (sequence, text) => ({ streamEpoch: 1, sequence, text });
  assert.equal(
    textOf([segment(0, 'where'), segment(0, 'Where is'), segment(1, 'it?')]),
    'Where is it?',
  );
});

const quiet = { call: '', me: '' };

test('clean separate transcripts pass every check', () => {
  const checks = judge({
    call: { ...quiet, call: SENTENCES.call },
    me: { ...quiet, me: SENTENCES.me },
  });
  assert.ok(checks.callTranscribed && checks.meTranscribed);
  assert.ok(checks.callStaysOutOfMe && checks.meStaysOutOfCall);
});

test('speakers leaking the call into the microphone fail', () => {
  const both = { call: SENTENCES.call, me: SENTENCES.call };
  assert.equal(judge({ call: both, me: quiet }).callStaysOutOfMe, false);
});

test('silence is not a pass', () => {
  const checks = judge({ call: quiet, me: quiet });
  assert.equal(checks.callTranscribed, false);
  assert.equal(checks.meTranscribed, false);
});
