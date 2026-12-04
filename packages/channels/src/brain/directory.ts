import type { ChannelAlias, ChannelPerson, ChannelTarget } from "@pibot/channels-contract";
import { z } from "zod";
import type { SuggestionItem } from "./adapters/types.ts";
import type { ChannelKernelPort } from "./context.ts";
import { type Directory, type DirectoryEntry, sameTarget } from "./router.ts";

const BotRow = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable().optional(),
  isMain: z.boolean(),
  archivedAt: z.string().nullable().optional(),
});
const GroupRow = z.object({ id: z.string(), name: z.string(), conversationId: z.string() });
const key = (name: string) => name.trim().toLowerCase().replace(/\s+/g, "");
const REFRESH_MS = 60_000;

/**
 * Bots and groups by name, refreshed when they change (`bots.*` / `groups.*` events) or at most
 * once a minute, so routing a message never waits on a full list read.
 */
export class ChannelDirectory {
  private bots: z.infer<typeof BotRow>[] = [];
  private groups: z.infer<typeof GroupRow>[] = [];
  private loadedAt = 0;
  private loading?: Promise<void>;
  constructor(
    private readonly kernel: ChannelKernelPort,
    private readonly aliases: () => ChannelAlias[],
  ) {}
  invalidate() {
    this.loadedAt = 0;
  }
  private async load(signal: AbortSignal) {
    if (Date.now() - this.loadedAt < REFRESH_MS) return;
    this.loading ??= (async () => {
      try {
        const context = { deviceId: "channels", signal };
        const bots = z
          .array(BotRow)
          .parse(await this.kernel.dispatch("bots.list", { limit: 200 }, context));
        const groups = z
          .array(GroupRow)
          .parse(await this.kernel.dispatch("groups.list", { limit: 200 }, context));
        this.bots = bots.filter((b) => !b.archivedAt);
        this.groups = groups;
        this.loadedAt = Date.now();
      } finally {
        this.loading = undefined;
      }
    })();
    await this.loading;
  }
  async forPerson(person: Pick<ChannelPerson, "allowed">, signal: AbortSignal): Promise<Directory> {
    await this.load(signal);
    const aliases = this.aliases();
    const entry = (target: ChannelTarget, name: string): DirectoryEntry => ({
      target,
      name,
      keys: [key(name), ...aliases.filter((a) => sameTarget(a.target, target)).map((a) => a.alias)],
    });
    const main = this.bots.find((b) => b.isMain);
    if (!main) throw new Error("channels_no_main_bot");
    const allowed = (target: ChannelTarget) =>
      person.allowed === null || person.allowed.some((t) => sameTarget(t, target));
    return {
      pi: entry({ kind: "bot", botId: main.id }, main.name),
      entries: [
        ...this.bots
          .filter((b) => !b.isMain)
          .map((b) => entry({ kind: "bot", botId: b.id }, b.name)),
        ...this.groups.map((g) => entry({ kind: "group", groupId: g.id }, g.name)),
      ].filter((e) => allowed(e.target)),
    };
  }
  /** Live `@` / inline candidates filtered to what this person is allowed to reach. */
  async suggest(
    person: Pick<ChannelPerson, "allowed">,
    query: string,
    signal: AbortSignal,
  ): Promise<SuggestionItem[]> {
    const dir = await this.forPerson(person, signal);
    const aliases = this.aliases();
    const needle = key(query);
    const candidates = [...dir.entries, dir.pi];
    const items: SuggestionItem[] = [];
    for (const entry of candidates) {
      if (needle && !entry.keys.some((k) => k.includes(needle))) continue;
      const alias = aliases.find((a) => sameTarget(a.target, entry.target))?.alias;
      const botDesc =
        entry.target.kind === "bot"
          ? (this.bots.find((b) => b.id === (entry.target as { botId: string }).botId)
              ?.description ?? undefined)
          : undefined;
      items.push({
        id: entry.target.kind === "bot" ? entry.target.botId : entry.target.groupId,
        kind: entry.target.kind,
        name: entry.name,
        ...(alias ? { alias } : {}),
        ...(botDesc ? { description: botDesc } : {}),
        insertText: `@${entry.name} `,
      });
    }
    return items.slice(0, 50);
  }
  async name(target: ChannelTarget, signal: AbortSignal): Promise<string | undefined> {
    await this.load(signal);
    return target.kind === "bot"
      ? this.bots.find((b) => b.id === target.botId)?.name
      : this.groups.find((g) => g.id === target.groupId)?.name;
  }
  /** From the cache, for labels on streamed replies (refreshed by any routed message). */
  botName(botId: string): string | undefined {
    return this.bots.find((b) => b.id === botId)?.name;
  }
  mainBotId(): string | undefined {
    return this.bots.find((b) => b.isMain)?.id;
  }
  async isPi(botId: string, signal: AbortSignal) {
    await this.load(signal);
    return this.bots.find((b) => b.id === botId)?.isMain === true;
  }
  /** The `/` menu: Bots and groups with a usable command name (alias, or an ASCII name). */
  async commands(signal: AbortSignal) {
    await this.load(signal);
    const aliases = this.aliases();
    const named = [
      ...this.bots
        .filter((b) => !b.isMain)
        .map((b) => ({ target: { kind: "bot", botId: b.id } as ChannelTarget, name: b.name })),
      ...this.groups.map((g) => ({
        target: { kind: "group", groupId: g.id } as ChannelTarget,
        name: g.name,
      })),
    ];
    return named.flatMap(({ target, name }) => {
      const alias = aliases.find((a) => sameTarget(a.target, target))?.alias ?? key(name);
      return /^[a-z][a-z0-9_]{0,31}$/.test(alias) ? [{ name: alias, description: name }] : [];
    });
  }
}
