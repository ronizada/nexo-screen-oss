/* PCM16 estéreo de 48 kHz vindo da captura WASAPI por processo. */
class NexoPCMPlayer extends AudioWorkletProcessor {
  constructor() {
    super();
    this.frames = [];
    this.current = null;
    this.offset = 0;
    this.port.onmessage = event => {
      if (event.data?.type === 'pcm') {
        const bytes = event.data.bytes;
        const pcm = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2);
        this.frames.push(new Int16Array(pcm));
        // Em congestionamento, descartamos áudio velho para evitar atraso crescente.
        if (this.frames.length > 30) this.frames.splice(0, this.frames.length - 20);
      }
    };
  }
  process(_inputs, outputs) {
    const channels = outputs[0];
    if (!channels) return true;
    for (let i = 0; i < channels[0].length; i++) {
      if (!this.current || this.offset >= this.current.length) {
        this.current = this.frames.shift(); this.offset = 0;
      }
      const left = this.current ? this.current[this.offset++] / 32768 : 0;
      const right = this.current ? this.current[this.offset++] / 32768 : 0;
      channels[0][i] = left;
      if (channels[1]) channels[1][i] = right;
    }
    return true;
  }
}
registerProcessor('nexo-pcm', NexoPCMPlayer);
