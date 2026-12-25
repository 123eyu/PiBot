import {
  accessAllows,
  type ConnectionAvailability,
  type ConnectionTarget,
  IdSchema,
} from "@pibot/plugins-contract/full";
import { connectionConfirmation } from "@pibot/policy";
import type { ConnectorsRepo, PluginsRepo } from "../../store/index.ts";
import { isManagedNotionRead } from "../../store/notion-tools.ts";
import type { PluginRegistry } from "../apps/registry.ts";
import { type CatalogToolPolicy, narrowTool } from "../catalog/policy.ts";

/** This projection explains state; dispatch still revalidates credentials, policy and versions. */
export function connectionAvailability(
  deps: {
    connectors: ConnectorsRepo;
    plugins: PluginsRepo;
    registry: PluginRegistry;
    platform: string;
    displayRedact?: (value: string) => string;
    catalogPolicy?(installationId: string): CatalogToolPolicy | undefined;
  },
  target: ConnectionTarget,
  connection: string,
  tool?: string,
  knowledgeWrite = false,
): ConnectionAvailability {
  const app = deps.registry
    .list(deps.platform as NodeJS.Platform)
    .find(
      (entry) =>
        entry.id === connection ||
        entry.name.zh === connection ||
        entry.name.en.toLowerCase() === connection.toLowerCase(),
    );
  const reference = IdSchema.safeParse(connection);
  const connector = reference.success
    ? deps.connectors.get(reference.data)
    : app
      ? deps.connectors.forApp(app.id)[0]
      : undefined;
  const result: ConnectionAvailability = {
    connection: connector?.id ?? app?.id ?? "unknown",
    ...(connector
      ? { connectorId: connector.id, confirmationMode: connector.confirmationMode }
      : {}),
    // Imported display text never becomes trusted model instructions.
    name:
      app?.name ??
      (connector
        ? {
            zh: (deps.displayRedact?.(connector.name) ?? connector.name).slice(0, 200),
            en: (deps.displayRedact?.(connector.name) ?? connector.name).slice(0, 200),
          }
        : { zh: "未知连接", en: "Unknown connection" }),
    ...(app ? { trustedName: app.name } : {}),
    reason: "not_connected",
  };
  if (!connector) {
    if (app?.supported === false) result.reason = "platform_unsupported";
    return result;
  }
  const installation = deps.plugins.get(connector.pluginInstallationId);
  const builtin = deps.registry
    .fromInstallation(installation)
    ?.card(deps.platform as NodeJS.Platform);
  if (builtin) {
    result.name = builtin.name;
    result.trustedName = builtin.name;
  }
  const server = deps.connectors.configuration(connector.id);
  const effective = server ? deps.registry.effectiveServer(installation, server) : undefined;
  if (effective?.auth.kind === "plugin") result.signIn = true;
  if (installation?.status !== "installed" || connector.status === "needs_setup") return result;
  if (connector.status === "needs_auth") result.reason = "needs_auth";
  else if (connector.status === "error") result.reason = "error";
  else if (builtin?.supported === false) result.reason = "platform_unsupported";
  else if (
    !connector.enabled ||
    !installation.enabled ||
    deps.catalogPolicy?.(installation.id)?.revoked
  )
    result.reason = "disabled";
  else if (!["ready", "idle"].includes(connector.status)) result.reason = "not_connected";
  else if (
    !accessAllows(
      deps.connectors.access(connector.id),
      target.kind === "bot" ? target.id : "",
      target.kind === "group" ? target.id : undefined,
    )
  )
    result.reason = "no_access";
  else {
    const row = tool
      ? (deps.connectors.tool(connector.id, connector.catalogVersion, tool) ??
        deps.connectors.toolByCapability(connector.id, connector.catalogVersion, tool))
      : undefined;
    const writable = row
      ? deps.connectors.managedKnowledgeWriteAllowed(
          connector,
          knowledgeWrite ? row.tool : undefined,
        )
      : undefined;
    const catalog = row
      ? narrowTool(deps.catalogPolicy?.(installation.id), row.tool, true)
      : undefined;
    const readOnly =
      row?.readOnly === true &&
      catalog?.readOnly !== false &&
      (writable !== undefined
        ? isManagedNotionRead(row.tool)
        : !builtin || deps.registry.toolPolicy(installation.pluginId, row.tool).readOnly);
    // A guessed tool name that the connection does not have is not "disabled": saying so made a
    // Bot give up on GitHub instead of looking the real tool up (owner's Mac, 2026-11-01).
    result.reason =
      tool && !row
        ? "unknown_tool"
        : tool && (!row?.enabled || catalog?.allowed === false)
          ? "tool_disabled"
          : tool &&
              ((!readOnly && writable === false) ||
                connectionConfirmation(connector.confirmationMode, !readOnly) === "blocked")
            ? "read_only_mode"
            : "available";
  }
  return result;
}

