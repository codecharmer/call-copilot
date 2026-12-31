/** What the test plays on the call side, and what the person reads aloud. */
export const SENTENCES = {
  call: 'Where do we validate the login form, and does it check the password on the server?',
  me: 'The settings page saves each change, and then refreshes the cache in the background.',
};

export const words = (text) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9' ]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean);

/** Share of words wrong, missing or added, against the expected text (word error rate). */
export function wordErrorRate(expected, actual) {
  const want = words(expected);
  const got = words(actual);
  let row = got.map((_, i) => i + 1);
  row.unshift(0);
  want.forEach((word, i) => {
    const next = [i + 1];
    got.forEach((other, j) => {
      next.push(Math.min(row[j + 1] + 1, next[j] + 1, row[j] + (word === other ? 0 : 1)));
    });
    row = next;
  });
  return want.length ? row[got.length] / want.length : 0;
}

/** Share of the expected words that turn up at all. Used to spot one source leaking into the other. */
export function overlap(expected, actual) {
  const got = new Set(words(actual));
  const want = [...new Set(words(expected))];
  return want.filter((w) => got.has(w)).length / want.length;
}

/** Latest revision of each segment, joined in order. */
export function textOf(segments) {
  const latest = new Map();
  for (const s of segments) latest.set(`${s.streamEpoch}:${s.sequence}`, s);
  return [...latest.values()].map((s) => s.text).join(' ');
}

const MAX_ERROR = 0.25;

/** `heard[step][source]` is the text each source produced during that step. */
export function judge(heard) {
  const callErrorRate = wordErrorRate(SENTENCES.call, heard.call.call);
  const meErrorRate = wordErrorRate(SENTENCES.me, heard.me.me);
  return {
    callTranscribed: callErrorRate <= MAX_ERROR,
    meTranscribed: meErrorRate <= MAX_ERROR,
    callStaysOutOfMe: overlap(SENTENCES.call, heard.call.me) < 0.3,
    meStaysOutOfCall: overlap(SENTENCES.me, heard.me.call) < 0.3,
    callErrorRate,
    meErrorRate,
  };
}
