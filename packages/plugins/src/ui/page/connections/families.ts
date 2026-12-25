import type {
  ConnectorAbility,
  ConnectorCatalogCategory,
  ConnectorCatalogEntry,
} from "@pibot/plugins-contract/full";

/** One platform in the library: a single row, whatever number of ways there are to connect it. */
export interface Family {
  id: string;
  name: { zh: string; en: string };
  category: ConnectorCatalogCategory;
  /** The ways to connect, the easiest first. */
  entries: ConnectorCatalogEntry[];
}

export const familyId = (entry: ConnectorCatalogEntry) => entry.family?.id ?? `app:${entry.id}`;

export function families(entries: readonly ConnectorCatalogEntry[]): Family[] {
  const found = new Map<string, Family>();
  for (const entry of entries) {
    const id = familyId(entry);
    const family = found.get(id);
    if (family) family.entries.push(entry);
    else
      found.set(id, {
        id,
        name: entry.family?.name ?? entry.name,
        category: entry.category,
        entries: [entry],
      });
  }
  const order = (entry: ConnectorCatalogEntry) => entry.family?.way.order ?? 0;
  for (const family of found.values()) family.entries.sort((a, b) => order(a) - order(b));
  return [...found.values()];
}

/** An ability that writes or sends starts off; which ones do is read from the declared tools. */
export function writes(entry: ConnectorCatalogEntry, ability: ConnectorAbility) {
  return ability.tools.some((tool) => entry.permissions.writeTools.includes(tool));
}

/** Everything the platform offers here, once each, with the ways that have it. */
export function familyAbilities(family: Family) {
  const found = new Map<
    string,
    { ability: ConnectorAbility; writes: boolean; entries: ConnectorCatalogEntry[] }
  >();
  for (const entry of family.entries)
    for (const ability of entry.family?.abilities ?? []) {
      const known = found.get(ability.id);
      if (known) known.entries.push(entry);
      else found.set(ability.id, { ability, writes: writes(entry, ability), entries: [entry] });
    }
  return [...found.values()];
}

/**
 * An installed app's name: the platform, and how it is connected only when the same platform is
 * connected in more than one way.
 */
export function installedName(
  entry: ConnectorCatalogEntry,
  entries: readonly ConnectorCatalogEntry[],
  local: (value: { zh: string; en: string }) => string,
) {
  const { family } = entry;
  if (!family) return local(entry.name);
  const several =
    entries.filter((item) => item.installationId && familyId(item) === family.id).length > 1;
  return several ? `${local(family.name)} · ${local(family.way.name)}` : local(family.name);
}
