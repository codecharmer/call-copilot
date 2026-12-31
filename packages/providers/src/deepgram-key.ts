/**
 * The Deepgram key, read from the macOS Keychain (ADR 0006). There is deliberately no
 * environment-variable or file fallback, and errors never include the store's output.
 */

import { execFile } from 'node:child_process';

export const DEEPGRAM_KEY_SERVICE = 'call-copilot-deepgram';

/** The person runs this themselves; `-w` last makes macOS prompt for the key. */
export const SAVE_DEEPGRAM_KEY_COMMAND = `security add-generic-password -U -a "$USER" -s ${DEEPGRAM_KEY_SERVICE} -w`;

/** Returns undefined when no key is saved, or when this is not a Mac. */
export async function readDeepgramKey(): Promise<string | undefined> {
  if (process.platform !== 'darwin') return undefined;
  return new Promise((resolve) => {
    execFile(
      '/usr/bin/security',
      ['find-generic-password', '-s', DEEPGRAM_KEY_SERVICE, '-w'],
      (error, stdout) => resolve(error ? undefined : stdout.trim() || undefined),
    );
  });
}

export type KeyCheck = 'ok' | 'rejected' | 'unreachable';

/**
 * A failed WebSocket handshake hides its HTTP status, so a bad key has to be told apart from a
 * network problem with a plain request.
 */
export async function checkDeepgramKey(
  key: string,
  request: typeof fetch = fetch,
): Promise<KeyCheck> {
  try {
    const response = await request('https://api.deepgram.com/v1/auth/token', {
      headers: { Authorization: `Token ${key}` },
      signal: AbortSignal.timeout(8_000),
    });
    if (response.ok) return 'ok';
    // 400 is what a malformed key gets.
    return [400, 401, 403].includes(response.status) ? 'rejected' : 'unreachable';
  } catch {
    return 'unreachable';
  }
}
