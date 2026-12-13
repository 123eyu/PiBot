import {
  chmod,
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { transform } from "esbuild";
import { copyMinimalBuiltin } from "../../../tools/dev/builtin-minimal.ts";
import { inspectRunnerRtc } from "../../runner/scripts/rtc-prebuilt.ts";
import { packageCommand } from "../../runner/scripts/sea/command.ts";
import { nodeRuntime } from "../../runner/scripts/sea/node-runtime.ts";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const output = join(repo, "dist", "resident");
const { values } = parseArgs({
  options: { arch: { type: "string" }, all: { type: "boolean" } },
  args: process.argv.slice(2).filter((arg) => arg !== "--"),
});
const arch = values.arch ?? process.arch;
if (!values.all && arch !== "x64" && arch !== "arm64")
  throw new Error("Unsupported resident architecture");
const version = JSON.parse(await readFile(join(repo, "package.json"), "utf8")).version as string;
const nodeVersion = (await readFile(join(repo, ".nvmrc"), "utf8")).trim().replace(/^v/, "");

async function prepareSources(directory: string) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "node_modules" && entry.name !== ".cache") await prepareSources(path);
    } else if (entry.isFile() && /\.ts$/.test(entry.name) && !entry.name.endsWith(".d.ts")) {
      // Keep source layout and extensions: child entry points, migrations, prompt assets and
      // declarative plugins resolve resource URLs relative to their original modules.
      // Transform parameter properties and other non-erasable TS before plain Node launches them.
      const result = await transform(await readFile(path, "utf8"), {
        loader: "ts",
        format: "esm",
        target: "node26",
        sourcefile: entry.name,
      });
      await writeFile(path, result.code);
    }
  }
}

async function packageTarget(targetArch: "x64" | "arm64") {
  const target = { platform: "linux" as const, arch: targetArch };
  const temporary = await mkdtemp(join(tmpdir(), "pibot-resident-"));
  const directory = join(output, `linux-${targetArch}`);
  const tarball = join(output, `PiBot-Resident-${version}-linux-${targetArch}.tar.gz`);
  await rm(directory, { recursive: true, force: true });
  await rm(tarball, { force: true });
  try {
    const deployed = join(temporary, "deploy");
    await packageCommand(
      "pnpm",
      [
        "--filter",
        "@pibot/cli",
        "deploy",
        deployed,
        "--prod",
        "--node-linker=hoisted",
        "--os=linux",
        `--cpu=${targetArch}`,
      ],
      repo,
    );
    if ((await inspectRunnerRtc(deployed, target)).status !== "supported")
      throw new Error("resident_rtc_prebuilt_missing");
    await nodeRuntime(target, temporary, nodeVersion);
    await mkdir(join(directory, "apps"), { recursive: true });
    await mkdir(join(directory, "packages"), { recursive: true });
    await mkdir(join(directory, "sdk"), { recursive: true });
    await cp(join(temporary, "runtime"), join(directory, "runtime"), { recursive: true });
    // Move first-party modules outside node_modules so Node can load TS entry points.
    // Keep their dependency resolution through the same hoisted production dependency tree.
    await cp(join(deployed, "node_modules"), join(directory, "node_modules"), {
      recursive: true,
      dereference: true,
    });
    const scope = join(directory, "node_modules", "@pibot");
    for (const name of await readdir(scope)) {
      const source = join(scope, name);
      const destination =
        name === "plugin-sdk" ? join(directory, "sdk", name) : join(directory, "packages", name);
      await rename(source, destination);
      // plugin-sdk's "files" list is for its npm release (built dist only), so deploy left out
      // the TypeScript sources this package runs from.
      if (name === "plugin-sdk")
        await cp(join(repo, "sdk", "plugin-sdk", "src"), join(destination, "src"), {
          recursive: true,
        });
      await symlink(relative(scope, destination), source);
      await prepareSources(destination);
    }
    const cli = join(directory, "apps", "cli");
    await mkdir(cli);
    await cp(join(deployed, "src"), join(cli, "src"), { recursive: true });
    await cp(join(deployed, "package.json"), join(cli, "package.json"));
    await cp(join(repo, "apps", "cli", "systemd"), join(cli, "systemd"), { recursive: true });
    await prepareSources(cli);
    // Public built-in plugins only; their sole runtime dependency is plugin-sdk.
    for (const name of ["calendar", "contacts", "douyin", "image-inspiration", "media-desk"]) {
      const source = join(repo, "apps", "plugins", name);
      const destination = join(directory, "apps", "plugins", name);
      await mkdir(destination, { recursive: true });
      for (const entry of await readdir(source)) {
        if (
          ![
            "package.json",
            "pibot.json",
            ".claude-plugin",
            ".mcp.json",
            "skills",
            "server",
            "data",
            "LICENSE",
            "NOTICE",
          ].includes(entry)
        )
          continue;
        await cp(join(source, entry), join(destination, entry), { recursive: true });
      }
      await prepareSources(destination);
    }
    copyMinimalBuiltin(
      join(repo, "packages", "teams", "builtin"),
      join(directory, "packages", "teams", "builtin"),
    );
    await writeFile(
      join(directory, "package.json"),
      `${JSON.stringify({ name: "pibot-resident", type: "module", version })}\n`,
    );
    for (const file of ["LICENSE", "NOTICE", "THIRD_PARTY_NOTICES"])
      await cp(join(repo, file), join(directory, file));
    await writeFile(
      join(cli, "main.mjs"),
      'import { main } from "./src/main.ts";\nprocess.exitCode = await main(process.argv.slice(2));\n',
    );
    await writeFile(
      join(directory, "pibot"),
      '#!/bin/sh\nset -eu\nbase=$(dirname "$(readlink -f "$0")")\nexec "$base/runtime/node" "$base/apps/cli/main.mjs" "$@"\n',
    );
    await chmod(join(directory, "pibot"), 0o755);
    // macOS tar stores extended attributes that GNU tar on the target warns about per file.
    const macOnly = process.platform === "darwin" ? ["--no-mac-metadata", "--no-xattrs"] : [];
    await packageCommand("tar", [...macOnly, "-czf", tarball, "-C", output, `linux-${targetArch}`]);
    process.stdout.write(`resident package: linux-${targetArch}\n`);
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    await rm(tarball, { force: true });
    throw error;
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
for (const targetArch of values.all ? (["x64", "arm64"] as const) : [arch as "x64" | "arm64"])
  await packageTarget(targetArch);
