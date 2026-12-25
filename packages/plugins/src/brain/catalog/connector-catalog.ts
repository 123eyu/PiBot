import { createHash, createPublicKey, randomUUID, verify } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { readZip, ZipError } from "@pibot/brain/kit";
import {
  type ConnectorCatalog,
  type ConnectorCatalogEntry,
  type ConnectorCatalogItem,
  ConnectorCatalogItemSchema,
  ConnectorCatalogPolicySchema,
  ConnectorCatalogSchema,
  type ConnectorCatalogState,
  ConnectorPermissionsSchema,
  type ConnectorWithdrawals,
  ConnectorWithdrawalsSchema,
  RpcError,
  RpcErrorCodes,
} from "@pibot/plugins-contract/full";
import { z } from "zod";
import { packageMatches, permissionChanges, permissionsDigest } from "./package-check.ts";
import {
  type CatalogToolPolicy,
  catalogToolPolicy,
  type ToolsStartingOff,
  toolsStartingOff,
} from "./policy.ts";

/**
 * The signed connector library, on its own host so publishing a package never redeploys the site.
 * Requests carry no cookie, account or device identifier; only the app's own fetch.
 */
export const CONNECTOR_CATALOG_URL = "https://connectors.pibot.space/v1/";
const CATALOG_MAX_BYTES = 2 * 1024 * 1024;
const SIGNATURE_MAX_BYTES = 1024;
const ARCHIVE_MAX_BYTES = 32 * 1024 * 1024;
const PACKAGE_MAX_FILES = 200;
const TIMEOUT_MS = 30_000;

type Failure = NonNullable<ConnectorCatalogState["error"]>;
class CatalogFailure extends Error {
  constructor(readonly code: Failure) {
    super(code);
  }
}
const fail = (code: string): never => {
  throw new RpcError(RpcErrorCodes.invalidParams, `connector_catalog_${code}`);
};

const StateFileSchema = z.strictObject({
  checkedAt: z.iso.datetime().nullable(),
  error: z.string().nullable(),
});
const Localized = z.strictObject({ zh: z.string().max(2000), en: z.string().max(2000) });
/** What was installed from the library, per installation: the provenance the policy comes from. */
const InstallRecordSchema = z.strictObject({
  id: z.string().max(64),
  version: z.number().int().positive(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  applicationId: z.string().max(64),
  permissions: ConnectorPermissionsSchema,
  policy: ConnectorCatalogPolicySchema,
  installedAt: z.iso.datetime(),
  revoked: Localized.nullable(),
  /** The entry as installed: shows the app when the current catalog has no entry this app can read. */
  item: ConnectorCatalogItemSchema.optional().catch(undefined),
});
type InstallRecord = z.infer<typeof InstallRecordSchema>;
const RecordsFileSchema = z.strictObject({
  format: z.literal(1),
  installs: z.record(z.string().max(100), InstallRecordSchema),
});

/** What the person still has to hear or get back, per withdrawn installation. */
const WithdrawnFileSchema = z.strictObject({
  format: z.literal(1),
  installs: z.record(
    z.string().max(100),
    z.strictObject({ told: z.boolean(), resume: z.boolean() }),
  ),
});
type Withdrawn = z.infer<typeof WithdrawnFileSchema>["installs"][string];

export interface WithdrawnApp {
  name: { zh: string; en: string };
  reason: { zh: string; en: string };
  /** The library already has a version to replace it with. */
  fixed: boolean;
}

/** "0.0.10" > "0.0.9": numeric parts, missing parts are 0; anything unparsable counts as newest. */
function older(version: string, than: string) {
  const parts = (value: string) => value.split(/[.+-]/).slice(0, 3).map(Number);
  const [a, b] = [parts(version), parts(than)];
  if ([...a, ...b].some((n) => !Number.isFinite(n))) return false;
  for (let i = 0; i < 3; i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) < (b[i] ?? 0);
  return false;
}

async function bounded(response: Response, max: number) {
  if (!response.body) throw new CatalogFailure("server");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) {
        await reader.cancel();
        throw new CatalogFailure("too_large");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks);
}

