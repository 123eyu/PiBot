/*
 * Plays spoken lines in the window back to back so Chromium's echo cancellation can subtract
 * Pi Bot's own voice from the microphone. Lines wait in add() order, a newer turn silences
 * older ones at once, and pieces that arrive before add() are held briefly until their line is
 * registered.
 */

const DUCKED_GAIN = 0.15;
const DUCK_TIME_CONSTANT_S = 0.03;
const SCHEDULE_LEAD_S = 0.02;
const ECHO_START_LEAD_S = 0.1;
const ECHO_MEMORY_S = 4;
const MAX_EARLY_IDS = 8;
const MAX_EARLY_PIECES = 64;
const MAX_SEEN_ADD_SPARSE = 64;

export interface SpokenLine {
  id: number;
  text: string;
  turn: number;
  /** Told once whether the line was heard to its end: not stopped, failed, empty or lowered. */
  ended?(whole: boolean): void;
}

interface AudioPiece {
  samples: Float32Array;
  sampleRate: number;
}

interface EarlyEntry {
  pieces: AudioPiece[];
  closed: boolean;
}

interface SaidRecord {
  text: string;
  startedAt: number;
  endedAt: number;
  open: boolean;
}

interface QueuedLine {
  id: number;
  text: string;
  open: boolean;
  scheduled: boolean;
  pieces: AudioPiece[];
  said: SaidRecord | undefined;
  /** Pieces given to the sound output that have not come to their end. */
  sounding: number;
  ended: ((whole: boolean) => void) | undefined;
}

function tell(line: QueuedLine, whole: boolean) {
  const { ended } = line;
  line.ended = undefined;
  ended?.(whole && line.scheduled);
}

export class SpeechQueue {
  private context: AudioContext | undefined;
  private gain: GainNode | undefined;
  private sources = new Set<AudioBufferSourceNode>();
  private endAt = 0;
  private ducked = false;
  private disposed = false;
  private lastSpeaking = false;
  private newestTurn = Number.NEGATIVE_INFINITY;
  private stoppedTurn = Number.NEGATIVE_INFINITY;
  private overUpTo = Number.NEGATIVE_INFINITY;
  // Tracks ids already passed to add() separately from overUpTo so a late first-time add()
  // for an older turn still gets cancelled while a duplicate add() returns cancel [].
  private seenAddBase = Number.NEGATIVE_INFINITY;
  private seenAdd = new Set<number>();
  private queue: QueuedLine[] = [];
  /** Lines whose listener has not been told yet, those already complete included. */
  private untold = new Set<QueuedLine>();
  private early = new Map<number, EarlyEntry>();
  private heard: SaidRecord[] = [];

  constructor(private readonly onChange: (speaking: boolean) => void) {}

  get speaking(): boolean {
    return this.queue.length > 0 || this.sources.size > 0;
  }

  get waiting(): number {
    let count = 0;
    for (const line of this.queue) {
      if (!line.scheduled) count += 1;
    }
    return count;
  }

  said(): string[] {
    if (this.disposed || !this.context) return [];
    const now = this.context.currentTime;
    this.pruneHeard(now);
    const result: string[] = [];
    for (const entry of this.heard) {
      if (entry.startedAt <= now + ECHO_START_LEAD_S && now - entry.endedAt < ECHO_MEMORY_S) {
        result.push(entry.text);
      }
    }
    return result;
  }

  add(line: SpokenLine): { accepted: boolean; cancel: number[] } {
    if (this.disposed) return { accepted: false, cancel: [line.id] };
    if (this.hasSeenAdd(line.id)) {
      this.early.delete(line.id);
      return { accepted: false, cancel: [] };
    }
    if (line.turn < this.newestTurn || line.turn <= this.stoppedTurn || line.id <= this.overUpTo) {
      this.early.delete(line.id);
      this.recordAdd(line.id);
      this.markOver(line.id);
      return { accepted: false, cancel: [line.id] };
    }

    const cancel: number[] = [];
    if (this.newestTurn !== Number.NEGATIVE_INFINITY && line.turn > this.newestTurn) {
      for (const existing of this.queue) {
        if (existing.open) cancel.push(existing.id);
        this.markOver(existing.id);
      }
      this.queue.length = 0;
      this.silenceAudio();
      this.liftDuck();
    }

    this.newestTurn = line.turn;
    this.recordAdd(line.id);
    const early = this.early.get(line.id);
    this.early.delete(line.id);

    const entry: QueuedLine = {
      id: line.id,
      text: line.text,
      open: !(early?.closed ?? false),
      scheduled: false,
      pieces: early?.pieces ?? [],
      said: undefined,
      sounding: 0,
      ended: line.ended,
    };
    if (entry.ended) this.untold.add(entry);

    if (!entry.open && entry.pieces.length === 0) {
      this.markOver(entry.id);
      this.tell(entry, false);
    } else {
      this.queue.push(entry);
      this.drain();
    }

    this.syncSpeaking();
    return { accepted: true, cancel };
  }

