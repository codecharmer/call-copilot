// Packages a test app as a real .app, because macOS grants audio permissions per app bundle.
// Usage (Node 22, macOS): pnpm capture:mac or pnpm transcript:mac, with [--results <dir>]
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ELECTRON = '45.8.3';
const PACKAGER = '20.3.1';

if (process.platform !== 'darwin') {
  console.error('This half of spike 01 only runs on macOS.');
  process.exit(1);
}

const here = import.meta.dirname;
const APPS = {
  capture: {
    folder: 'app',
    name: 'Call Audio Test',
    id: 'io.github.call-copilot.spike-audio',
    systemAudio:
      'Measures the sound this Mac plays, standing in for the other side of a call. Nothing is recorded.',
    microphone: 'Measures your microphone as a separate source. Nothing is recorded.',
  },
  transcript: {
    folder: 'transcript-app',
    name: 'Call Transcript Test',
    id: 'io.github.call-copilot.spike-transcript',
    systemAudio:
      'While you transcribe, sends the sound this Mac plays to Deepgram to turn it into text.',
    microphone: 'While you transcribe, sends your microphone to Deepgram to turn it into text.',
  },
};
const which = process.argv.includes('--transcript') ? APPS.transcript : APPS.capture;
const flag = process.argv.indexOf('--results');
const resultsDir = resolve(flag > 0 ? process.argv[flag + 1] : join(here, '..', 'results'));
const out = join(here, '..', 'release');
const stage = join(tmpdir(), `${which.folder}-stage`);

rmSync(stage, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
cpSync(join(here, which.folder), join(stage, 'app'), { recursive: true });
if (which === APPS.transcript) {
  // The real adapter, loaded file by file: it has no runtime dependencies.
  const vendor = join(stage, 'app', 'vendor');
  const providers = join(here, '..', '..', '..', 'packages', 'providers', 'dist');
  mkdirSync(vendor);
  for (const file of ['deepgram.js', 'deepgram-config.js', 'deepgram-key.js']) {
    cpSync(join(providers, file), join(vendor, file));
  }
  writeFileSync(join(vendor, 'package.json'), JSON.stringify({ type: 'module' }));
  cpSync(join(here, 'app', 'worklet.js'), join(stage, 'app', 'worklet.js'));
}
writeFileSync(join(stage, 'app', 'build-config.json'), JSON.stringify({ resultsDir }));
writeFileSync(
  join(stage, 'usage.plist'),
  `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>NSAudioCaptureUsageDescription</key><string>${which.systemAudio}</string>
<key>NSMicrophoneUsageDescription</key><string>${which.microphone}</string>
</dict></plist>
`,
);

execFileSync(
  'npx',
  [
    '--yes',
    `@electron/packager@${PACKAGER}`,
    join(stage, 'app'),
    which.name,
    '--platform=darwin',
    `--arch=${process.arch}`,
    `--electron-version=${ELECTRON}`,
    `--app-bundle-id=${which.id}`,
    `--extend-info=${join(stage, 'usage.plist')}`,
    '--no-asar',
    '--no-prune',
    '--overwrite',
    `--out=${out}`,
  ],
  { stdio: 'inherit' },
);

const bundle = join(out, `${which.name}-darwin-${process.arch}`, `${which.name}.app`);
// Ad-hoc signature over the final Info.plist. A rebuild can make macOS ask for permission again.
execFileSync('codesign', ['--force', '--deep', '--sign', '-', bundle], { stdio: 'inherit' });
execFileSync('codesign', ['--verify', '--deep', '--strict', bundle], { stdio: 'inherit' });
rmSync(stage, { recursive: true, force: true });
console.log(`\nOpen it with:\n  open "${bundle}"`);
