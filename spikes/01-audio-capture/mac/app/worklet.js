// Batches mono samples into short frames (20 ms by default) stamped with the shared audio clock.
class FrameTap extends AudioWorkletProcessor {
  constructor({ processorOptions }) {
    super();
    this.size = Math.round(sampleRate * (processorOptions?.seconds ?? 0.02));
    this.frame = new Float32Array(this.size);
    this.used = 0;
  }

  process([input]) {
    const channels = input.length;
    const length = channels ? input[0].length : 128;
    for (let i = 0; i < length; i++) {
      let sum = 0;
      for (let c = 0; c < channels; c++) sum += input[c][i];
      if (this.used === 0) this.start = currentFrame + i;
      this.frame[this.used++] = channels ? sum / channels : 0;
      if (this.used === this.size) {
        this.port.postMessage({ at: this.start / sampleRate, channels, samples: this.frame });
        this.used = 0;
      }
    }
    return true;
  }
}
registerProcessor('frame-tap', FrameTap);
