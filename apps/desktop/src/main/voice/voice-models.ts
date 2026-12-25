/*
 * Downloaded voice models: one folder per model under the data directory.
 *
 * Each file arrives in 16 MiB pieces (`<name>.parts/<n>`), several at a time: many networks
 * (and the model hosts' CDNs) cap one connection far below the line's speed, so one stream of a
 * 750 MB file could take hours. A piece is complete when its size is right; a dropped connection
 * resumes that piece with a Range request, from the same source or the next one. When all pieces
 * of a file are there they are joined into `<name>.part` while hashing, and renamed only if size
 * and SHA-256 match the catalog, so a finished name is always a verified file.
 */
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, open, readFile, rename, rm, stat, statfs, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { Logger } from "@pibot/observability";
import type { VoiceModelId, VoiceModelState, VoiceModelView } from "../../shared/voice.ts";
import {
  modelBytes,
  probeFile,
  VOICE_MODELS,
  type VoiceCatalogModel,
  type VoiceModelFile,
  type VoiceModelSource,
  voiceModel,
} from "./voice-catalog.ts";
import { readBody, VoiceFetchError, voiceGet } from "./voice-fetch.ts";

const READY_MARKER = ".ready.json";
const PROBE_TIMEOUT_MS = 8_000;
/** A source that sends nothing for this long is treated as gone; the next one resumes. */
const STALL_MS = 30_000;
const PROGRESS_INTERVAL_MS = 250;
const DISK_MARGIN = 64 * 1024 * 1024;
const PIECE_BYTES = 16 * 1024 * 1024;
/** What a browser opens per host; enough to fill a line whose connections are each capped. */
const CONNECTIONS = 6;
/** A second source shares the work only when it answered about as fast as the best. */
const SHARE_FACTOR = 3;
/** A source that just failed rests this long (doubling, to 4×) before it is asked again. */
const COOL_MS = 15_000;
/** No byte from any source for this long: the network is gone, stop and keep what arrived. */
const NO_PROGRESS_MS = 120_000;

type FailReason = Extract<VoiceModelState, { state: "failed" }>["reason"];

class ModelDownloadError extends Error {
  constructor(readonly reason: FailReason) {
    super(reason);
  }
}

interface Flight {
  controller: AbortController;
  done: Promise<void>;
}

interface Piece {
  file: VoiceModelFile;
  path: string;
  /** Byte range in the file, end exclusive. */
  start: number;
  end: number;
}

export interface VoiceModels {
  list(): Promise<VoiceModelView[]>;
  /** The folder of a verified model, or undefined while it is not complete. */
  readyDir(id: VoiceModelId): Promise<string | undefined>;
  download(id: VoiceModelId): void;
  cancel(id: VoiceModelId): Promise<void>;
  remove(id: VoiceModelId): Promise<void>;
  dispose(): Promise<void>;
}

