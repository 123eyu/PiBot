// Linux only: the sandbox protects editor and shell config names that do not exist yet by putting
// an empty device there. Git sees those as new files, and `git add -A` fails on the first one.
import { lstat, readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";

/** The names sandbox-runtime masks in the working directory when they are missing. */
const MASKED = [
  ".gitconfig",
  ".gitmodules",
  ".bashrc",
  ".bash_profile",
  ".zshrc",
  ".zprofile",
  ".profile",
  ".ripgreprc",
  ".mcp.json",
  ".vscode",
  ".idea",
  ".claude/commands",
  ".claude/agents",
] as const;

const exists = (path: string) =>
  lstat(path).then(
    () => true,
    (error: NodeJS.ErrnoException) => error.code !== "ENOENT" && error.code !== "ENOTDIR",
  );

async function repositoryRoot(cwd: string) {
  let current = cwd;
  for (let depth = 0; depth < 64; depth++) {
    if (await exists(join(current, ".git"))) return current;
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  // `git init` in this command would make the working directory the root.
  return cwd;
}

const escapePattern = (path: string) => path.replace(/[\\*?[\]!# ]/g, "\\$&");

/**
 * Tells Git inside the sandbox to ignore the placeholders, through a system-level config of this
 * run: the repository, the user's files and the Bot's own Git settings are left alone. Only names
 * missing now are listed, so a real `.vscode` is still committed.
 */
export async function ignoreSandboxPlaceholders(
  env: NodeJS.ProcessEnv,
  cwd: string,
  temp: string,
): Promise<void> {
  const present = await Promise.all(MASKED.map((name) => exists(join(cwd, name))));
  const missing = MASKED.filter((_, index) => !present[index]);
  if (!missing.length) return;
  const below = relative(await repositoryRoot(cwd), cwd);
  const prefix = below ? `/${escapePattern(below)}/` : "/";
  // Naming a file here replaces Git's default one, so its rules come along.
  const own = env.HOME
    ? await readFile(join(env.HOME, ".config", "git", "ignore"), "utf8").catch(() => "")
    : "";
  const ignore = join(temp, "git-ignore");
  const config = join(temp, "git-system-config");
  await writeFile(ignore, `${own}\n${missing.map((name) => prefix + name).join("\n")}\n`, {
    mode: 0o600,
  });
  const value = ignore.replace(/[\\"]/g, "\\$&");
  await writeFile(
    config,
    `[include]\n\tpath = /etc/gitconfig\n[core]\n\texcludesFile = "${value}"\n`,
    { mode: 0o600 },
  );
  env.GIT_CONFIG_SYSTEM = config;
}
