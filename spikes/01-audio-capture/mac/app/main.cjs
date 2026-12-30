// Spike 01, macOS half. Throwaway: answers "does Electron give us call audio and the mic as two
// separate live sources on this Mac?" and nothing else. No audio is ever written to disk.
const { app, BrowserWindow, ipcMain, session, systemPreferences, shell } = require('electron');
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const selfTest = process.argv.includes('--selftest');
const MAX_REPORT_BYTES = 200_000;

// Two known tones, played by a separate process so they stand in for a meeting app.
// `quiet` is about 40 dB below `loud`: digitally present, too soft for the mic to pick up.
const TONES = {
  loud: { hz: 1000, amplitude: 0.2 },
  quiet: { hz: 1700, amplitude: 0.002 },
};
const TONE_SECONDS = 4;

function resultsDir() {
  try {
    const file = path.join(__dirname, 'build-config.json');
    return JSON.parse(fs.readFileSync(file, 'utf8')).resultsDir;
  } catch {
    return path.join(app.getPath('userData'), 'results');
  }
}

function toneWav({ hz, amplitude }) {
  const rate = 48000;
  const samples = rate * TONE_SECONDS;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + samples * 2, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) {
    const fade = Math.min(1, i / 960, (samples - 1 - i) / 960);
    const value = Math.sin((2 * Math.PI * hz * i) / rate) * amplitude * fade;
    wav.writeInt16LE(Math.round(value * 32767), 44 + i * 2);
  }
  return wav;
}

function handle(window, channel, fn) {
  ipcMain.handle(channel, (event, payload) => {
    if (event.senderFrame !== window.webContents.mainFrame) throw new Error('Unexpected sender');
    return fn(payload);
  });
}

app.whenReady().then(() => {
  const window = new BrowserWindow({
    width: 620,
    height: 760,
    title: 'Call Audio Test',
    show: !selfTest,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());

  // Our own frame is offered as the (unused) video, so no Screen Recording permission is needed.
  // 'loopback' is all system output, not one chosen app.
  session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
    callback({ video: request.frame, audio: 'loopback' });
  });

  handle(window, 'mic-permission', async () => {
    if (selfTest) return 'selftest';
    await systemPreferences.askForMediaAccess('microphone');
    return systemPreferences.getMediaAccessStatus('microphone');
  });

  handle(window, 'play-tone', (kind) => {
    if (kind !== 'loud' && kind !== 'quiet') throw new Error('Unknown tone');
    if (selfTest) return { hz: TONES[kind].hz };
    const file = path.join(app.getPath('temp'), `call-audio-test-${kind}.wav`);
    fs.writeFileSync(file, toneWav(TONES[kind]));
    return new Promise((resolve, reject) => {
      execFile('/usr/bin/afplay', [file], (error) => {
        fs.rmSync(file, { force: true });
        if (error) reject(new Error('Could not play the test tone'));
        else resolve({ hz: TONES[kind].hz });
      });
    });
  });

  handle(window, 'open-privacy-settings', () =>
    shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy'),
  );

  handle(window, 'save-report', (json) => {
    if (typeof json !== 'string' || json.length > MAX_REPORT_BYTES) throw new Error('Bad report');
    const report = {
      machine: {
        macos: process.getSystemVersion(),
        arch: process.arch,
        cpu: os.cpus()[0]?.model,
        electron: process.versions.electron,
        chromium: process.versions.chrome,
        packaged: app.isPackaged,
      },
      ...JSON.parse(json),
    };
    const dir = resultsDir();
    fs.mkdirSync(dir, { recursive: true });
    const name = `mac-${
      selfTest
        ? 'selftest'
        : String(report.mode)
            .replace(/[^a-z]/g, '')
            .slice(0, 20)
    }-${Date.now()}.json`;
    fs.writeFileSync(path.join(dir, name), JSON.stringify(report, null, 2));
    if (selfTest) setTimeout(() => app.quit(), 100);
    return name;
  });

  window.loadFile(path.join(__dirname, 'index.html'), { query: selfTest ? { selftest: '1' } : {} });
  if (selfTest) {
    window.webContents.on('console-message', (event) => console.log(event.message));
    window.webContents.once('did-finish-load', () => {
      window.webContents.executeJavaScript('document.getElementById("start").click()', true);
    });
    setTimeout(() => app.exit(2), 60_000);
  }
});

app.on('window-all-closed', () => app.quit());