export function createVoiceModels(options: {
  dataDir: string;
  session: () => Promise<Electron.Session>;
  proxyLogin: (auth: Electron.AuthInfo) => { username: string; password: string } | undefined;
  logger: Pick<Logger, "info" | "warn">;
  onChange(): void;
}): VoiceModels {
  const root = join(options.dataDir, "voice-models");
  const flights = new Map<VoiceModelId, Flight>();
  const live = new Map<VoiceModelId, VoiceModelState>();
  let lastEmit = 0;
  let pendingEmit: ReturnType<typeof setTimeout> | undefined;

  const folder = (id: VoiceModelId) => join(root, id);
  const log = (event: string, fields: Record<string, unknown>) =>
    options.logger.info(JSON.stringify({ module: "voice", event, ...fields }));

  const emit = (force = false) => {
    const now = Date.now();
    if (force || now - lastEmit >= PROGRESS_INTERVAL_MS) {
      clearTimeout(pendingEmit);
      pendingEmit = undefined;
      lastEmit = now;
      options.onChange();
    } else if (!pendingEmit)
      pendingEmit = setTimeout(() => emit(true), PROGRESS_INTERVAL_MS - (now - lastEmit));
  };

  async function size(path: string) {
    return stat(path).then(
      (info) => (info.isFile() ? info.size : -1),
      () => -1,
    );
  }

  function pieces(model: VoiceCatalogModel, file: VoiceModelFile): Piece[] {
    const dir = `${join(folder(model.id), file.name)}.parts`;
    return Array.from({ length: Math.ceil(file.bytes / PIECE_BYTES) }, (_, index) => ({
      file,
      path: join(dir, String(index)),
      start: index * PIECE_BYTES,
      end: Math.min(file.bytes, (index + 1) * PIECE_BYTES),
    }));
  }

  /** Bytes already on disk: finished files count whole, pieces by their length. */
  async function received(model: VoiceCatalogModel) {
    let total = 0;
    for (const file of model.files) {
      if ((await size(join(folder(model.id), file.name))) === file.bytes) {
        total += file.bytes;
        continue;
      }
      for (const piece of pieces(model, file))
        total += Math.max(0, Math.min(piece.end - piece.start, await size(piece.path)));
    }
    return total;
  }

  async function isReady(model: VoiceCatalogModel) {
    const marker = await readFile(join(folder(model.id), READY_MARKER), "utf8").catch(
      () => undefined,
    );
    if (!marker) return false;
    // Hashes were checked before each rename; a size check per start catches a damaged folder
    // without reading a gigabyte.
    for (const file of model.files)
      if ((await size(join(folder(model.id), file.name))) !== file.bytes) return false;
    return true;
  }

  async function state(model: VoiceCatalogModel): Promise<VoiceModelState> {
    const current = live.get(model.id);
    if (current) return current;
    if (await isReady(model)) return { state: "ready" };
    const got = await received(model);
    return got > 0
      ? { state: "failed", reason: "interrupted", received: got, total: modelBytes(model) }
      : { state: "absent" };
  }

  /**
   * Time to the first kilobyte of a small file from each source, all at once. Returns the
   * sources fastest first, failures last, and how many of the leading ones share the work.
   */
  async function rankSources(model: VoiceCatalogModel, signal: AbortSignal) {
    const session = await options.session();
    const timed = await Promise.all(
      model.sources.map(async (source, index) => {
        const started = performance.now();
        const probe = AbortSignal.any([signal, AbortSignal.timeout(PROBE_TIMEOUT_MS)]);
        try {
          const response = await voiceGet({
            session,
            url: `${source.base}/${probeFile(model)}`,
            start: 0,
            end: 1023,
            signal: probe,
            proxyLogin: options.proxyLogin,
          });
          await readBody(response.body, probe, () => {});
          if (response.status !== 200 && response.status !== 206) throw new Error("status");
          return { source, index, ms: performance.now() - started };
        } catch {
          return { source, index, ms: Number.POSITIVE_INFINITY };
        }
      }),
    );
    signal.throwIfAborted();
    const ranked = timed.sort((a, b) => a.ms - b.ms || a.index - b.index);
    const best = ranked[0]?.ms ?? Number.POSITIVE_INFINITY;
    const sharing = Number.isFinite(best)
      ? ranked.filter((entry) => entry.ms <= best * SHARE_FACTOR).length
      : 1;
    log("voice_sources_ranked", {
      model: model.id,
      sharing,
      sources: ranked.map((entry) => ({
        source: entry.source.id,
        ms: Number.isFinite(entry.ms) ? Math.round(entry.ms) : null,
      })),
    });
    return { sources: ranked.map((entry) => entry.source), sharing };
  }

  /** Fetches the rest of one piece from one source. */
  async function fetchPiece(
    piece: Piece,
    source: VoiceModelSource,
    signal: AbortSignal,
    progress: (delta: number) => void,
  ) {
    const length = piece.end - piece.start;
    let have = Math.max(0, await size(piece.path));
    if (have > length) {
      await rm(piece.path, { force: true });
      progress(-have);
      have = 0;
    }
    if (have === length) return;
    const attempt = new AbortController();
    const linked = AbortSignal.any([signal, attempt.signal]);
    let stall: ReturnType<typeof setTimeout> | undefined;
    // Armed before the request too: a source that never answers is as stuck as one that stops.
    const watch = () => {
      clearTimeout(stall);
      stall = setTimeout(() => attempt.abort(), STALL_MS);
    };
    watch();
    try {
      const response = await voiceGet({
        session: await options.session(),
        url: `${source.base}/${piece.file.name}`,
        start: piece.start + have,
        end: piece.end - 1,
        signal: linked,
        proxyLogin: options.proxyLogin,
      });
      // A whole-file answer is only usable when the piece is the whole file from its start.
      const whole = piece.start + have === 0 && piece.end === piece.file.bytes;
      if (response.status !== 206 && !(response.status === 200 && whole)) {
        response.body.on("error", () => {
          /* The status already decides this attempt. */
        });
        attempt.abort();
        throw new VoiceFetchError("status");
      }
      const sink = await open(piece.path, "a", 0o600).catch(() => {
        throw new ModelDownloadError("write");
      });
      try {
        await readBody(response.body, linked, async (chunk) => {
          watch();
          if (have + chunk.length > length) throw new VoiceFetchError("status");
          try {
            await sink.write(chunk);
          } catch (error) {
            throw (error as NodeJS.ErrnoException).code === "ENOSPC"
              ? new ModelDownloadError("disk_full")
              : new ModelDownloadError("write");
          }
          have += chunk.length;
          progress(chunk.length);
        });
      } finally {
        await sink.close();
      }
    } catch (error) {
      attempt.abort();
      if (error instanceof ModelDownloadError) throw error;
      signal.throwIfAborted();
      throw error instanceof VoiceFetchError ? error : new VoiceFetchError("network");
    } finally {
      clearTimeout(stall);
    }
    if (have !== length) throw new VoiceFetchError("network");
  }

  /** Joins a file's pieces while hashing; renames it into place only when it matches. */
  async function assemble(model: VoiceCatalogModel, file: VoiceModelFile, signal: AbortSignal) {
    const final = join(folder(model.id), file.name);
    const part = `${final}.part`;
    const hash = createHash("sha256");
    const sink = await open(part, "w", 0o600).catch(() => {
      throw new ModelDownloadError("write");
    });
    let written = 0;
    try {
      for (const piece of pieces(model, file))
        for await (const chunk of createReadStream(piece.path, { signal })) {
          hash.update(chunk as Buffer);
          await sink.write(chunk as Buffer);
          written += (chunk as Buffer).length;
        }
    } catch (error) {
      signal.throwIfAborted();
      throw (error as NodeJS.ErrnoException).code === "ENOSPC"
        ? new ModelDownloadError("disk_full")
        : new ModelDownloadError("write");
    } finally {
      await sink.close();
    }
    await rm(`${final}.parts`, { recursive: true, force: true });
    if (written !== file.bytes || hash.digest("hex") !== file.sha256) {
      await rm(part, { force: true });
      return false;
    }
    await rename(part, final);
    return true;
  }

  async function install(model: VoiceCatalogModel, signal: AbortSignal) {
    const total = modelBytes(model);
    let got = await received(model);
    let lastSource: VoiceModelSource | undefined;
    const report = () => {
      live.set(model.id, {
        state: "downloading",
        received: got,
        total,
        ...(lastSource ? { source: lastSource.id } : {}),
      });
      emit();
    };
    report();
    await mkdir(folder(model.id), { recursive: true, mode: 0o700 });
    // Pieces and the joined copy of the largest file exist side by side for a moment.
    const largest = Math.max(...model.files.map((file) => file.bytes));
    const free = await statfs(folder(model.id)).then(
      (info) => info.bavail * info.bsize,
      () => Number.POSITIVE_INFINITY,
    );
    if (free < total - got + largest + DISK_MARGIN) throw new ModelDownloadError("disk_full");
    const { sources, sharing } = await rankSources(model, signal);
    // One wrong file from mixed sources cannot be pinned on one of them: it is fetched once more,
    // from the fastest source alone.
    let retried = false;
    for (let pass = 0; ; pass++) {
      const pending: VoiceModelFile[] = [];
      for (const file of model.files)
        if ((await size(join(folder(model.id), file.name))) !== file.bytes) pending.push(file);
      if (!pending.length) break;
      const queue: Piece[] = [];
      for (const file of pending) {
        await mkdir(`${join(folder(model.id), file.name)}.parts`, { recursive: true });
        for (const piece of pieces(model, file))
          if ((await size(piece.path)) !== piece.end - piece.start) queue.push(piece);
      }
      const share = retried ? 1 : sharing;
      const work = new AbortController();
      const running = AbortSignal.any([signal, work.signal]);
      let failure: unknown;
      let lastProgress = Date.now();
      const cool = sources.map(() => ({ until: 0, strikes: 0 }));
      /** The next source after `from` that is not resting; waits for one if all are. */
      const nextSource = async (from: number) => {
        for (;;) {
          const now = Date.now();
          for (let step = 1; step <= sources.length; step++) {
            const index = (from + step) % sources.length;
            if ((cool[index]?.until ?? 0) <= now) return index;
          }
          const soonest = Math.min(...cool.map((entry) => entry.until));
          await delay(Math.max(100, soonest - now), undefined, { signal: running });
        }
      };
      const worker = async (slot: number) => {
        let current = slot % share;
        for (let piece = queue.shift(); piece; piece = queue.shift()) {
          for (;;) {
            running.throwIfAborted();
            if (Date.now() - lastProgress > NO_PROGRESS_MS) throw new ModelDownloadError("network");
            const source = sources[current];
            if (!source) throw new ModelDownloadError("network");
            let moved = 0;
            try {
              await fetchPiece(piece, source, running, (delta) => {
                got += delta;
                if (delta > 0) {
                  moved += delta;
                  lastSource = source;
                  lastProgress = Date.now();
                  const entry = cool[current];
                  if (entry) entry.strikes = 0;
                }
                report();
              });
              break;
            } catch (error) {
              running.throwIfAborted();
              if (error instanceof ModelDownloadError) throw error;
              log("voice_source_failed", {
                model: model.id,
                file: piece.file.name,
                offset: piece.start,
                source: source.id,
                received: moved,
                reason: error instanceof Error ? error.message : "unknown",
              });
              // The piece resumes from the next source; one that failed without sending anything
              // rests first, so a dead mirror does not use up the others' turns.
              const entry = cool[current];
              if (entry && moved === 0) {
                entry.strikes = Math.min(entry.strikes + 1, 3);
                entry.until = Date.now() + COOL_MS * 2 ** (entry.strikes - 1);
              }
              current = await nextSource(current);
            }
          }
        }
      };
      await Promise.all(
        Array.from({ length: CONNECTIONS }, (_, slot) =>
          worker(slot).catch((error: unknown) => {
            // The first real failure stops the other connections; their parts stay for a retry.
            if (failure === undefined && !signal.aborted) failure = error;
            work.abort();
          }),
        ),
      );
      signal.throwIfAborted();
      if (failure !== undefined) throw failure;
      for (const file of pending) {
        if (await assemble(model, file, signal)) continue;
        got = await received(model);
        report();
        log("voice_checksum_failed", { model: model.id, file: file.name, pass });
        if (retried) throw new ModelDownloadError("checksum");
        retried = true;
      }
    }
    await writeFile(
      join(folder(model.id), READY_MARKER),
      `${JSON.stringify({ files: model.files.map((file) => file.name) })}\n`,
      { mode: 0o600 },
    );
    log("voice_model_ready", { model: model.id });
  }

  function download(id: VoiceModelId) {
    const model = voiceModel(id);
    if (!model || flights.has(id)) return;
    const controller = new AbortController();
    const done = (async () => {
      try {
        if (await isReady(model)) return;
        await install(model, controller.signal);
        live.delete(id);
      } catch (error) {
        if (controller.signal.aborted) {
          live.delete(id);
          return;
        }
        const reason: FailReason =
          error instanceof ModelDownloadError
            ? error.reason
            : error instanceof VoiceFetchError
              ? "network"
              : "write";
        log("voice_download_failed", { model: id, reason });
        live.set(id, {
          state: "failed",
          reason,
          received: await received(model),
          total: modelBytes(model),
        });
      } finally {
        flights.delete(id);
        emit(true);
      }
    })();
    flights.set(id, { controller, done });
  }

  async function cancel(id: VoiceModelId) {
    const flight = flights.get(id);
    flight?.controller.abort();
    await flight?.done;
    // Cancelling means the person does not want it now: free the space instead of keeping parts.
    // Retries cover Windows, where a file the engine just released can stay locked briefly.
    await rm(folder(id), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    live.delete(id);
    emit(true);
  }

  return {
    async list() {
      return Promise.all(
        VOICE_MODELS.map(async (model) => ({
          id: model.id,
          role: model.role,
          name: model.name,
          author: model.author,
          licenseUrl: model.licenseUrl,
          languages: [...model.languages],
          bytes: modelBytes(model),
          highlights: [...model.highlights],
          download: await state(model),
        })),
      );
    },
    async readyDir(id) {
      const model = voiceModel(id);
      return model && !flights.has(id) && (await isReady(model)) ? folder(id) : undefined;
    },
    download,
    cancel,
    remove: cancel,
    async dispose() {
      clearTimeout(pendingEmit);
      const running = [...flights.values()];
      for (const flight of running) flight.controller.abort();
      // Pieces stay on disk: quitting mid-download resumes on the next start.
      await Promise.all(running.map((flight) => flight.done));
    },
  };
}
