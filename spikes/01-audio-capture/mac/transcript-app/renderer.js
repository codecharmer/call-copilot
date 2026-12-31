import { judge, SENTENCES, textOf, words } from './score.mjs';

const $ = (id) => document.getElementById(id);
const selfTest = new URLSearchParams(location.search).has('selftest');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const say = (text) => ($('now').textContent = text);
const RAW = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
const FRAME_SECONDS = 0.06;
const SILENT_MIC_SECONDS = 2;

// At 16 kHz the browser does the resampling, whatever rate each device runs at.
const context = new AudioContext({ sampleRate: 16000 });
const fake = selfTest ? fakeSources() : undefined;
const inputs = {};
let run;

const nowMs = () => context.currentTime * 1000;

function fakeSources() {
  const make = () => {
    const gain = new GainNode(context, { gain: 0 });
    const out = new MediaStreamAudioDestinationNode(context);
    const osc = new OscillatorNode(context, { frequency: 440 });
    osc.connect(gain).connect(out);
    osc.start();
    return { stream: out.stream, gain: gain.gain };
  };
  return { call: make(), me: make() };
}

function levelDb(samples) {
  let sum = 0;
  for (const s of samples) sum += s * s;
  return sum ? Math.max(-120, 10 * Math.log10(sum / samples.length)) : -120;
}

function toPcm16(samples) {
  const pcm = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    pcm[i] = Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767);
  }
  return pcm.buffer;
}

/** Connects one source, replacing whatever it had. */
function attach(source, stream) {
  inputs[source]?.release();
  const track = stream.getAudioTracks()[0];
  if (!track) throw new Error(`No audio arrived for "${source}"`);
  const node = new AudioWorkletNode(context, 'frame-tap', {
    numberOfOutputs: 0,
    processorOptions: { seconds: FRAME_SECONDS },
  });
  const from = context.createMediaStreamSource(new MediaStream([track]));
  const input = { track, levels: [], lastSoundMs: 0, zeroSeconds: 0 };
  input.release = () => {
    node.port.onmessage = null;
    from.disconnect();
    stream.getTracks().forEach((t) => t.stop());
  };
  node.port.onmessage = ({ data }) => {
    const level = levelDb(data.samples);
    $(source).value = level;
    // Speech is what stands out from the quietest tenth of the last 10 seconds. The cap keeps a
    // long unbroken sound from counting as background.
    input.levels.push(level);
    if (input.levels.length > 10 / FRAME_SECONDS) input.levels.shift();
    const floor = input.levels.toSorted((a, b) => a - b)[Math.floor(input.levels.length / 10)];
    if (level > Math.max(-50, Math.min(-30, floor + 12)))
      input.lastSoundMs = (data.at + FRAME_SECONDS) * 1000;
    input.zeroSeconds = level === -120 ? input.zeroSeconds + FRAME_SECONDS : 0;
    if (source === 'me') warnAboutMic(input);
    if (run) window.spike.sendAudio(source, data.at * 1000, toPcm16(data.samples));
  };
  from.connect(node);
  inputs[source] = input;
}

function warnAboutMic(input) {
  // Exact zeros mean the device is off, even though macOS reports it as live and allowed.
  $('warn').textContent =
    input.zeroSeconds >= SILENT_MIC_SECONDS && !selfTest
      ? 'This microphone is sending pure silence. Choose another one below, or open the laptop lid.'
      : '';
}

async function openMic(deviceId) {
  const audio = deviceId ? { ...RAW, deviceId: { exact: deviceId } } : RAW;
  attach('me', await navigator.mediaDevices.getUserMedia({ audio }));
}

async function listMics() {
  const devices = await navigator.mediaDevices.enumerateDevices();
  const current = inputs.me.track.getSettings().deviceId;
  $('mic').replaceChildren(
    ...devices
      .filter((d) => d.kind === 'audioinput')
      .map((d) => new Option(d.label || 'Microphone', d.deviceId, false, d.deviceId === current)),
  );
  $('mic').disabled = false;
}

async function openSources() {
  await context.audioWorklet.addModule('worklet.js');
  await context.resume();
  if (fake) {
    attach('call', fake.call.stream);
    attach('me', fake.me.stream);
  } else {
    say('Click Allow on each macOS message.');
    // System audio first: it needs the click that started this to still be fresh.
    const call = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: RAW });
    attach('call', call);
    await window.spike.micPermission();
    await openMic();
    await listMics();
    await sleep(500);
    if (inputs.call.track.readyState !== 'live') {
      throw new Error('macOS has not allowed system audio yet. Allow it, then try again.');
    }
  }
  $('open').hidden = true;
  $('check').hidden = $('free').hidden = false;
  say('Sources are on. Nothing is being sent yet.');
}

const START_ERRORS = {
  'no-key': 'No Deepgram key is saved in Keychain yet. Run this in Terminal, then try again:',
  rejected: 'Deepgram rejected the saved key. Save a working one, then try again.',
  unreachable: 'Could not reach Deepgram. Check your internet connection.',
  'stream-refused':
    'The key works, but Deepgram refused the live stream. Check the account has credit.',
};

