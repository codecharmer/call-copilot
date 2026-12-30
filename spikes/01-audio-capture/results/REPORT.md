# Report

## macOS (Intel): test app built, real run pending

`pnpm --filter @call-copilot/spike-audio-capture capture:mac` packages a real `.app` from
[`mac/`](../mac). It opens system output (Electron `loopback`, a Core Audio tap) and the microphone
as two sources on one audio clock, in 20 ms frames. The guided test plays known tones from a
separate process, asks the user to talk, and checks that each sound lands on the right source only.
It keeps sound levels, never audio.

| Check                                                | Outcome         |
| ---------------------------------------------------- | --------------- |
| Packages on macOS 26.7.4, Intel, Electron 45.8.3     | Pass            |
| Measurements, using generated stand-ins for sound    | Pass            |
| Real system audio and microphone, separate           | Not run yet     |
| A real call in Zoom, Teams, or Meet, with headphones | Not run yet     |
| Device change, sleep/wake, 60-minute run             | Not covered yet |

Known limit: `loopback` is everything the Mac plays, not only the meeting app.

## Windows

Not run yet. See ../README.md for the checklist.
