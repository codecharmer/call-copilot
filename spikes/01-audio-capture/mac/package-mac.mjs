// Packages the spike as a real .app, because macOS grants audio permissions per app bundle.
// Usage (Node 22, macOS): pnpm capture:mac [--results <dir>]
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
const flag = process.argv.indexOf('--results');
const resultsDir = resolve(flag > 0 ? process.argv[flag + 1] : join(here, '..', 'results'));
const out = join(here, '..', 'release');
const stage = join(tmpdir(), 'call-audio-test-stage');

rmSync(stage, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
cpSync(join(here, 'app'), join(stage, 'app'), { recursive: true });
writeFileSync(join(stage, 'app', 'build-config.json'), JSON.stringify({ resultsDir }));
writeFileSync(
  join(stage, 'usage.plist'),
  `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>NSAudioCaptureUsageDescription</key><string>Measures the sound this Mac plays, standing in for the other side of a call. Nothing is recorded.</string>
<key>NSMicrophoneUsageDescription</key><string>Measures your microphone as a separate source. Nothing is recorded.</string>
</dict></plist>
`,
);

execFileSync(
  'npx',
  [
    '--yes',
    `@electron/packager@${PACKAGER}`,
    join(stage, 'app'),
    'Call Audio Test',
    '--platform=darwin',
    `--arch=${process.arch}`,
    `--electron-version=${ELECTRON}`,
    '--app-bundle-id=io.github.call-copilot.spike-audio',
    `--extend-info=${join(stage, 'usage.plist')}`,
    '--no-asar',
    '--no-prune',
    '--overwrite',
    `--out=${out}`,
  ],
  { stdio: 'inherit' },
);

const bundle = join(out, `Call Audio Test-darwin-${process.arch}`, 'Call Audio Test.app');
// Ad-hoc signature over the final Info.plist. A rebuild can make macOS ask for permission again.
execFileSync('codesign', ['--force', '--deep', '--sign', '-', bundle], { stdio: 'inherit' });
execFileSync('codesign', ['--verify', '--deep', '--strict', bundle], { stdio: 'inherit' });
rmSync(stage, { recursive: true, force: true });
console.log(`\nOpen it with:\n  open "${bundle}"`);
