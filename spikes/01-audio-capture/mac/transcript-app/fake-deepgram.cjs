// Self-test only. Behaves like Deepgram's socket: hears a sound, then silence, and answers with the
// expected sentence. It really decodes the audio, so a wrong format or sample rate shows up.
function fakeSocket(sentence) {
  let heard = 0;
  let sent = 0;
  let crossings = 0;
  let quiet = 0;
  let previous = 0;
  const socket = {
    binaryType: '',
    bufferedAmount: 0,
    send(data) {
      if (typeof data === 'string') {
        if (JSON.parse(data).type === 'CloseStream') setTimeout(() => socket.onclose?.({}), 20);
        return;
      }
      const samples = new Int16Array(data);
      sent += samples.length;
      let peak = 0;
      for (const s of samples) {
        peak = Math.max(peak, Math.abs(s));
        if (Math.abs(s) > 0 && Math.sign(s) !== Math.sign(previous)) crossings++;
        if (s !== 0) previous = s;
      }
      if (peak > 1000) {
        heard += samples.length;
        quiet = 0;
        return;
      }
      quiet += samples.length;
      if (heard < 16000 || quiet < 16000 * 0.3) return;
      // The self-test plays 440 Hz. Partly silent frames at each end can lower the estimate by 7%.
      const hz = crossings / 2 / (heard / 16000);
      const transcript = Math.abs(hz - 440) < 45 ? sentence : `wrong pitch ${hz}`;
      const message = { type: 'Results', start: (sent - heard - quiet) / 16000 };
      message.duration = heard / 16000;
      message.channel = { alternatives: [{ transcript }] };
      heard = crossings = 0;
      socket.onmessage?.({ data: JSON.stringify({ ...message, is_final: false }) });
      socket.onmessage?.({
        data: JSON.stringify({ ...message, is_final: true, speech_final: true }),
      });
    },
    close() {},
  };
  setTimeout(() => socket.onopen?.(), 20);
  return socket;
}

module.exports = { fakeSocket };
