import { EventEmitter } from "node:events";
import { copyFile, mkdir, rename, rm, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { CdpConnection } from "./cdp-connection.ts";
import type { HeadlessWindow } from "./headless-window.ts";

type State = "progressing" | "completed" | "cancelled" | "interrupted";

/** Electron's DownloadItem over Browser.download* events of one headless browser. */
class HeadlessDownload extends EventEmitter {
  state: State = "progressing";
  received = 0;
  total = 0;
  savePath?: string;

  constructor(
    readonly guid: string,
    private readonly url: string,
    private readonly filename: string,
    private readonly cancelNow: () => void,
  ) {
    super();
  }
  getState() {
    return this.state;
  }
  getURL() {
    return this.url;
  }
  getTotalBytes() {
    return this.total;
  }
  getReceivedBytes() {
    return this.received;
  }
  getFilename() {
    return this.filename;
  }
  setSavePath(path: string) {
    this.savePath = path;
  }
  cancel() {
    if (this.state !== "progressing") return;
    this.cancelNow();
  }
  finish(state: Exclude<State, "progressing">) {
    if (this.state !== "progressing") return;
    this.state = state;
    this.emit("done", undefined, state);
  }
}

/**
 * Downloads land as `<guid>` in a private staging folder (the browser names nothing itself);
 * the will-download listener picks the final path, and a finished file is moved there.
 */
export class HeadlessDownloads {
  private readonly items = new Map<string, HeadlessDownload>();

  constructor(
    readonly stagingDir: string,
    private readonly session: {
      emitDownload(event: unknown, item: unknown, source: unknown): void;
    },
  ) {}

  async prepare() {
    await rm(this.stagingDir, { recursive: true, force: true });
    await mkdir(this.stagingDir, { recursive: true, mode: 0o700 });
  }

  event(
    conn: CdpConnection,
    method: string,
    params: Record<string, unknown>,
    owner: (frameId: string) => HeadlessWindow | undefined,
  ) {
    const guid = String(params.guid ?? "");
    if (!/^[\w-]{1,80}$/.test(guid)) return;
    if (method === "Browser.downloadWillBegin") {
      const cancel = () =>
        void conn.send("Browser.cancelDownload", { guid }).catch(() => {
          // The browser is gone; the item ends as interrupted with it.
        });
      const item = new HeadlessDownload(
        guid,
        String(params.url ?? ""),
        String(params.suggestedFilename ?? "download"),
        cancel,
      );
      this.items.set(guid, item);
      const source = owner(String(params.frameId ?? ""));
      let prevented = false;
      this.session.emitDownload(
        {
          preventDefault: () => {
            prevented = true;
          },
        },
        item,
        source && !source.isDestroyed() ? source.webContents : undefined,
      );
      // Nobody listening or nobody chose a path: the download does not happen.
      if (prevented || !item.savePath) cancel();
      return;
    }
    if (method !== "Browser.downloadProgress") return;
    const item = this.items.get(guid);
    if (!item) return;
    item.received = Number(params.receivedBytes ?? item.received) || 0;
    item.total = Number(params.totalBytes ?? item.total) || 0;
    item.emit("updated");
    if (params.state === "canceled") {
      this.items.delete(guid);
      item.finish("cancelled");
    } else if (params.state === "completed") {
      this.items.delete(guid);
      void this.publish(item);
    }
  }

  private async publish(item: HeadlessDownload) {
    const staged = join(this.stagingDir, item.guid);
    if (!item.savePath) {
      await rm(staged, { force: true });
      item.finish("cancelled");
      return;
    }
    try {
      // `wx`-like: the listener chose a name that does not exist yet; never overwrite.
      await rename(staged, item.savePath).catch(async (error: NodeJS.ErrnoException) => {
        if (error.code !== "EXDEV") throw error;
        await copyFile(staged, item.savePath as string, 1 /* COPYFILE_EXCL */);
        await unlink(staged);
      });
      item.finish("completed");
    } catch {
      await rm(staged, { force: true }).catch(() => undefined);
      item.finish("interrupted");
    }
  }

  interruptAll() {
    for (const item of this.items.values()) item.finish("interrupted");
    this.items.clear();
  }

  dispose() {
    this.interruptAll();
  }
}
