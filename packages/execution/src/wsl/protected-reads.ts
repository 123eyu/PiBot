import { lstat } from "node:fs/promises";
import { win32 } from "node:path";
import type { SandboxBlockItem } from "../core/types.ts";
import { windowsPathName, windowsWithin } from "../core/windows-paths.ts";
import { CREDENTIAL_STORES, SENSITIVE_PATHS } from "../sandbox/sensitive-paths.ts";
import { windowsPathFromWsl } from "./paths.ts";

const GUEST_PATH =
  /"(\/mnt\/[a-z]\/[^"]*)"|'(\/mnt\/[a-z]\/[^']*)'|(\/mnt\/[a-z]\/(?:\\.|[^\s"';|&<>()])*)/gi;
const MAX_PATHS = 64;

/**
 * Protected places this command names. WSL isolation never mounts them, so the program only says
 * "No such file" and nothing tells the person that the place is protected. This changes what is
 * said, never what is mounted; a path the shell builds at run time is simply not named here.
 */
export async function namedProtectedReads(
  command: string,
  home: string,
): Promise<SandboxBlockItem[]> {
  const items = new Map<string, SandboxBlockItem>();
  let seen = 0;
  for (const match of command.matchAll(GUEST_PATH)) {
    if (++seen > MAX_PATHS) break;
    const guest = match[1] ?? match[2] ?? match[3]?.replace(/\\(.)/g, "$1") ?? "";
    const path = windowsPathFromWsl(guest);
    if (!path) continue;
    const name = windowsPathName(path, []);
    const store = SENSITIVE_PATHS.win32.find((entry) =>
      windowsWithin(windowsPathName(win32.join(home, entry), []), name),
    );
    if (!store || items.has(store)) continue;
    const exists = await lstat(win32.join(home, store)).then(
      () => true,
      // Missing or unreadable: the program's own message is already the whole truth.
      () => false,
    );
    if (!exists) continue;
    const credential = CREDENTIAL_STORES.win32?.includes(store);
    items.set(store, {
      kind: credential ? "credential_read" : "protected_read",
      rule: credential ? "credential_store" : "deny_read",
      target: `~/${store}`,
    });
  }
  return [...items.values()];
}
