import type { ChannelTarget } from "@pibot/channels-contract";

export interface DirectoryEntry {
  target: ChannelTarget;
  name: string;
  /** Lower-cased names this entry answers to: its name and its alias. */
  keys: string[];
}
/** Bots and groups the sender may reach, plus Pi; built per message from the cached lists. */
export interface Directory {
  pi: DirectoryEntry;
  entries: DirectoryEntry[];
}

export type Route =
  | {
      kind: "target";
      target: ChannelTarget;
      text: string;
      via: "reply" | "topic" | "name" | "default";
    }
  | { kind: "choose"; name: string; options: DirectoryEntry[]; text: string }
  | { kind: "not_found"; name: string };

const normalize = (name: string) => name.trim().toLowerCase().replace(/\s+/g, "");
/** "小研：…", "小研, …", "@小研 …": the name and what follows. */
const LEADING = /^@?([^\s:：,，@]{1,32})\s*[:：,，]\s*([\s\S]*)$/;
const AT = /(^|\s)@([^\s@:：,，]{1,32})/g;

function lookup(directory: Directory, name: string): DirectoryEntry[] {
  const key = normalize(name);
  const all = [directory.pi, ...directory.entries];
  const exact = all.filter((e) => e.keys.includes(key));
  if (exact.length) return exact;
  // Unique prefix of a name, so "/xiao" or "@研究" still finds one; several -> the person picks.
  return key.length >= 2 ? all.filter((e) => e.keys.some((k) => k.startsWith(key))) : [];
}

/**
 * Deterministic routing order:
 * 1. Quote-reply goes back to whichever Bot or group wrote the quoted message.
 * 2. Explicit mention / slash command / leading name picks that Bot or group.
 * 3. Platform topic/thread stays with the Bot or group bound to that topic.
 * 4. Fallback: chat default (Pi in a private chat; mapped Pi Bot group in an IM group).
 */
export function route(input: {
  text: string;
  command?: { name: string; args: string };
  quoted?: ChannelTarget | null;
  topic?: ChannelTarget | null;
  fallback: ChannelTarget | null;
  directory: Directory;
}): Route {
  const { directory } = input;
  const named = (name: string, text: string): Route => {
    const found = lookup(directory, name);
    if (found.length === 1)
      return { kind: "target", target: (found[0] as DirectoryEntry).target, text, via: "name" };
    if (found.length > 1) return { kind: "choose", name, options: found.slice(0, 10), text };
    return { kind: "not_found", name };
  };
  const text = input.command ? input.command.args : input.text;
  if (input.quoted) return { kind: "target", target: input.quoted, text, via: "reply" };
  if (input.command && !["start", "help", "pi"].includes(input.command.name))
    return named(input.command.name, input.command.args);
  const leading = LEADING.exec(text);
  if (leading && lookup(directory, leading[1] as string).length)
    return named(leading[1] as string, (leading[2] as string).trim());
  const ats = [...text.matchAll(AT)]
    .map((m) => m[2] as string)
    .filter((n) => lookup(directory, n).length);
  if (ats.length === 1) {
    const name = ats[0] as string;
    return named(
      name,
      text
        .replace(`@${name}`, "")
        .replace(/\s{2,}/g, " ")
        .trim(),
    );
  }
  // Several Bots named at once is a group conversation; until group auto-creation lands, Pi coordinates.
  if (input.topic) return { kind: "target", target: input.topic, text, via: "topic" };
  return { kind: "target", target: input.fallback ?? directory.pi.target, text, via: "default" };
}

export const sameTarget = (a: ChannelTarget, b: ChannelTarget) =>
  a.kind === b.kind &&
  (a.kind === "bot" ? a.botId === (b as typeof a).botId : a.groupId === (b as typeof a).groupId);
