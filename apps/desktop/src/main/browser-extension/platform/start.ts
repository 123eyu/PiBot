import { spawn } from "node:child_process";
import { RpcError, RpcErrorCodes } from "@pibot/protocol";

/** How long a program that cannot run (a stub, a broken install) gets to say so by ending. */
const FAILS_WITHIN_MS = 800;

export const browserNotStarted = () =>
  new RpcError(RpcErrorCodes.unsupported, "browser_not_started");

/** Starts a browser's own program with one address, as an argument and never through a shell. */
export function startBrowserWith(program: string, url: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(program, [url], { detached: true, stdio: "ignore" });
    let timer: NodeJS.Timeout | undefined;
    child.once("error", () => {
      clearTimeout(timer);
      reject(browserNotStarted());
    });
    // One that is open already takes the address and ends at once with 0.
    child.once("exit", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(browserNotStarted());
    });
    child.once("spawn", () => {
      child.unref();
      timer = setTimeout(resolve, FAILS_WITHIN_MS);
    });
  });
}
