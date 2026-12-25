import { createHash } from "node:crypto";

// Shared by the app (install, update consent) and tools/dev/connector-catalog (publish checks),
// so it imports nothing but Node: the shapes below are the contract's, structurally.
interface PermissionsShape {
  networkDomains: readonly string[];
  credentials: readonly { key: string; secret: boolean; optional?: boolean | undefined }[];
  readTools: readonly string[];
  writeTools: readonly string[];
  outwardTools: readonly string[];
  localCode: boolean;
  dataLeavesDevice: { zh: string; en: string };
}
interface CatalogItemShape {
  applicationId: string;
  platforms: readonly string[];
  permissions: PermissionsShape;
}

const sorted = (values: readonly string[]) => [...new Set(values)].sort();
const sameSet = (a: readonly string[], b: readonly string[]) =>
  JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));

/** The app reads a bare host as ports 80 and 443, so both spellings are the same permission. */
const sites = (values: readonly string[]) => values.map((site) => site.replace(/:(?:80|443)$/, ""));

/** The digest a person consents to: every permission, in a canonical order. */
export function permissionsDigest(permissions: PermissionsShape) {
  const canonical = {
    networkDomains: sorted(sites(permissions.networkDomains)),
    credentials: [...permissions.credentials]
      .map(({ key, secret }) => ({ key, secret }))
      .sort((a, b) => a.key.localeCompare(b.key)),
    readTools: sorted(permissions.readTools),
    writeTools: sorted(permissions.writeTools),
    outwardTools: sorted(permissions.outwardTools),
    localCode: permissions.localCode,
    dataLeavesDevice: permissions.dataLeavesDevice,
  };
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

/** What an update adds that the installed version could not do; these need fresh consent. */
export function permissionChanges(from: PermissionsShape, to: PermissionsShape) {
  const added = (next: readonly string[], before: readonly string[]) =>
    sorted(next).filter((item) => !before.includes(item));
  return {
    addedDomains: added(sites(to.networkDomains), sites(from.networkDomains)),
    addedCredentials: added(
      to.credentials.map((item) => item.key),
      from.credentials.map((item) => item.key),
    ),
    addedWriteTools: added(to.writeTools, from.writeTools),
    addedOutwardTools: added(to.outwardTools, from.outwardTools),
  };
}

/**
 * The package must be what the entry says: the same application, exactly the declared network
 * domains, and exactly the declared settings (secret ones marked sensitive). Tools are known only
 * once the server runs; the recorded policy refuses any tool the entry does not declare.
 */
export function packageMatches(
  files: ReadonlyMap<string, Buffer>,
  item: CatalogItemShape,
): boolean {
  const json = (path: string) => {
    const data = files.get(path);
    if (!data) return undefined;
    try {
      const value: unknown = JSON.parse(data.toString("utf8"));
      return value && typeof value === "object" ? (value as Record<string, unknown>) : undefined;
    } catch {
      return undefined;
    }
  };
  const application = json("pibot.json");
  const plugin = json(".claude-plugin/plugin.json");
  if (!application || !plugin) return false;
  const server = (application.server ?? {}) as { networkDomains?: unknown; env?: unknown };
  const card = (application.card ?? {}) as { platforms?: unknown };
  const domains = Array.isArray(server.networkDomains) ? server.networkDomains.map(String) : [];
  const platforms = Array.isArray(card.platforms) ? card.platforms.map(String) : [];
  const env = Object.values((server.env ?? {}) as Record<string, unknown>).flatMap((value) => {
    const match = /^\$\{user_config\.([A-Z][A-Z0-9_]{0,63})\}$/.exec(String(value));
    return match?.[1] ? [match[1]] : [];
  });
  const config = (plugin.userConfig ?? {}) as Record<
    string,
    { sensitive?: unknown; required?: unknown }
  >;
  const credentials = item.permissions.credentials;
  return !(
    application.format !== "pibot-application" ||
    application.id !== item.applicationId ||
    plugin.name !== item.applicationId ||
    !sameSet(sites(domains), sites(item.permissions.networkDomains)) ||
    !item.platforms.every((platform) => platforms.includes(platform)) ||
    !sameSet(
      env,
      credentials.map((field) => field.key),
    ) ||
    !sameSet(
      Object.keys(config),
      credentials.map((field) => field.key),
    ) ||
    credentials.some(
      (field) =>
        (config[field.key]?.sensitive === true) !== field.secret ||
        // Left out of the install, so the package must not insist on it either.
        (field.optional && config[field.key]?.required === true),
    )
  );
}
