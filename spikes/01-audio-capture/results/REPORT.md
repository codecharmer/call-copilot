# Report

## macOS (Intel): both sources captured, separate with headphones, and working beside Zoom

`pnpm --filter @call-copilot/spike-audio-capture capture:mac` packages a real `.app` from
[`mac/`](../mac). It opens system output (Electron `loopback`, a Core Audio tap) and the microphone
as two sources on one audio clock, in 20 ms frames. The guided test plays known tones from a
separate process, asks the user to talk, and checks that each sound lands on the right source only.
It keeps sound levels, never audio.

| Check                                             | Outcome                                                                    |
| ------------------------------------------------- | -------------------------------------------------------------------------- |
| Packages on macOS 26.7.4, Intel, Electron 45.8.3  | Pass                                                                       |
| Measurements, using generated stand-ins for sound | Pass                                                                       |
| Real system audio, played by another process      | Pass                                                                       |
| Real microphone                                   | Pass with a USB microphone; the built-in one is silent with the lid closed |
| Voice stays out of the call source                | Pass: call source was exact zeros during speech                            |
| Call sound stays out of the microphone            | Pass with headphones, fail on laptop speakers                              |
| Zoom test meeting, Bluetooth headphones           | Pass, short run without a remote person                                    |
| Teams, Meet, and a real conversation              | Not run yet                                                                |
| Device change, sleep/wake, 60-minute run          | Not covered yet                                                            |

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

### Third real run: Bluetooth headphones, using their microphone

- The loud tone was -14.1 dBFS on the call source and -106.3 dBFS on the microphone, 92 dB lower and no higher than in the quiet phase. On speakers the drop was only 13 dB.
- Speech reached the microphone at -21 dBFS while the call source stayed at exact zeros.
- The app showed this run as failed. Its original check used the soft tone, and general noise on the microphone rose by about 13 dB in those seconds. A real leak would have been stronger with the loud tone, which is 40 dB louder, and there was none. The check now requires the loud tone to be at least 40 dB lower on the microphone. Re-scoring all three saved runs gives: closed lid fail, speakers fail, headphones pass.
- The headset microphone ran at 24 kHz, so the adapter has to resample.

### Zoom test meeting

- 105 seconds with both sources live and no interruptions. Only the call source was active for 2.8 s, only the microphone for 15.2 s, and both for 0.9 s.
- Level correlation between the sources was -0.04, so neither was leaking into the other.
- Limits: only levels were kept, so this shows system sound arrived during the meeting, not that Zoom made all of it. Speech clarity gets tested with transcription.

### Recommendation

Use Electron `loopback` plus `getUserMedia` for the macOS `AudioSourceAdapter`; no native helper is needed so far. It needs a microphone picker, a silent-microphone warning, a warning when the user is on speakers, and resampling.

Known limit: `loopback` is everything the Mac plays, not only the meeting app.

## macOS (Intel): live transcription, real run pending

`pnpm --filter @call-copilot/spike-audio-capture transcript:mac` packages a second app that streams
both sources to Deepgram through the adapter in `packages/providers`. Its check plays one known
sentence on the call side, has the user read another aloud, and scores words right, leaks between
sources, and the delay from the end of speech to the end of the turn.

| Check                                                        | Outcome     |
| ------------------------------------------------------------ | ----------- |
| Whole path in the packaged app, with a stand-in for Deepgram | Pass        |
| Bad key is recognised, tested against Deepgram               | Pass        |
| Real speech, both sources                                    | Not run yet |

Settings: `nova-3`, 16 kHz mono, 300 ms endpointing, opted out of Deepgram's model training.

## Windows

Not run yet. See ../README.md for the checklist.
