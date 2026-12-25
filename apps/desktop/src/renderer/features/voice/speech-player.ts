/*
 * Plays conversation mode's spoken replies in the window. Playing here (not in main) is what
 * lets Chromium's echo cancellation subtract Pi Bot's own voice from the microphone. Pieces of a
 * reply arrive clause by clause and are queued back to back; the person talking over it first
 * lowers the voice (duck) and, once it is clear they meant to interrupt, stops it.
 */

const DUCKED = 0.15;
/** How long a finished reply still counts as "just said" when judging echo. */
const ECHO_MEMORY_MS = 4_000;

export class SpeechPlayer {
  private context: AudioContext | undefined;
  private gain: GainNode | undefined;
  private sources = new Set<AudioBufferSourceNode>();
  private endAt = 0;
  /** The reply being spoken (its id in the voice worker) and its text. */
  private current: { id: number; text: string } | undefined;
  private recent: { text: string; until: number }[] = [];
  /** Pieces that arrived before the window learned their reply's id (the IPC answer lags). */
  private early = new Map<number, [Float32Array, number, boolean][]>();

  constructor(private readonly onChange: (speaking: boolean) => void) {}

  get speaking() {
    return !!this.current || this.sources.size > 0;
  }

  /** Texts said now or a moment ago: what the microphone may hear back. */
  said() {
    const now = Date.now();
    this.recent = this.recent.filter((entry) => entry.until > now);
    return [
      ...(this.current ? [this.current.text] : []),
      ...this.recent.map((entry) => entry.text),
    ];
  }

  /** A new reply replaces whatever was still being said. */
  begin(id: number, text: string) {
    this.stop();
    this.current = { id, text };
    this.onChange(true);
    const waiting = this.early.get(id) ?? [];
    this.early.clear();
    for (const [samples, rate, last] of waiting) this.play(id, samples, rate, last);
  }

  play(id: number, samples: Float32Array, sampleRate: number, last: boolean) {
    if (this.current?.id !== id) {
      // Newer than the reply being said: its id has not come back yet.
      if (id > (this.current?.id ?? 0)) {
        const list = this.early.get(id) ?? [];
        if (list.length < 64) list.push([samples, sampleRate, last]);
        this.early.set(id, list);
      }
      return;
    }
    if (samples.length > 0) {
      const { context, gain } = this.output();
      const buffer = context.createBuffer(1, samples.length, sampleRate);
      buffer.copyToChannel(new Float32Array(samples), 0);
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(gain);
      const at = Math.max(context.currentTime + 0.02, this.endAt);
      source.start(at);
      this.endAt = at + buffer.duration;
      this.sources.add(source);
      source.onended = () => {
        this.sources.delete(source);
        if (!this.current && this.sources.size === 0) this.onChange(false);
      };
    }
    if (last) this.finish();
  }

  /** The reply failed or was cancelled in the worker: nothing more will arrive for it. */
  end(id: number) {
    if (this.current?.id === id) this.finish();
  }

  duck(on: boolean) {
    const gain = this.gain;
    if (!gain || !this.context) return;
    gain.gain.setTargetAtTime(on ? DUCKED : 1, this.context.currentTime, 0.03);
  }

  /** Silences the voice now; returns the id of a reply still being synthesized, to cancel. */
  stop() {
    const pending = this.current?.id;
    if (this.current) this.remember(this.current.text);
    this.current = undefined;
    for (const source of this.sources) {
      source.onended = null;
      try {
        source.stop();
      } catch {
        // Never started or already ended.
      }
    }
    const was = this.sources.size > 0 || pending !== undefined;
    this.sources.clear();
    this.endAt = 0;
    this.duck(false);
    if (was) this.onChange(false);
    return pending;
  }

  dispose() {
    this.stop();
    void this.context?.close().catch(() => {
      // Already closed.
    });
    this.context = undefined;
    this.gain = undefined;
  }

  private finish() {
    if (this.current) this.remember(this.current.text);
    this.current = undefined;
    if (this.sources.size === 0) this.onChange(false);
  }

  private remember(text: string) {
    const until = Date.now() + Math.max(0, (this.endAt - (this.context?.currentTime ?? 0)) * 1000);
    this.recent.push({ text, until: until + ECHO_MEMORY_MS });
  }

  private output() {
    if (!this.context || !this.gain) {
      this.context = new AudioContext({ latencyHint: "interactive" });
      this.gain = this.context.createGain();
      this.gain.connect(this.context.destination);
    }
    if (this.context.state === "suspended") void this.context.resume();
    return { context: this.context, gain: this.gain };
  }
}
