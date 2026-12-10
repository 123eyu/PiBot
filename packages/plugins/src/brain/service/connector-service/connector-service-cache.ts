// On-demand stdio tool-catalog cache key and startup validation.
// Keyed by plugin id, effective plugin version, installation digest and server
// configuration so updates or config changes invalidate the cached tool list.
import { connectorDigest } from "@pibot/brain/kit";
import type { Connector, ConnectorServer, PluginInstallation } from "@pibot/plugins-contract/full";
import type { ConnectorServiceOperations } from "../connector-service.ts";

function buildStdioCacheKey(
  installation: PluginInstallation,
  connector: Connector,
  effectiveServer: Extract<ConnectorServer, { transport: "stdio" }>,
  definitionVersion?: string,
): string {
  // Omit startupTimeoutSec: changing how long Pi Bot waits for startup cannot change server tools.
  return connectorDigest({
    pluginId: installation.pluginId,
    version: definitionVersion ?? installation.version,
    installationDigest: installation.digest,
    serverId: connector.serverId,
    server: {
      id: effectiveServer.id,
      transport: effectiveServer.transport,
      command: effectiveServer.command,
      args: effectiveServer.args,
      cwd: effectiveServer.cwd ?? null,
      env: effectiveServer.env,
      auth: effectiveServer.auth,
      networkDomains: effectiveServer.networkDomains,
    },
    outsideSandbox: connector.outsideSandbox,
  });
}

/** Returns the tool-catalog cache key for a stdio connector, or undefined for non-stdio. */
export function stdioToolCatalogCacheKey(
  ops: ConnectorServiceOperations,
  connectorId: string,
): string | undefined {
  const connector = ops.deps.connectors.get(connectorId);
  if (!connector) return undefined;
  const installation = ops.deps.plugins.get(connector.pluginInstallationId);
  if (!installation) return undefined;
  const stored = ops.deps.connectors.configuration(connectorId);
  if (!stored) return undefined;
  const effective = ops.registry.effectiveServer(installation, stored);
  if (effective.transport !== "stdio") return undefined;
  const definition = ops.registry.fromInstallation(installation);
  return buildStdioCacheKey(installation, connector, effective, definition?.version);
}

/**
 * Checks whether an enabled stdio connector already has a trustworthy cached tool catalog
 * for its current plugin version and configuration, so startup can leave its process stopped.
 */
export function hasValidStdioToolCache(
  ops: ConnectorServiceOperations,
  connector: Connector,
): boolean {
  const installation = ops.deps.plugins.get(connector.pluginInstallationId);
  if (!installation) return false;
  const stored = ops.deps.connectors.configuration(connector.id);
  if (!stored) return false;
  const effective = ops.registry.effectiveServer(installation, stored);
  if (effective.transport !== "stdio") return false;
  const definition = ops.registry.fromInstallation(installation);
  const cacheKey = buildStdioCacheKey(installation, connector, effective, definition?.version);
  const cached = ops.deps.connectors.toolCatalogCache(connector.id);
  if (cached) {
    if (cached.key !== cacheKey || cached.catalogVersion !== connector.catalogVersion) return false;
    return (
      cached.toolCount === 0 ||
      ops.deps.connectors.catalogToolCount(connector.id, connector.catalogVersion) > 0
    );
  }
  // Pre-cache databases already hold the last successful `tools/list` in `connector_tools`.
  // Adopt it once when the plugin version still matches so upgrading never spawns idle servers.
  if (connector.catalogVersion <= 0) return false;
  if (
    installation.sourceKind === "builtin" &&
    (!definition || installation.version !== definition.version)
  )
    return false;
  const toolCount = ops.deps.connectors.catalogToolCount(connector.id, connector.catalogVersion);
  if (toolCount <= 0) return false;
  ops.deps.connectors.writeToolCatalogCache(connector.id, {
    key: cacheKey,
    catalogVersion: connector.catalogVersion,
    toolCount,
    cachedAt: connector.updatedAt,
  });
  return true;
}