  play(id: number, samples: Float32Array, sampleRate: number, last: boolean): void {
    if (this.disposed) return;

    const index = this.findQueuedIndex(id);
    if (index !== -1) {
      const line = this.queue[index];
      if (!line?.open) return;
      // Cancelled in the worker, or a piece that could not be spoken: not all of it was heard.
      if (samples.length === 0) this.tell(line, false);
      if (samples.length > 0) {
        if (index === 0) {
          this.schedulePiece(line, { samples, sampleRate });
        } else {
          line.pieces.push({ samples, sampleRate });
        }
      }
      if (last) {
        line.open = false;
        if (index === 0) {
          this.drain();
        } else if (line.pieces.length === 0) {
          this.queue.splice(index, 1);
          this.markOver(line.id);
        }
      }
      this.syncSpeaking();
      return;
    }

    if (id <= this.overUpTo) return;
    this.storeEarly(id, samples, sampleRate, last);
  }

  end(id: number): void {
    if (this.disposed) return;

    const index = this.findQueuedIndex(id);
    if (index !== -1) {
      const line = this.queue[index];
      if (!line?.open) return;
      this.tell(line, false);
      line.open = false;
      if (index === 0) {
        this.drain();
      } else if (line.pieces.length === 0) {
        this.queue.splice(index, 1);
        this.markOver(line.id);
      }
      this.syncSpeaking();
      return;
    }

    if (id <= this.overUpTo) return;
    const entry = this.getOrCreateEarly(id);
    if (entry) entry.closed = true;
  }

  duck(on: boolean): void {
    if (this.disposed) return;
    if (on) this.tellAll();
    this.ducked = on;
    if (!this.gain || !this.context) return;
    this.gain.gain.setTargetAtTime(
      on ? DUCKED_GAIN : 1,
      this.context.currentTime,
      DUCK_TIME_CONSTANT_S,
    );
  }

  stop(turn: number): number[] {
    if (this.disposed) return [];
    this.stoppedTurn = Math.max(this.stoppedTurn, turn, this.newestTurn);
    const open = this.stopAll();
    this.syncSpeaking();
    return open;
  }

  dispose(): number[] {
    if (this.disposed) return [];
    const open = this.stopAll();
    this.heard.length = 0;
    this.disposed = true;
    if (this.context) {
      const context = this.context;
      this.context = undefined;
      this.gain = undefined;
      void Promise.resolve(context.close()).catch(() => {
        // Already closed.
      });
    }
    if (this.lastSpeaking) {
      this.lastSpeaking = false;
      this.onChange(false);
    }
    return open;
  }

  private stopAll(): number[] {
    const open: number[] = [];
    for (const line of this.queue) {
      if (line.open) open.push(line.id);
      this.markOver(line.id);
    }
    this.queue.length = 0;
    for (const id of this.early.keys()) {
      this.markOver(id);
    }
    this.early.clear();
    this.silenceAudio();
    this.liftDuck();
    return open;
  }

  private drain(): void {
    while (this.queue.length > 0) {
      const head = this.queue[0];
      if (!head) break;
      if (head.pieces.length > 0) {
        const pieces = head.pieces;
        head.pieces = [];
        for (const piece of pieces) {
          this.schedulePiece(head, piece);
        }
      }
      if (head.open) break;
      this.queue.shift();
      if (head.said) head.said.open = false;
      this.markOver(head.id);
    }
  }

  private schedulePiece(line: QueuedLine, piece: AudioPiece): void {
    const { context, gain } = this.output();
    const now = context.currentTime;
    this.pruneHeard(now);

    const buffer = context.createBuffer(1, piece.samples.length, piece.sampleRate);
    buffer.copyToChannel(new Float32Array(piece.samples), 0);
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(gain);

    const at = Math.max(now + SCHEDULE_LEAD_S, this.endAt);
    const pieceEnd = at + buffer.duration;
    source.start(at);
    this.endAt = pieceEnd;
    this.sources.add(source);
    line.scheduled = true;
    line.sounding += 1;

    if (!line.said) {
      const record: SaidRecord = {
        text: line.text,
        startedAt: at,
        endedAt: pieceEnd,
        open: line.open,
      };
      line.said = record;
      this.heard.push(record);
    } else {
      line.said.endedAt = pieceEnd;
    }

    source.onended = () => {
      if (this.disposed || !this.sources.delete(source)) return;
      line.sounding -= 1;
      this.syncSpeaking();
      if (line.open || line.sounding > 0) return;
      // A wireless speaker is still playing what has left this computer.
      setTimeout(() => this.tell(line, true), (context.outputLatency || 0) * 1000);
    };
  }

