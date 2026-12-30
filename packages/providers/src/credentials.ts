/**
 * Provider keys, read from the operating system's credential store (ADR 0006).
 *
 * macOS only for now. There is deliberately no environment-variable or file
 * fallback, and errors never include the store's output.
 */

import { execFile } from 'node:child_process';

export const CLAUDE_KEY_SERVICE = 'call-copilot-claude';

/** The person runs this themselves; `-w` last makes macOS prompt for the key. */
export const SAVE_CLAUDE_KEY_COMMAND = `security add-generic-password -U -a "$USER" -s ${CLAUDE_KEY_SERVICE} -w`;

export class MissingCredentialError extends Error {}

export async function readClaudeKey(): Promise<string> {
  if (process.platform !== 'darwin') {
    throw new MissingCredentialError('Reading the Claude API key is only supported on macOS yet.');
  }
  const key = await new Promise<string>((resolve) => {
    execFile(
      '/usr/bin/security',
      ['find-generic-password', '-s', CLAUDE_KEY_SERVICE, '-w'],
      (error, stdout) => resolve(error ? '' : stdout.trim()),
    );
  });
  if (!key) {
    throw new MissingCredentialError(
      `No Claude API key found in Keychain. Save one with:\n  ${SAVE_CLAUDE_KEY_COMMAND}`,
    );
  }
  return key;
}
