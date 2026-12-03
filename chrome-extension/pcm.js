class MonoPCM extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Int16Array(4096);
    this.count = 0;
    this.finished = false;
    this.port.onmessage = ({ data }) => {
      if (data !== "finish" || this.finished) return;
      this.finished = true;
      if (this.count) {
        const tail = this.buffer.slice(0, this.count).buffer;
        this.port.postMessage(tail, [tail]);
      }
      this.port.postMessage("finished");
    };
  }
  process(inputs) {
    if (this.finished) return false;
    const channels = inputs[0];
    if (!channels.length) return true;
    for (let i = 0; i < channels[0].length; i++) {
      let sum = 0;
      for (const channel of channels) sum += channel[i];
      this.buffer[this.count++] = Math.round(
        32767 * Math.max(-1, Math.min(1, sum / channels.length)),
      );
      if (this.count === this.buffer.length) {
        this.port.postMessage(this.buffer.buffer, [this.buffer.buffer]);
        this.buffer = new Int16Array(4096);
        this.count = 0;
      }
    }
    return true;
  }
}
registerProcessor("mono-pcm", MonoPCM);