  private tell(line: QueuedLine, whole: boolean): void {
    this.untold.delete(line);
    tell(line, whole);
  }

  private tellAll(): void {
    for (const line of [...this.untold]) this.tell(line, false);
  }

  private silenceAudio(): void {
    this.tellAll();
    for (const source of this.sources) {
      source.onended = null;
      try {
        source.stop();
      } catch {
        // Already ended or never started.
      }
    }
    this.sources.clear();
    this.endAt = 0;

    if (!this.context) return;
    const now = this.context.currentTime;
    const kept: SaidRecord[] = [];
    for (const entry of this.heard) {
      entry.open = false;
      if (entry.startedAt > now + ECHO_START_LEAD_S) continue;
      if (entry.endedAt > now) entry.endedAt = now;
      if (now - entry.endedAt < ECHO_MEMORY_S) kept.push(entry);
    }
    this.heard = kept;
  }

  private pruneHeard(now: number): void {
    this.heard = this.heard.filter((entry) => entry.open || now - entry.endedAt < ECHO_MEMORY_S);
  }

  private storeEarly(id: number, samples: Float32Array, sampleRate: number, last: boolean): void {
    if (samples.length === 0 && !last) return;
    const entry = this.getOrCreateEarly(id);
    if (!entry || entry.closed) return;
    if (samples.length > 0 && entry.pieces.length < MAX_EARLY_PIECES) {
      entry.pieces.push({ samples, sampleRate });
    }
    if (last) entry.closed = true;
  }

  private getOrCreateEarly(id: number): EarlyEntry | undefined {
    const existing = this.early.get(id);
    if (existing) return existing;
    if (this.early.size >= MAX_EARLY_IDS) {
      let oldest = Number.POSITIVE_INFINITY;
      for (const key of this.early.keys()) {
        if (key < oldest) oldest = key;
      }
      if (id < oldest) return undefined;
      this.early.delete(oldest);
    }
    const created: EarlyEntry = { pieces: [], closed: false };
    this.early.set(id, created);
    return created;
  }

  private liftDuck(): void {
    if (!this.ducked) return;
    this.duck(false);
  }

  private syncSpeaking(): void {
    if (this.disposed) return;
    const nowSpeaking = this.speaking;
    if (nowSpeaking === this.lastSpeaking) return;
    this.lastSpeaking = nowSpeaking;
    this.onChange(nowSpeaking);
  }

  private markOver(id: number): void {
    if (id > this.overUpTo) this.overUpTo = id;
  }

  private hasSeenAdd(id: number): boolean {
    return id <= this.seenAddBase || this.seenAdd.has(id);
  }

  private recordAdd(id: number): void {
    if (id <= this.seenAddBase) return;
    this.seenAdd.add(id);
    if (this.seenAddBase !== Number.NEGATIVE_INFINITY) {
      while (this.seenAdd.has(this.seenAddBase + 1)) {
        this.seenAdd.delete(this.seenAddBase + 1);
        this.seenAddBase += 1;
      }
    }
    if (this.seenAdd.size <= MAX_SEEN_ADD_SPARSE) return;
    let min = Number.POSITIVE_INFINITY;
    for (const seen of this.seenAdd) {
      if (seen < min) min = seen;
    }
    this.seenAddBase = min;
    this.seenAdd.delete(min);
    while (this.seenAdd.has(this.seenAddBase + 1)) {
      this.seenAdd.delete(this.seenAddBase + 1);
      this.seenAddBase += 1;
    }
  }

  private findQueuedIndex(id: number): number {
    return this.queue.findIndex((line) => line.id === id);
  }

  private output(): { context: AudioContext; gain: GainNode } {
    if (!this.context || !this.gain) {
      const context = new AudioContext({ latencyHint: "interactive" });
      const gain = context.createGain();
      if (this.ducked) {
        gain.gain.setTargetAtTime(DUCKED_GAIN, context.currentTime, DUCK_TIME_CONSTANT_S);
      }
      gain.connect(context.destination);
      this.context = context;
      this.gain = gain;
    }
    if (this.context.state === "suspended") {
      void Promise.resolve(this.context.resume()).catch(() => {
        // Context may close before resume settles.
      });
    }
    return { context: this.context, gain: this.gain };
  }
}