window.spike.onSegment((segment) => {
  if (!run) return;
  const at = nowMs();
  run.segments.push(segment);
  if (segment.isTurnEnd) {
    run.turnDelaysMs[segment.source].push(Math.round(at - inputs[segment.source].lastSoundMs));
  }
  const id = `${segment.source}-${segment.streamEpoch}-${segment.sequence}`;
  let line = document.getElementById(id);
  if (!line) {
    line = Object.assign(document.createElement('p'), { id });
    $('transcript').append(line);
  }
  line.className = segment.isFinal ? '' : 'interim';
  line.textContent = `${segment.source === 'call' ? 'Call' : 'Me'}: ${segment.text}`;
  line.scrollIntoView({ block: 'nearest' });
});
window.spike.onState((state) => {
  if (!run) return;
  run.states.push(state);
  if (state.state === 'reconnecting') say('Lost the connection. Reconnecting.');
  if (state.state === 'connected' && state.epoch > 1) say('Connected again.');
});
window.spike.onFailure((failure) =>
  run?.failures.push({ source: failure.source, code: failure.code }),
);

function show(lines) {
  $('checks').replaceChildren(
    ...lines.map((text) => Object.assign(document.createElement('li'), { textContent: text })),
  );
}

function setBusy(busy) {
  $('check').hidden = $('free').hidden = busy;
  $('sending').hidden = !busy;
}

async function transcribe(mode, task) {
  setBusy(true);
  show([]);
  $('transcript').replaceChildren();
  say('Connecting to Deepgram.');
  const current = { segments: [], states: [], failures: [], turnDelaysMs: { call: [], me: [] } };
  let result;
  try {
    const started = await window.spike.start();
    if (!started.ok) {
      result = { error: started.error };
      say(START_ERRORS[started.error] ?? 'Could not start.');
      if (started.command) show([started.command]);
      return;
    }
    run = current;
    result = await task(current);
  } catch (error) {
    result = { error: error.name };
    say(`The test could not finish: ${error.message}`);
  } finally {
    await window.spike.stop();
    run = undefined;
    setBusy(false);
    // No transcript text here, only what can be measured from it.
    const count = (source) => ({
      segments: current.segments.filter((s) => s.source === source && s.isFinal).length,
      words: words(textOf(current.segments.filter((s) => s.source === source))).length,
      turnDelaysMs: current.turnDelaysMs[source],
    });
    const file = await window.spike.saveReport(
      JSON.stringify({
        mode,
        ...result,
        sources: { call: count('call'), me: count('me') },
        states: current.states,
        failures: current.failures,
        mic: inputs.me?.track.label,
      }),
    );
    $('checks').append(
      Object.assign(document.createElement('li'), { textContent: `Scores saved to ${file}` }),
    );
  }
}

const textSince = (current, from, source) =>
  textOf(current.segments.slice(from).filter((s) => s.source === source));

/** Waits until a source has said about as much as expected and finished its turn, or gives up. */
async function waitForSpeech(current, from, source, timeoutMs) {
  const target = words(SENTENCES[source]).length * 0.8;
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    const mine = current.segments.slice(from).filter((s) => s.source === source);
    if (mine.at(-1)?.isTurnEnd && words(textOf(mine)).length >= target) break;
    await sleep(100);
  }
  // Late text on the other source would be a leak, so give it time to show up.
  await sleep(1500);
}

const beep = async (source) => {
  fake[source].gain.value = 0.3;
  await sleep(2000);
  fake[source].gain.value = 0;
};

async function check(current) {
  const heard = {};
  say('Listen to the sentence. Stay quiet.');
  let from = current.segments.length;
  if (fake) await beep('call');
  await window.spike.speak();
  await waitForSpeech(current, from, 'call', 8000);
  heard.call = { call: textSince(current, from, 'call'), me: textSince(current, from, 'me') };

  say(`Now read this aloud: “${SENTENCES.me}”`);
  from = current.segments.length;
  if (fake) await beep('me');
  await waitForSpeech(current, from, 'me', 25_000);
  heard.me = { call: textSince(current, from, 'call'), me: textSince(current, from, 'me') };

  const checks = judge(heard);
  const passed =
    checks.callTranscribed &&
    checks.meTranscribed &&
    checks.callStaysOutOfMe &&
    checks.meStaysOutOfCall;
  const mark = (ok) => (ok ? '✓' : '✗');
  const right = (rate) => `${Math.max(0, Math.round((1 - rate) * 100))}% of words right`;
  say(
    passed ? 'Passed. Both sides are transcribed live.' : 'Finished, but not every check passed.',
  );
  show([
    `${mark(checks.callTranscribed)} Transcribed the call side (${right(checks.callErrorRate)})`,
    `${mark(checks.meTranscribed)} Transcribed you (${right(checks.meErrorRate)})`,
    `${mark(checks.callStaysOutOfMe)} Call words stayed out of yours`,
    `${mark(checks.meStaysOutOfCall)} Your words stayed out of the call`,
    ...(checks.callStaysOutOfMe ? [] : ['Your microphone hears the call. Use headphones.']),
  ]);
  return { passed, checks };
}

async function free() {
  say('Transcribing. Click Stop when you are done.');
  $('stop').hidden = false;
  const from = performance.now();
  await new Promise((resolve) => ($('stop').onclick = resolve));
  $('stop').hidden = true;
  say('Stopped.');
  return { seconds: Math.round((performance.now() - from) / 1000) };
}

$('open').onclick = async () => {
  $('open').disabled = true;
  $('settings').hidden = true;
  try {
    await openSources();
  } catch (error) {
    say(error.message);
    $('settings').hidden = false;
  } finally {
    $('open').disabled = false;
  }
};
$('mic').onchange = () => openMic($('mic').value).catch((error) => say(error.message));
$('check').onclick = () => transcribe('check', check);
$('free').onclick = () => transcribe('free', free);
$('settings').onclick = () => window.spike.openPrivacySettings();

if (selfTest) {
  await openSources();
  await transcribe('check', check);
}
