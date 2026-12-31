// Test bench for live transcription on macOS: feeds call audio and the microphone to the real
// Deepgram adapter in packages/providers. The key stays in this process, and neither audio nor
// transcript text is written to disk or logged.
const { app, BrowserWindow, ipcMain, session, systemPreferences, shell } = require('electron');
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const selfTest = process.argv.includes('--selftest');
const SOURCES = ['call', 'me'];
const SAMPLE_RATE = 16000;
const MAX_FRAME_BYTES = SAMPLE_RATE; // half a second
const MAX_REPORT_BYTES = 200_000;

let streams;

function resultsDir() {
  try {
    const file = path.join(__dirname, 'build-config.json');
    return JSON.parse(fs.readFileSync(file, 'utf8')).resultsDir;
  } catch {
    return path.join(app.getPath('userData'), 'results');
  }
}

async function stopStreams() {
  const running = streams;
  streams = undefined;
  if (running) await Promise.all(Object.values(running).map((s) => s.close()));
}

async function startStreams(send) {
  await stopStreams();
  const deepgram = await import('./vendor/deepgram.js');
  const keys = await import('./vendor/deepgram-key.js');
  const { SENTENCES } = await import('./score.mjs');
  const key = selfTest ? 'selftest' : await keys.readDeepgramKey();
  if (!key) return { error: 'no-key', command: keys.SAVE_DEEPGRAM_KEY_COMMAND };
  if (!selfTest) {
    const check = await keys.checkDeepgramKey(key);
    if (check !== 'ok') return { error: check };
  }

  const created = {};
  for (const source of SOURCES) {
    const stream = new deepgram.DeepgramTranscription({
      key,
      source,
      sessionId: 'spike',
      checkKey: async () => 'ok',
      ...(selfTest
        ? { openSocket: () => require('./fake-deepgram.cjs').fakeSocket(SENTENCES[source]) }
        : {}),
    });
    stream.onSegment((segment) => send('segment', segment));
    stream.onConnectionState(({ payload }) => send('state', { source, ...payload }));
    stream.onError(({ payload }) => send('failure', { source, ...payload }));
    created[source] = stream;
  }
  try {
    await Promise.all(Object.values(created).map((s) => s.connect()));
  } catch {
    await Promise.all(Object.values(created).map((s) => s.close()));
    return { error: 'stream-refused' };
  }
  streams = created;
  return { ok: true };
}

app.whenReady().then(() => {
  const window = new BrowserWindow({
    width: 680,
    height: 860,
    title: 'Call Transcript Test',
    show: !selfTest,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  const contents = window.webContents;
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (event) => event.preventDefault());
  const send = (channel, payload) => {
    if (!contents.isDestroyed()) contents.send(channel, payload);
  };
  const trusted = (event) => event.senderFrame === contents.mainFrame;
  const handle = (channel, fn) =>
    ipcMain.handle(channel, (event, payload) => {
      if (!trusted(event)) throw new Error('Unexpected sender');
      return fn(payload);
    });

  // Our own frame is the (unused) video, so no Screen Recording permission is needed.
  // 'loopback' is everything the Mac plays, not one chosen app.
  session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
    callback({ video: request.frame, audio: 'loopback' });
  });

  handle('mic-permission', async () => {
    if (selfTest) return 'selftest';
    await systemPreferences.askForMediaAccess('microphone');
    return systemPreferences.getMediaAccessStatus('microphone');
  });
  handle('open-privacy-settings', () =>
    shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy'),
  );
  handle('start', () => startStreams(send));
  handle('stop', () => stopStreams());

  // Another process says the known sentence, standing in for the other side of a call.
  handle('speak', async () => {
    if (selfTest) return;
    const { SENTENCES } = await import('./score.mjs');
    await new Promise((resolve, reject) => {
      execFile('/usr/bin/say', [SENTENCES.call], (error) =>
        error ? reject(new Error('Could not play the test sentence')) : resolve(),
      );
    });
  });

  ipcMain.on('audio', (event, frame) => {
    if (!trusted(event) || !streams || typeof frame !== 'object' || frame === null) return;
    const { source, timestampMs, pcm } = frame;
    if (!SOURCES.includes(source) || !Number.isFinite(timestampMs)) return;
    if (!(pcm instanceof ArrayBuffer) || pcm.byteLength > MAX_FRAME_BYTES) return;
    if (pcm.byteLength === 0 || pcm.byteLength % 2) return;
    streams[source].sendAudio({ source, timestampMs, sampleRateHz: SAMPLE_RATE, channels: 1, pcm });
  });

  handle('save-report', (json) => {
    if (typeof json !== 'string' || json.length > MAX_REPORT_BYTES) throw new Error('Bad report');
    const report = {
      machine: {
        macos: process.getSystemVersion(),
        arch: process.arch,
        electron: process.versions.electron,
        packaged: app.isPackaged,
      },
      ...JSON.parse(json),
    };
    const dir = resultsDir();
    fs.mkdirSync(dir, { recursive: true });
    const name = `transcript-${selfTest ? 'selftest-' : ''}${Date.now()}.json`;
    fs.writeFileSync(path.join(dir, name), JSON.stringify(report, null, 2));
    if (selfTest) setTimeout(() => app.quit(), 100);
    return name;
  });

  window.on('closed', () => void stopStreams());
  window.loadFile(path.join(__dirname, 'index.html'), { query: selfTest ? { selftest: '1' } : {} });
  if (selfTest) {
    contents.on('console-message', (event) => console.log(event.message));
    setTimeout(() => app.exit(2), 45_000);
  }
});

app.on('window-all-closed', () => app.quit());
