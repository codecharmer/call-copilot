# Report

## macOS (Intel): call audio works, microphone still to prove

`pnpm --filter @call-copilot/spike-audio-capture capture:mac` packages a real `.app` from
[`mac/`](../mac). It opens system output (Electron `loopback`, a Core Audio tap) and the microphone
as two sources on one audio clock, in 20 ms frames. The guided test plays known tones from a
separate process, asks the user to talk, and checks that each sound lands on the right source only.
It keeps sound levels, never audio.

| Check                                                | Outcome                                |
| ---------------------------------------------------- | -------------------------------------- |
| Packages on macOS 26.7.4, Intel, Electron 45.8.3     | Pass                                   |
| Measurements, using generated stand-ins for sound    | Pass                                   |
| Real system audio, played by another process         | Pass                                   |
| Real microphone                                      | Fail: pure digital silence             |
| The two sources stay separate                        | Not proven: needs a working microphone |
| A real call in Zoom, Teams, or Meet, with headphones | Not run yet                            |
| Device change, sleep/wake, 60-minute run             | Not covered yet                        |

### Findings from the first real run

- System audio arrived as 48 kHz stereo with no gaps in the 20 ms frames, including a tone 40 dB softer than the first (-56 dBFS). It was exact zeros when nothing played.
- The microphone track was `live`, permission was `granted`, and no event fired, yet every sample was exactly zero. The laptop lid was closed with an external display attached, and the built-in microphone was the default input. A closed lid is the likely cause; a rerun with another input will confirm it.
- For the app: treat a run of exact zeros on the microphone as a dead device and say so. Track state and permission do not reveal it.
- Stopping both sources took 4 ms (target: 1 s).

Known limit: `loopback` is everything the Mac plays, not only the meeting app.

## Windows

Not run yet. See ../README.md for the checklist.