async function atomicWrite(path: string, data: Buffer | string) {
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(temporary, data, { mode: 0o600 });
  await rename(temporary, path);
}

export interface ConnectorCatalogDeps {
  dataDir: string;
  appVersion: string;
  platform: NodeJS.Platform;
  fetch: typeof fetch;
  signal: AbortSignal;
  /** Keys this build trusts; a release build never includes the staging key. */
  publicKeys: readonly string[];
  /** Development builds only. */
  baseUrl?: string;
  /** Installs or updates the verified, unpacked package through the normal import path. */
  install(
    path: string,
    applicationId: string,
    signal: AbortSignal,
    /** Tools that stay off until the person turns them on, unless they already had them. */
    startOff: ToolsStartingOff,
  ): Promise<{ installationId: string; needsSetup: boolean }>;
  /** Stops and turns off an installation whose version was withdrawn; true when it was on. */
  revoke(installationId: string): Promise<boolean>;
  /** Tells the person, once, which apps were stopped. Rejects when it could not be tried. */
  tell(apps: readonly WithdrawnApp[]): Promise<void>;
  /** Whether the installation still exists (the person may have removed it). */
  exists(installationId: string): boolean;
  audit(
    reasonCode: "catalog_checked" | "catalog_installed" | "catalog_revoked",
    target?: string,
  ): void;
}

/**
 * Downloads, verifies and caches the connector library and installs packages from it. A catalog is
 * trusted only with a signature from a key compiled into this build; a package only when its size
 * and SHA-256 match that catalog and its manifest matches the entry's permissions.
 */
