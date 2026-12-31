// Pure measurements, so they can be tested without any audio hardware.
export const FLOOR_DB = -120;
const MAX_LEAK_DB = -40;

export const toDb = (amplitude) =>
  amplitude > 0 ? Math.max(FLOOR_DB, 20 * Math.log10(amplitude)) : FLOOR_DB;

export function rmsDb(samples) {
  let sum = 0;
  for (const s of samples) sum += s * s;
  return toDb(Math.sqrt(sum / Math.max(1, samples.length)));
}

/**
 * Level of one frequency, as peak amplitude in dBFS (Hann-windowed Goertzel). Averages the power of
 * half-second windows, because a single window of plain room noise can swing by 10 dB on its own.
 */
export function toneDb(samples, hz, sampleRate) {
  const size = Math.min(samples.length, Math.round(sampleRate / 2));
  if (size === 0) return FLOOR_DB;
  const coeff = 2 * Math.cos((2 * Math.PI * hz) / sampleRate);
  let total = 0;
  let windows = 0;
  for (let from = 0; from + size <= samples.length; from += Math.ceil(size / 2)) {
    let s1 = 0;
    let s2 = 0;
    for (let i = 0; i < size; i++) {
      const hann = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size);
      const s0 = samples[from + i] * hann + coeff * s1 - s2;
      s2 = s1;
      s1 = s0;
    }
    total += Math.max(0, s1 * s1 + s2 * s2 - coeff * s1 * s2);
    windows++;
  }
  return toDb((4 * Math.sqrt(total / windows)) / size);
}

export function measure(samples, sampleRate, tones) {
  let zeros = 0;
  for (const s of samples) if (s === 0) zeros++;
  return {
    seconds: samples.length / sampleRate,
    rmsDb: rmsDb(samples),
    exactZeroShare: samples.length ? zeros / samples.length : 1,
    tone1000Db: toneDb(samples, tones.loud, sampleRate),
    tone1700Db: toneDb(samples, tones.quiet, sampleRate),
  };
}

/** Turns phase measurements into pass/fail checks. `phases.<phase>.<source>` is a measure(). */
export function judge(phases) {
  const { quiet, loudTone, quietTone, speaking } = phases;
  const rise = (phase, source, key) => phase[source][key] - quiet[source][key];
  const callHeardLoud = rise(loudTone, 'call', 'tone1000Db') >= 20;
  const callHeardQuiet = rise(quietTone, 'call', 'tone1700Db') >= 15;
  const micHeardVoice = rise(speaking, 'mic', 'rmsDb') >= 10;
  // A real microphone always has some noise. Exact zeros mean the device is off, muted, or shut
  // inside a closed laptop, even though macOS reports a live, permitted track.
  const micDead = Object.values(phases).every((phase) => phase.mic.exactZeroShare === 1);
  // How far the loud tone drops between the call source and the microphone. The soft tone is no use
  // here: ordinary room noise during its few seconds can look like a leak.
  const leakDb = loudTone.mic.tone1000Db - loudTone.call.tone1000Db;
  const otherSound = speaking.call.rmsDb > -60 || quiet.call.rmsDb > -60;
  return {
    callAudioCaptured: callHeardLoud && callHeardQuiet,
    micCaptured: micHeardVoice,
    // Your voice is on the mic and not on the call source.
    voiceStaysOutOfCall: micHeardVoice && speaking.call.rmsDb < -60,
    // On speakers the microphone hears the call through the air; with headphones it should not.
    callStaysOutOfMic: !micDead && callHeardLoud && leakDb < MAX_LEAK_DB,
    micDead,
    // Context, not failures.
    callLeakIntoMicDb: leakDb,
    otherSoundWasPlaying: otherSound,
  };
}

/** Correlation of two level series; high means one source is leaking into the other. */
export function correlation(a, b) {
  const n = Math.min(a.length, b.length);
  if (n < 2) return 0;
  let ma = 0;
  let mb = 0;
  for (let i = 0; i < n; i++) {
    ma += a[i] / n;
    mb += b[i] / n;
  }
  let ab = 0;
  let aa = 0;
  let bb = 0;
  for (let i = 0; i < n; i++) {
    ab += (a[i] - ma) * (b[i] - mb);
    aa += (a[i] - ma) ** 2;
    bb += (b[i] - mb) ** 2;
  }
  return aa && bb ? ab / Math.sqrt(aa * bb) : 0;
}
