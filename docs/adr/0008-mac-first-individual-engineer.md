# 0008 — Mac first, for an individual engineer; recommendations as well as answers

Status: Accepted · 2026-12-30 · Supersedes [0003](0003-platform-baseline-windows-first.md) on platform order

## Context

The user changed three things on 2026-12-30:

1. The app ships on **Mac first**.
2. During calls with business and technical people it must **recommend solutions** in real time from
   the project's tech stack and/or repository, as well as answer questions about the code.
3. It is designed for **individual engineer use**.

Electron 39 and later capture system audio through Core Audio taps on macOS 14.2+
([docs](https://www.electronjs.org/docs/latest/api/desktop-capturer)), so the custom Mac audio helper
that motivated Windows first is no longer required for whole-system capture.

## Decision

- **macOS is the first platform**, on Intel and Apple silicon. Every gate is measured there first.
- **Windows is second.** CI keeps running on Windows, and the clone-and-run rules of ADR 0003 stay.
- One engineer runs the app and sees the cards. No server, accounts or live sharing.
- A session is bound to a **project**: a repository, a stack profile, or both.
- Recommendations may use general engineering knowledge, and every claim is labelled as coming from
  the code, the stack profile, or general advice. Code questions keep the strict AC-07 rule.

## Consequences

- Spike 01 runs on macOS first, in a packaged app: a missing audio permission yields a track that has
  already ended, with no error, and an unpackaged run borrows the terminal's permission.
- `onnxruntime-node` has macOS x64 binaries in 1.23.2 but not in 1.24.3 or 1.31.1 (npm packages
  inspected 2026-12-30). Spike 02 must pin a version that covers Intel or choose another runtime.
  Keyword search must be useful without embeddings.
- The window cannot be promised to be hidden from screen sharing on macOS.
