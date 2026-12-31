import { correlation, judge, measure, rmsDb } from './analysis.js';

const $ = (id) => document.getElementById(id);
const selfTest = new URLSearchParams(location.search).has('selftest');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const say = (text) => ($('now').textContent = text);
const HZ = { loud: 1000, quiet: 1700 };
const ACTIVE_DB = -55;

/** Opens both sources on one AudioContext, so their frames share a monotonic clock. */
async function openSources() {
  const events = [];
  const context = new AudioContext({ sampleRate: 48000 });
  await context.audioWorklet.addModule('worklet.js');
  let streams;
  let fake;
  let micPermission;
  if (selfTest) {
    fake = fakeSources(context);
    streams = fake.streams;
  } else {
    // System audio first: getDisplayMedia needs the click that started this to still be fresh.
    const call = await navigator.mediaDevices.getDisplayMedia({
      video: true,
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
    micPermission = await window.spike.micPermission();
    const mic = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
    streams = { call, mic };
  }

  const sources = {};
  for (const [name, stream] of Object.entries(streams)) {
    const track = stream.getAudioTracks()[0];
    const source = { track, frames: [], channels: 0, levels: [] };
    sources[name] = source;
    if (!track) {
      events.push({ source: name, event: 'no-audio-track' });
      continue;
    }
    for (const type of ['ended', 'mute', 'unmute']) {
      track.addEventListener(type, () =>
        events.push({ source: name, event: type, at: context.currentTime }),
      );
    }
    const node = new AudioWorkletNode(context, 'frame-tap', { numberOfOutputs: 0 });
    node.port.onmessage = ({ data }) => {
      source.channels = Math.max(source.channels, data.channels);
      const level = rmsDb(data.samples);
      $(name).value = level;
      if (source.keepLevels) source.levels.push(level);
      if (source.keepFrames) source.frames.push(data);
    };
    context.createMediaStreamSource(new MediaStream([track])).connect(node);
  }

  return {
    context,
    sources,
    events,
    fake,
    micPermission,
    describe: () =>
      Object.fromEntries(
        Object.entries(sources).map(([name, s]) => [
          name,
          {
            device: s.track?.label,
            state: s.track?.readyState ?? 'missing',
            channels: s.channels,
            settings: s.track?.getSettings(),
          },
        ]),
      ),
    async close() {
      const started = performance.now();
      for (const stream of Object.values(streams)) stream.getTracks().forEach((t) => t.stop());
      await context.close();
      $('call').value = $('mic').value = -90;
      return performance.now() - started;
    },
  };
}

/** Generated stand-ins with the separation we hope to see, to check the measurements themselves. */
function fakeSources(context) {
  const make = (hz) => {
    const osc = new OscillatorNode(context, { frequency: hz });
    const gain = new GainNode(context, { gain: 0 });
    const out = new MediaStreamAudioDestinationNode(context);
    osc.connect(gain).connect(out);
    osc.start();
    return { gain: gain.gain, stream: out.stream };
  };
  const mix = (...parts) => {
    const out = new MediaStreamAudioDestinationNode(context);
    for (const p of parts) context.createMediaStreamSource(p.stream).connect(out);
    return out.stream;
  };
  const loud = make(HZ.loud);
  const quiet = make(HZ.quiet);
  const voice = make(220);
  const hum = make(90);
  hum.gain.value = 0.0005;
  return { loud, quiet, voice, streams: { call: mix(loud, quiet), mic: mix(voice, hum) } };
}

/** Keeps frames in memory for one phase, measures them, and drops them. */
async function capture(session, ms, during) {
  const from = session.context.currentTime;
  for (const s of Object.values(session.sources)) {
    s.frames = [];
    s.keepFrames = true;
  }
  await Promise.all([sleep(ms), during?.()]);
  const result = {};
  for (const [name, s] of Object.entries(session.sources)) {
    s.keepFrames = false;
    // Skip the first second (player start-up) and the last half second.
    const last = s.frames.at(-1)?.at ?? from;
    const kept = s.frames.filter((f) => f.at >= from + 1 && f.at <= last - 0.5);
    const samples = new Float32Array(kept.reduce((n, f) => n + f.samples.length, 0));
    let offset = 0;
    let gaps = 0;
    kept.forEach((f, i) => {
      samples.set(f.samples, offset);
      offset += f.samples.length;
      if (i && Math.abs(f.at - kept[i - 1].at - 0.02) > 0.001) gaps++;
    });
    result[name] = {
      ...measure(samples, session.context.sampleRate, HZ),
      frames: kept.length,
      gaps,
    };
    s.frames = [];
  }
  return result;
}

const tone = (session, kind) => async () => {
  if (!session.fake) return window.spike.playTone(kind);
  session.fake[kind].gain.value = kind === 'loud' ? 0.2 : 0.002;
  await sleep(4000);
  session.fake[kind].gain.value = 0;
};

function show(lines) {
  $('checks').replaceChildren(
    ...lines.map((text) => Object.assign(document.createElement('li'), { textContent: text })),
  );
}

async function run(task) {
  $('start').disabled = $('live').disabled = true;
  $('settings').hidden = true;
  show([]);
  let session;
  try {
    say('Opening both sources. Click Allow if macOS asks.');
    session = await waitUntilReady(await openSources());
    await task(session);
  } catch (error) {
    say('The test could not finish. You can click the button to try again.');
    show([`${error.name}: ${error.message}`]);
    $('settings').hidden = false;
    await window.spike.saveReport(
      JSON.stringify({
        mode: 'error',
        error: `${error.name}: ${error.message}`,
        events: session?.events,
      }),
    );
  } finally {
    if (session && session.context.state !== 'closed') await session.close();
    $('start').disabled = $('live').disabled = false;
    $('stop').hidden = $('continue').hidden = true;
  }
}

/** macOS may still be showing its permission dialogs, so nothing is measured until the user is ready. */
async function waitUntilReady(session) {
  if (session.fake) return session;
  say('Click Allow on any macOS message, then click Continue.');
  $('continue').hidden = false;
  await new Promise((resolve) => ($('continue').onclick = resolve));
  $('continue').hidden = true;
  if (Object.values(session.sources).every((s) => s.track?.readyState === 'live')) return session;
  // A track that ended while permission was pending never recovers; open fresh ones.
  const before = { sources: session.describe(), events: session.events };
  await session.close();
  const reopened = await openSources();
  reopened.beforeReopen = before;
  return reopened;
}

async function guided(session) {
  const phases = {};
  say('Stay quiet for a moment.');
  await sleep(500);
  phases.quiet = await capture(session, 4000);
  say('Playing a beep. Stay quiet.');
  phases.loudTone = await capture(session, 4500, tone(session, 'loud'));
  say('Playing a beep too soft to hear. Stay quiet.');
  phases.quietTone = await capture(session, 4500, tone(session, 'quiet'));
  say('Now talk normally: say what you had for breakfast.');
  await sleep(1000);
  if (session.fake) session.fake.voice.gain.value = 0.1;
  phases.speaking = await capture(session, 7000);

  const checks = judge(phases);
  const sources = session.describe();
  const releaseMs = await session.close();
  const passed =
    checks.callAudioCaptured &&
    checks.micCaptured &&
    checks.voiceStaysOutOfCall &&
    checks.callStaysOutOfMic;
  const file = await window.spike.saveReport(
    JSON.stringify({
      mode: 'guided',
      passed,
      checks,
      phases,
      sources,
      releaseMs,
      micPermission: session.micPermission,
      events: session.events,
      beforeReopen: session.beforeReopen,
    }),
  );
  say(
    passed
      ? 'Passed. Both sources work and stay separate.'
      : 'Finished, but not every check passed.',
  );
  const mark = (ok) => (ok ? '✓' : '✗');
  show([
    `${mark(checks.callAudioCaptured)} Heard what this Mac plays`,
    `${mark(checks.micCaptured)} Heard your voice on the microphone`,
    `${mark(checks.voiceStaysOutOfCall)} Your voice stayed out of the call source`,
    `${mark(checks.callStaysOutOfMic)} Call sound stayed out of the microphone source`,
    ...(checks.otherSoundWasPlaying
      ? ['Something else was playing, which can spoil the result.']
      : []),
    ...(checks.micDead
      ? [
          'The microphone sent pure silence. Open the laptop lid or pick another input in Sound settings.',
        ]
      : []),
    `Levels saved to ${file}`,
  ]);
  $('settings').hidden = checks.callAudioCaptured && checks.micCaptured;
}

async function live(session) {
  for (const s of Object.values(session.sources)) s.keepLevels = true;
  say('Watching. The top bar should move when they talk, the bottom one when you do.');
  $('stop').hidden = false;
  await new Promise((resolve) => ($('stop').onclick = resolve));
  const levels = { call: session.sources.call.levels, mic: session.sources.mic.levels };
  const n = Math.min(levels.call.length, levels.mic.length);
  const seconds = (test) => {
    let count = 0;
    for (let i = 0; i < n; i++)
      if (test(levels.call[i] > ACTIVE_DB, levels.mic[i] > ACTIVE_DB)) count++;
    return count * 0.02;
  };
  const summary = {
    seconds: n * 0.02,
    onlyCallActive: seconds((c, m) => c && !m),
    onlyMicActive: seconds((c, m) => !c && m),
    bothActive: seconds((c, m) => c && m),
    levelCorrelation: correlation(levels.call, levels.mic),
  };
  const sources = session.describe();
  const releaseMs = await session.close();
  const file = await window.spike.saveReport(
    JSON.stringify({ mode: 'live', summary, sources, releaseMs, events: session.events }),
  );
  say('Stopped.');
  show([
    `Only the call was active for ${summary.onlyCallActive.toFixed(0)} s`,
    `Only you were active for ${summary.onlyMicActive.toFixed(0)} s`,
    `Both at once for ${summary.bothActive.toFixed(0)} s`,
    `Levels saved to ${file}`,
  ]);
}

$('start').onclick = () => run(guided);
$('live').onclick = () => run(live);
$('settings').onclick = () => window.spike.openPrivacySettings();
