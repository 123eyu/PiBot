/*
 * Audio thread side of voice input: copies the microphone's mono samples out in ~100 ms batches
 * (conversation mode asks for ~50 ms so the listener hears speech start sooner).
 * The context already runs at 16 kHz where Chromium can resample the input, so this does no
 * signal processing of its own; the recogniser resamples anything else.
 */

// AudioWorkletGlobalScope is not in the DOM library; only what this file uses is declared.
declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(
  name: string,
  processor: new (options?: {
    processorOptions?: { batchMs?: number };
  }) => AudioWorkletProcessor & {
    process(inputs: Float32Array[][]): boolean;
  },
): void;

class VoiceCapture extends AudioWorkletProcessor {
  private batch: Float32Array;
  private filled = 0;
  private stopped = false;

  constructor(options?: { processorOptions?: { batchMs?: number } }) {
    super();
    const ms = Math.min(100, Math.max(20, options?.processorOptions?.batchMs ?? 100));
    this.batch = new Float32Array(Math.round((sampleRate * ms) / 1000));
    this.port.onmessage = (event: MessageEvent) => {
      if (event.data !== "flush") return;
      this.flush();
      this.stopped = true;
      this.port.postMessage({ done: true });
    };
  }

  private flush() {
    if (!this.filled) return;
    const chunk = this.batch.slice(0, this.filled);
    this.filled = 0;
    this.port.postMessage({ chunk }, [chunk.buffer]);
  }

  process(inputs: Float32Array[][]) {
    if (this.stopped) return false;
    const channels = inputs[0];
    const first = channels?.[0];
    if (!channels || !first) return true;
    for (let i = 0; i < first.length; i++) {
      let sum = 0;
      for (const channel of channels) sum += channel[i] ?? 0;
      this.batch[this.filled++] = sum / channels.length;
      if (this.filled === this.batch.length) this.flush();
    }
    return true;
  }
}

registerProcessor("pibot-voice-capture", VoiceCapture);
