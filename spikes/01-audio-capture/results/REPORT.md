# Report

## macOS (Intel): both sources captured, headphone run pending

`pnpm --filter @call-copilot/spike-audio-capture capture:mac` packages a real `.app` from
[`mac/`](../mac). It opens system output (Electron `loopback`, a Core Audio tap) and the microphone
as two sources on one audio clock, in 20 ms frames. The guided test plays known tones from a
separate process, asks the user to talk, and checks that each sound lands on the right source only.
It keeps sound levels, never audio.

| Check                                                | Outcome                                                                    |
| ---------------------------------------------------- | -------------------------------------------------------------------------- |
| Packages on macOS 26.7.4, Intel, Electron 45.8.3     | Pass                                                                       |
| Measurements, using generated stand-ins for sound    | Pass                                                                       |
| Real system audio, played by another process         | Pass                                                                       |
| Real microphone                                      | Pass with a USB microphone; the built-in one is silent with the lid closed |
| Voice stays out of the call source                   | Pass: call source was exact zeros during speech                            |
| Call sound stays out of the microphone               | Fail on speakers; headphone run pending                                    |
| A real call in Zoom, Teams, or Meet, with headphones | Not run yet                                                                |
| Device change, sleep/wake, 60-minute run             | Not covered yet                                                            |

### Findings from the first real run

- System audio arrived as 48 kHz stereo with no gaps in the 20 ms frames, including a tone 40 dB softer than the first (-56 dBFS). It was exact zeros when nothing played.
- The microphone track was `live`, permission was `granted`, and no event fired, yet every sample was exactly zero. The laptop lid was closed with an external display attached, and the built-in microphone was the default input. A rerun with a USB microphone worked, which points to the closed lid as the cause.
- For the app: treat a run of exact zeros on the microphone as a dead device and say so. Track state and permission do not reveal it.
- Stopping both sources took 4 ms (target: 1 s).

### Second real run: USB microphone, laptop speakers

- The microphone rose from -42 dBFS in the quiet room to -24 dBFS during speech, while the call source stayed at exact zeros.
- Both test tones reached the microphone 13.3 dB below their level on the call source (-14.0 to -27.3 dBFS, and -54.0 to -67.3 dBFS). That fits speaker sound picked up through the air, but only a run with headphones can rule out another path.
- The softer tone was meant to be too soft for a microphone. That assumption was wrong for a sensitive microphone near speakers, so the guided test has to be run with headphones.
- For the app: expect the remote voice on both sources when the user is on speakers.

Known limit: `loopback` is everything the Mac plays, not only the meeting app.

## Windows

Not run yet. See ../README.md for the checklist.