export class ConnectorCatalogService {
  private readonly dir: string;
  private queue: Promise<unknown> = Promise.resolve();
  private verified?: ConnectorCatalog | null;
  /** Withdrawals from a newer catalog this app cannot use otherwise. */
  private later: ConnectorWithdrawals | null = null;
  private records = new Map<string, InstallRecord>();
  private policies = new Map<string, CatalogToolPolicy>();
  private withdrawn = new Map<string, Withdrawn>();
  constructor(private readonly deps: ConnectorCatalogDeps) {
    this.dir = join(deps.dataDir, "connector-catalog");
  }
  private get base() {
    return this.deps.baseUrl ?? CONNECTOR_CATALOG_URL;
  }
  /** One check or install at a time; a second caller waits for the first. */
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work, work);
    this.queue = next.catch(() => undefined);
    return next;
  }
  private trusts(data: Buffer, signature: Buffer) {
    return this.deps.publicKeys.some((key) => {
      try {
        return verify(null, data, createPublicKey(key), signature);
      } catch {
        // A malformed key in the list cannot vouch for anything; the others may still.
        return false;
      }
    });
  }
  private async download(path: string, max: number, parent?: AbortSignal) {
    const signal = AbortSignal.any([
      this.deps.signal,
      AbortSignal.timeout(TIMEOUT_MS),
      ...(parent ? [parent] : []),
    ]);
    let response: Response;
    try {
      response = await this.deps.fetch(new URL(path, this.base), {
        signal,
        redirect: "error",
        credentials: "omit",
        cache: "no-store",
      });
    } catch {
      this.deps.signal.throwIfAborted();
      parent?.throwIfAborted();
      throw new CatalogFailure("offline");
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new CatalogFailure("server");
    }
    return bounded(response, max);
  }
  /** A signed file from the cache, re-verified so one edited on disk is not believed. */
  private async signed(name: string): Promise<unknown> {
    try {
      const [data, signature] = await Promise.all([
        readFile(join(this.dir, name)),
        readFile(join(this.dir, `${name}.sig`)),
      ]);
      return this.trusts(data, signature) ? JSON.parse(data.toString("utf8")) : undefined;
    } catch {
      // Never checked, or a damaged cache: the next check replaces it.
      return undefined;
    }
  }
  /** The cached catalog, with every withdrawal this app has seen. */
  private async cached(): Promise<ConnectorCatalog | null> {
    if (this.verified === undefined) {
      const [catalog, later] = await Promise.all([
        this.signed("catalog.json"),
        this.signed("withdrawals.json"),
      ]);
      this.later = ConnectorWithdrawalsSchema.safeParse(later).data ?? null;
      this.verified = ConnectorCatalogSchema.safeParse(catalog).data ?? null;
    }
    return this.verified && this.later
      ? { ...this.verified, revoked: [...this.verified.revoked, ...this.later.revoked] }
      : this.verified;
  }
  private async stateFile() {
    try {
      return StateFileSchema.parse(
        JSON.parse(await readFile(join(this.dir, "state.json"), "utf8")),
      );
    } catch {
      return { checkedAt: null, error: null };
    }
  }
  private setRecords(records: Map<string, InstallRecord>) {
    this.records = records;
    this.policies = new Map(
      [...records].map(([installationId, record]) => [
        installationId,
        catalogToolPolicy(
          record.policy,
          [...record.permissions.readTools, ...record.permissions.writeTools],
          record.revoked !== null,
        ),
      ]),
    );
  }
  private async saveRecords() {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    await atomicWrite(
      join(this.dir, "installed.json"),
      JSON.stringify({ format: 1, installs: Object.fromEntries(this.records) }),
    );
  }
  private async saveWithdrawn() {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    await atomicWrite(
      join(this.dir, "withdrawn.json"),
      JSON.stringify({ format: 1, installs: Object.fromEntries(this.withdrawn) }),
    );
  }
  /** Reads what was installed and applies the cached catalog's withdrawals. Call once at start. */
  async load() {
    try {
      const file = RecordsFileSchema.parse(
        JSON.parse(await readFile(join(this.dir, "installed.json"), "utf8")),
      );
      this.setRecords(new Map(Object.entries(file.installs)));
    } catch {
      // No library installs yet, or an unreadable file: no package gets library rules, which
      // leaves it with the ordinary imported-package policy.
      this.setRecords(new Map());
    }
    try {
      const file = WithdrawnFileSchema.parse(
        JSON.parse(await readFile(join(this.dir, "withdrawn.json"), "utf8")),
      );
      this.withdrawn = new Map(Object.entries(file.installs));
    } catch {
      // Nothing withdrawn yet, or an unreadable file: at worst the person is told again.
      this.withdrawn = new Map();
    }
    await this.enforce();
  }
  /** The narrowing rules for one installation, or none when it did not come from the library. */
  policy(installationId: string): CatalogToolPolicy | undefined {
    return this.policies.get(installationId);
  }
  private revocation(
    from: Pick<ConnectorCatalog, "revoked">,
    id: string,
    version: number,
    sha256: string,
  ) {
    return from.revoked.find(
      (item) => item.sha256 === sha256 || (item.id === id && item.version === version),
    );
  }
  /** Every installed version the catalog withdrew is stopped and turned off, and stays marked. */
  private async enforce() {
    const catalog = await this.cached();
    const withdrawals = catalog ?? this.later;
    if (!withdrawals) return;
    const next = new Map(this.records);
    let changed = false;
    for (const [installationId, record] of this.records) {
      if (!this.deps.exists(installationId)) {
        next.delete(installationId);
        changed = true;
        continue;
      }
      const revoked = this.revocation(withdrawals, record.id, record.version, record.sha256);
      if (!revoked || record.revoked) continue;
      next.set(installationId, { ...record, revoked: revoked.reason });
      changed = true;
    }
    if (changed) {
      this.setRecords(next);
      await this.saveRecords();
    }
    for (const [installationId, record] of this.records)
      if (record.revoked) {
        const on = await this.deps.revoke(installationId);
        if (changed) this.deps.audit("catalog_revoked", `${record.id}@${record.version}`);
        const before = this.withdrawn.get(installationId);
        // Kept from the first stop: later checks find the app already off.
        if (before && (before.resume || !on)) continue;
        this.withdrawn.set(installationId, { told: before?.told ?? false, resume: on });
        await this.saveWithdrawn();
      }
    const gone = [...this.withdrawn.keys()].filter((id) => !this.records.get(id)?.revoked);
    for (const id of gone) this.withdrawn.delete(id);
    if (gone.length) await this.saveWithdrawn();
  }
  /** The version that replaces a withdrawn one, if this computer can run it. */
  private replacement(catalog: ConnectorCatalog, record: InstallRecord) {
    const item = record.revoked ? this.best(catalog, record.id) : undefined;
    return item &&
      item.version > record.version &&
      item.platforms.includes(this.deps.platform as "darwin") &&
      !(item.minApp && older(this.deps.appVersion, item.minApp))
      ? item
      : undefined;
  }
  /** Says once which apps were stopped and why; afterwards only the app itself still shows it. */
  tellWithdrawn(): Promise<void> {
    return this.serial(async () => {
      const catalog = await this.cached();
      const news = [...this.withdrawn].flatMap(([installationId, item]) => {
        const record = this.records.get(installationId);
        return !item.told && record?.revoked && this.deps.exists(installationId)
          ? [{ installationId, record, reason: record.revoked }]
          : [];
      });
      if (!news.length) return;
      await this.deps.tell(
        news.map(({ record, reason }) => ({
          name: catalog?.entries.find((entry) => entry.id === record.id)?.name ??
            record.item?.name ?? { zh: record.id, en: record.id },
          reason,
          fixed: !!catalog && !!this.replacement(catalog, record),
        })),
      );
      for (const { installationId } of news) {
        const item = this.withdrawn.get(installationId);
        if (item) this.withdrawn.set(installationId, { ...item, told: true });
      }
      await this.saveWithdrawn();
    });
  }
  private best(catalog: ConnectorCatalog, id: string) {
    const candidates = catalog.entries
      .filter(
        (item) => item.id === id && !this.revocation(catalog, item.id, item.version, item.sha256),
      )
      .sort((a, b) => b.version - a.version);
    return (
      candidates.find(
        (item) =>
          item.platforms.includes(this.deps.platform as "darwin") &&
          !(item.minApp && older(this.deps.appVersion, item.minApp)),
      ) ?? candidates[0]
    );
  }
  async state(): Promise<ConnectorCatalogState> {
    const [catalog, file] = await Promise.all([this.cached(), this.stateFile()]);
    const error = (
      ["offline", "server", "signature", "format", "too_large", "app_too_old", "older"] as const
    ).find((code) => code === file.error);
    const entries: ConnectorCatalogEntry[] = [];
    if (catalog)
      for (const id of new Set([
        ...catalog.entries.map((item) => item.id),
        ...[...this.records.values()].map((record) => record.id),
      ])) {
        const item = this.best(catalog, id);
        const installed = [...this.records].find(
          ([installationId, record]) => record.id === id && this.deps.exists(installationId),
        );
        if (!item && !installed) continue;
        const shown: ConnectorCatalogItem | undefined =
          item ?? catalog.entries.find((entry) => entry.id === id) ?? installed?.[1].item;
        if (!shown) continue;
        const record = installed?.[1];
        const unavailable = !shown.platforms.includes(this.deps.platform as "darwin")
          ? "unsupported"
          : shown.minApp && older(this.deps.appVersion, shown.minApp)
            ? "app_too_old"
            : undefined;
        const state: ConnectorCatalogEntry["state"] = record?.revoked
          ? "revoked"
          : record && record.version >= shown.version
            ? "installed"
            : (unavailable ?? (record ? "update" : "available"));
        entries.push({
          id,
          version: shown.version,
          name: shown.name,
          description: shown.description,
          category: shown.policy.category ?? "documents",
          platforms: shown.platforms,
          documentationUrl: shown.documentationUrl ?? null,
          bytes: shown.bytes,
          permissions: shown.permissions,
          toolDescriptions: shown.policy.toolDescriptions ?? {},
          guide: shown.guide ?? null,
          family: shown.family ?? null,
          consent: permissionsDigest(shown.permissions),
          state,
          installedVersion: record?.version ?? null,
          installationId: installed?.[0] ?? null,
          changes:
            record && shown.version > record.version
              ? permissionChanges(record.permissions, shown.permissions)
              : null,
          revokedReason: record?.revoked ?? null,
          fix:
            installed && record && this.replacement(catalog, record)
              ? {
                  resume: this.withdrawn.get(installed[0])?.resume ?? false,
                  needsConsent:
                    permissionsDigest(shown.permissions) !== permissionsDigest(record.permissions),
                }
              : null,
        });
      }
    return {
      status: !this.deps.publicKeys.length
        ? "untrusted"
        : error
          ? "unavailable"
          : catalog
            ? "ready"
            : "never",
      checkedAt: file.checkedAt,
      error: error ?? null,
      entries,
    };
  }
  check(): Promise<ConnectorCatalogState> {
    return this.serial(async () => {
      // Without a trusted key nothing could be verified, so nothing is downloaded either.
      if (!this.deps.publicKeys.length) return this.state();
      const error = await this.refresh();
      await this.settle(error);
      return this.state();
    });
  }
  /** Whether an app from the library is installed, so withdrawals matter on this computer. */
  hasInstalled(): boolean {
    return (
      this.deps.publicKeys.length > 0 &&
      [...this.records.keys()].some((installationId) => this.deps.exists(installationId))
    );
  }
  /** The same check without anyone asking: a failure leaves everything, messages too, as it was. */
  checkQuietly(): Promise<void> {
    return this.serial(async () => {
      if (!this.hasInstalled()) return;
      if ((await this.refresh()) === null) await this.settle(null);
    });
  }
  /** Replaces the cached catalog with the host's, if it is genuine and not an older one. */
  private async refresh(): Promise<Failure | null> {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    try {
      const [data, signature] = await Promise.all([
        this.download("catalog.json", CATALOG_MAX_BYTES),
        this.download("catalog.json.sig", SIGNATURE_MAX_BYTES),
      ]);
      if (!this.trusts(data, signature)) throw new CatalogFailure("signature");
      let content: unknown;
      try {
        content = JSON.parse(data.toString("utf8"));
      } catch {
        throw new CatalogFailure("format");
      }
      const withdrawals = ConnectorWithdrawalsSchema.safeParse(content);
      if (!withdrawals.success) throw new CatalogFailure("format");
      // An old catalog is still correctly signed, and would bring withdrawn packages back.
      const seen = await this.cached();
      const issued = Date.parse(withdrawals.data.generatedAt);
      if ([seen, this.later].some((item) => item && issued < Date.parse(item.generatedAt)))
        throw new CatalogFailure("older");
      const parsed = ConnectorCatalogSchema.safeParse(content);
      const unusable = !parsed.success
        ? "format"
        : older(this.deps.appVersion, parsed.data.minApp)
          ? "app_too_old"
          : undefined;
      if (!parsed.success || unusable) {
        // The packages in it are for newer apps; what it withdraws must stop here all the same.
        await atomicWrite(join(this.dir, "withdrawals.json"), data);
        await atomicWrite(join(this.dir, "withdrawals.json.sig"), signature);
        this.later = withdrawals.data;
        await this.enforce();
        throw new CatalogFailure(unusable ?? "format");
      }
      await atomicWrite(join(this.dir, "catalog.json"), data);
      await atomicWrite(join(this.dir, "catalog.json.sig"), signature);
      this.verified = parsed.data;
      // This catalog is at least as new, so it holds every withdrawal kept aside before.
      this.later = null;
      await rm(join(this.dir, "withdrawals.json"), { force: true });
    } catch (caught) {
      if (!(caught instanceof CatalogFailure)) throw caught;
      // The previous verified catalog stays usable; the state says why the refresh failed.
      return caught.code;
    }
    return null;
  }
  /** Records a check and applies withdrawals. */
  private async settle(error: Failure | null) {
    await atomicWrite(
      join(this.dir, "state.json"),
      JSON.stringify({ checkedAt: new Date().toISOString(), error }),
    );
    // Withdrawals apply on every check, from the newest catalogs this app could verify.
    await this.enforce();
    this.deps.audit("catalog_checked", error ?? "ok");
  }
  install(
    input: { id: string; version: number; consent: string; off?: readonly string[] },
    signal: AbortSignal,
  ) {
    return this.serial(async () => {
      const catalog = await this.cached();
      if (!catalog) return fail("unavailable");
      const item = catalog.entries.find(
        (entry) => entry.id === input.id && entry.version === input.version,
      );
      if (!item) return fail("unknown");
      if (this.revocation(catalog, item.id, item.version, item.sha256)) fail("revoked");
      if (!item.platforms.includes(this.deps.platform as "darwin")) fail("unsupported");
      if (item.minApp && older(this.deps.appVersion, item.minApp)) fail("app_too_old");
      // The person agreed to exactly these permissions; anything else needs a fresh look.
      if (input.consent !== permissionsDigest(item.permissions)) fail("consent_changed");
      const declared = [...item.permissions.readTools, ...item.permissions.writeTools];
      if (input.off?.some((tool) => !declared.includes(tool))) fail("unknown");
      let data: Buffer;
      try {
        data = await this.download(item.archive, Math.min(item.bytes, ARCHIVE_MAX_BYTES), signal);
      } catch (caught) {
        if (caught instanceof CatalogFailure) return fail(caught.code);
        throw caught;
      }
      if (
        data.length !== item.bytes ||
        createHash("sha256").update(data).digest("hex") !== item.sha256
      )
        fail("archive_mismatch");
      let entries: { path: string; data: Buffer }[];
      try {
        entries = readZip(data, {
          maxTotal: ARCHIVE_MAX_BYTES * 4,
          maxFiles: PACKAGE_MAX_FILES,
          maxFile: ARCHIVE_MAX_BYTES * 4,
          skip: (path) =>
            path.split("/").some((part) => part === "__MACOSX" || part === ".DS_Store"),
        });
      } catch (caught) {
        if (caught instanceof ZipError) return fail("archive_mismatch");
        throw caught;
      }
      const files = new Map<string, Buffer>();
      for (const entry of entries) {
        if (
          files.has(entry.path) ||
          [...files.keys()].some((name) => name.toLowerCase() === entry.path.toLowerCase())
        )
          fail("archive_mismatch");
        files.set(entry.path, entry.data);
      }
      if (!packageMatches(files, item)) fail("package_mismatch");
      signal.throwIfAborted();
      // Unpacked privately, handed to the normal import path, then removed: the import copies it.
      const packages = join(this.dir, "packages");
      await mkdir(packages, { recursive: true, mode: 0o700 });
      const folder = join(packages, `${item.id}.v${item.version}-${randomUUID()}`);
      await mkdir(folder, { mode: 0o700 });
      try {
        for (const [path, content] of files) {
          const target = join(folder, ...path.split("/"));
          await mkdir(dirname(target), { recursive: true, mode: 0o700 });
          const handle = await open(
            target,
            constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
            0o600,
          );
          try {
            await handle.writeFile(content);
          } finally {
            await handle.close();
          }
        }
        const installed = [...this.records].find(
          ([installationId, record]) => record.id === item.id && this.deps.exists(installationId),
        )?.[1];
        const startOff = toolsStartingOff(
          item,
          installed && {
            permissions: installed.permissions,
            ...(installed.item?.family ? { family: installed.item.family } : {}),
          },
        );
        const result = await this.deps.install(folder, item.applicationId, signal, {
          ...startOff,
          tools: [...new Set([...startOff.tools, ...(input.off ?? [])])],
        });
        const next = new Map(this.records);
        for (const [installationId, record] of next)
          if (record.id === item.id && installationId !== result.installationId)
            next.delete(installationId);
        next.set(result.installationId, {
          id: item.id,
          version: item.version,
          sha256: item.sha256,
          applicationId: item.applicationId,
          permissions: item.permissions,
          policy: item.policy,
          installedAt: new Date().toISOString(),
          revoked: null,
          item,
        });
        this.setRecords(next);
        await this.saveRecords();
        if (this.withdrawn.delete(result.installationId)) await this.saveWithdrawn();
        this.deps.audit("catalog_installed", `${item.id}@${item.version}`);
        return { ...result, version: item.version };
      } finally {
        await rm(folder, { recursive: true, force: true });
      }
    });
  }
}
