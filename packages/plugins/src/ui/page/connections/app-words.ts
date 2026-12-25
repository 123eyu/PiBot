import { type createTranslator, type Language, pickLocalized } from "@pibot/i18n";
import type { ConnectorCatalogEntry } from "@pibot/plugins-contract/full";
import { toolTitle } from "./local-text.ts";

type Translator = ReturnType<typeof createTranslator>;

/** The key a person has to fetch; the other settings are filled in beside it. */
export function secretFields(entry: ConnectorCatalogEntry) {
  return entry.permissions.credentials.filter((field) => field.secret && !field.optional);
}

/**
 * What the app does only after asking: every declared write tool, those that reach other people
 * first. A new connection asks before each write, so this is the policy itself, put into words.
 */
export function askedActions(
  entry: ConnectorCatalogEntry,
  language: Language,
  t: Translator,
  /** Only these abilities; the sign-in tools are never part of one. */
  abilities?: ReadonlySet<string>,
) {
  const { outwardTools } = entry.permissions;
  const { family } = entry;
  const inAbilities = new Set(
    family?.abilities.flatMap((ability) =>
      !abilities || abilities.has(ability.id) ? ability.tools : [],
    ),
  );
  const writeTools = entry.permissions.writeTools.filter(
    (tool) => !family || inAbilities.has(tool),
  );
  const outward = new Set(outwardTools);
  return [...writeTools]
    .sort((a, b) => Number(outward.has(b)) - Number(outward.has(a)))
    .map((tool) => {
      const title = entry.guide?.toolTitles[tool];
      return title
        ? pickLocalized(title, language)
        : toolTitle({ tool }, language, t, [entry.id, entry.name.en]);
    });
}

function list(items: readonly string[], language: Language) {
  return new Intl.ListFormat(language, { type: "disjunction", style: "long" }).format(items);
}

/** One sentence for a row: what it sees and what it asks about first. */
export function appLine(entry: ConnectorCatalogEntry, language: Language, t: Translator) {
  if (!entry.guide) return pickLocalized(entry.description, language);
  const sees = pickLocalized(entry.guide.sees, language);
  const asked = askedActions(entry, language, t);
  if (!asked.length) return t("connections.library.line.reads", { sees });
  if (asked.length > 2) return t("connections.library.line.changes", { sees });
  return t("connections.library.line.asks", { sees, actions: list(asked, language) });
}
