# @call-copilot/providers

Adapters that implement the provider contracts. Provider and model choice is configuration
([ADR 0005](../../docs/adr/0005-provider-adapters-are-configuration.md)).

- `ClaudeAnswerProvider` streams an answer or recommendation. It has no tools, so it can only write
  text. Instructions and the stack profile are cached; excerpts and the question are not.
- `checkCitations` checks every source marker against what was supplied. A marker that resolves
  means the excerpt exists, not that it supports the claim.
- `readClaudeKey` reads the key from the macOS Keychain, and from nowhere else
  ([ADR 0006](../../docs/adr/0006-credentials-in-os-credential-store.md)).

Transcription (Deepgram candidate) is not built yet. Tests use a fake network and make no billed
calls.
