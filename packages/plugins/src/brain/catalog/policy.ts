import type { ConnectorCatalogItem, ConnectorCatalogPolicy } from "@pibot/plugins-contract/full";

/**
 * What the signed connector library says about one installed package's tools. It is recorded only
 * for packages installed from the verified catalog, and every rule in it narrows: an undeclared
 * tool is refused, a tool is read-only only if the server and the library both say so, and a
 * tool the library calls outward is always treated as publishing for the person.
 */
export interface CatalogToolPolicy {
  /** The installed version was withdrawn; nothing from it may run. */
  revoked: boolean;
  declared: ReadonlySet<string>;
  readOnly: ReadonlySet<string>;
  outward(tool: string): boolean;
}

export interface ToolsStartingOff {
  /** Everything that writes or sends, except signing in. */
  tools: readonly string[];
  /**
   * For an update: those that did not have to wait in the installed version, because they only read,
   * only signed in or were not there. An earlier "on" does not count for them. Absent when the installed
   * version did not come from the library.
   */
  newlyWriting?: readonly string[];
}

/**
 * The tools an installation starts without: everything that writes or sends waits until the person
 * turns it on. Signing in stays possible, or nothing could be turned on. A package that does not
 * list its abilities names no sign-in tools either, so all its writing tools wait.
 */
export function toolsStartingOff(
  item: Pick<ConnectorCatalogItem, "family" | "permissions">,
  installed?: Pick<ConnectorCatalogItem, "family" | "permissions">,
): ToolsStartingOff {
  const connect = new Set(item.family?.connectTools ?? []);
  const tools = item.permissions.writeTools.filter((tool) => !connect.has(tool));
  if (!installed) return { tools };
  const before = new Set(toolsStartingOff(installed).tools);
  return { tools, newlyWriting: tools.filter((tool) => !before.has(tool)) };
}

export function catalogToolPolicy(
  policy: ConnectorCatalogPolicy,
  declared: Iterable<string>,
  revoked: boolean,
): CatalogToolPolicy {
  const patterns = policy.outwardPublishToolPatterns.flatMap((pattern) => {
    try {
      return [new RegExp(pattern, "u")];
    } catch {
      // A pattern this engine cannot read still narrows: it matches every tool.
      return [/(?:)/u];
    }
  });
  return {
    revoked,
    declared: new Set(declared),
    readOnly: new Set(policy.readOnlyTools),
    outward: (tool) => patterns.some((pattern) => pattern.test(tool)),
  };
}

/** The narrowed view of one tool; `readOnly` is the caller's own decision, never widened. */
export function narrowTool(
  policy: CatalogToolPolicy | undefined,
  tool: string,
  readOnly: boolean,
): { allowed: boolean; readOnly: boolean; outwardPublish: boolean } {
  if (!policy) return { allowed: true, readOnly, outwardPublish: false };
  const outwardPublish = policy.outward(tool);
  return {
    allowed: !policy.revoked && policy.declared.has(tool),
    readOnly: readOnly && !outwardPublish && policy.readOnly.has(tool),
    outwardPublish,
  };
}