type Named = { name: string; pluginInstallationId: string };

/** The connection keeps only one name; the package has it in both languages. */
function bothNames(deps: { plugins: PluginsRepo }, item: Named) {
  try {
    return deps.plugins.manifest(item.pluginInstallationId)?.name;
  } catch {
    // One damaged package must not hide the connections beside it; its own name still counts.
    return undefined;
  }
}

function namesOf(deps: { plugins: PluginsRepo }, item: Named): string[] {
  const both = bothNames(deps, item);
  return [item.name, both?.zh, both?.en].flatMap((name) => name?.trim().toLowerCase() || []);
}

/**
 * What a Bot asks about when it names a connection in its own words. An imported connection is known
 * to the Bot only by the name its owner sees; hearing "unknown" for one that worked, it kept asking.
 * Only the explanation of a connection may use this: elsewhere a name such as "calendar" means the
 * built-in app, and an import of that name must not answer for it.
 */
export function namedConnection(
  deps: Parameters<typeof connectionAvailability>[0],
  target: ConnectionTarget,
  connection: string,
  tool?: string,
): {
  availability: ConnectionAvailability;
  /** For a name that fits no single connection: the similar ones, or else all this Bot may use. */
  choices?: {
    similar: boolean;
    connections: { connection: string; name: string; reason: ConnectionAvailability["reason"] }[];
  };
} {
  const asked = connection.trim();
  const wanted = asked.toLowerCase();
  let availability = connectionAvailability(deps, target, asked, tool);
  const exact =
    IdSchema.safeParse(asked).success ||
    (availability.connectorId !== undefined &&
      deps.registry.list(deps.platform as NodeJS.Platform).some((entry) => entry.id === asked));
  if (!exact) {
    const named = deps.connectors
      .list({ builtin: false, limit: 100 })
      .items.filter((item) => namesOf(deps, item).includes(wanted));
    // Two connections of one name: the Bot must say which, so neither is taken here.
    if (named.length + (availability.connectorId ? 1 : 0) > 1)
      availability = {
        connection: "unknown",
        name: { zh: "未知连接", en: "Unknown connection" },
        reason: "not_connected",
      };
    else if (named[0]) availability = connectionAvailability(deps, target, named[0].id, tool);
  }
  if (availability.connection !== "unknown") return { availability };
  const all = deps.connectors.list({ limit: 100 }).items.map((item) => {
    const zh = bothNames(deps, item)?.zh;
    const name = zh && zh !== item.name ? `${zh} / ${item.name}` : item.name;
    return {
      names: namesOf(deps, item),
      given: accessAllows(
        deps.connectors.access(item.id),
        target.kind === "bot" ? target.id : "",
        target.kind === "group" ? target.id : undefined,
      ),
      choice: {
        connection: item.id,
        name: (deps.displayRedact?.(name) ?? name).slice(0, 200),
        reason: connectionAvailability(deps, target, item.id).reason,
      },
    };
  });
  const similar = all.filter(
    ({ names }) =>
      wanted.length > 1 &&
      names.some((name) => name.length > 1 && (name.includes(wanted) || wanted.includes(name))),
  );
  // A wrong name must not hand the Bot the names of everything it was not given.
  const usable = all.filter(({ given }) => given);
  return {
    availability,
    choices: {
      similar: similar.length > 0,
      connections: (similar.length ? similar : usable).slice(0, 20).map(({ choice }) => choice),
    },
  };
}
