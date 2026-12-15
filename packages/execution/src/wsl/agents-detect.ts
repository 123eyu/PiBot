// Strictly read-only discovery of external coding agents installed inside WSL2 distributions.
// Listing distros reads the Windows registry without waking any stopped distro; inspecting inside
// a distro runs only after explicit user consent and never installs, writes, or starts an agent.
import { win32 } from "node:path";
import { z } from "zod";
import { installedWindowsRoot } from "../core/windows-environment.ts";
import { WslChoiceSchema, wslSelectionName } from "./command-route.ts";
import {
  findRegistration,
  guestCommand,
  isManagedWslDistributionName,
  listRegistrations,
  WslError,
  type WslHost,
  type WslRegistration,
  wslHost,
} from "./host.ts";
import { readManagedDistributionName } from "./managed.ts";
import { runWslProcess } from "./process.ts";
import { readWslState, wslPaths } from "./state.ts";

/** Docker Desktop's internal utility distros hold no user shells or coding agents. */
const SKIPPED_DISTROS = new Set(["docker-desktop", "docker-desktop-data"]);
const PROBE_TIMEOUT_MS = 15_000;
const CONFIG_READ_TIMEOUT_MS = 8_000;
const MAX_DISTROS = 16;
const MAX_AGENT_RESULTS = 64;
const MAX_CONFIG_BYTES = 64 * 1024;

export interface WslAgentProbeSpec {
  id: string;
  commands: readonly string[];
  nodePackage?: { name: string; bin: string; standalone?: boolean };
}

export interface WslDetectedProgram {
  agentId: string;
  program: string;
  version: string | null;
  isNodeEntry: boolean;
}

export interface WslDistroProbeResult {
  distro: string;
  home: string;
  nodePath: string | null;
  programs: WslDetectedProgram[];
}

function wslHostFromEnv(env: Readonly<NodeJS.ProcessEnv>): WslHost | undefined {
  const systemRoot = installedWindowsRoot(env);
  return systemRoot ? wslHost(systemRoot, runWslProcess) : undefined;
}

/**
 * Lists registered WSL2 distros (excluding Docker Desktop internal distros) from the Windows
 * registry without starting or waking any distro.
 */
export async function listWslAgentDistros(
  env: Readonly<NodeJS.ProcessEnv>,
  signal: AbortSignal,
): Promise<WslRegistration[]> {
  const host = wslHostFromEnv(env);
  if (!host) return [];
  try {
    const rows = await listRegistrations(host, signal);
    return rows
      .filter((row) => row.version === 2 && !SKIPPED_DISTROS.has(row.name.toLowerCase()))
      .slice(0, MAX_DISTROS);
  } catch {
    signal.throwIfAborted();
    return [];
  }
}

/**
 * Returns the name of the WSL2 distro currently selected as Pi Bot's isolation sandbox, reading
 * only local state and the Windows registry (never wakes any distro).
 */
export async function wslSelectedSandboxDistro(
  dataDir: string,
  env: Readonly<NodeJS.ProcessEnv>,
  signal: AbortSignal,
): Promise<string | null> {
  const host = wslHostFromEnv(env);
  if (!host) return null;
  let paths: ReturnType<typeof wslPaths>;
  try {
    paths = wslPaths(dataDir);
  } catch (error) {
    if (error instanceof WslError && error.reason === "wsl_path_unsupported") return null;
    throw error;
  }
  try {
    const choice = await readWslState(win32.join(paths.state, wslSelectionName), WslChoiceSchema);
    if (!choice) return null;
    const expected =
      choice.kind === "managed" ? await readManagedDistributionName(paths) : choice.name;
    const rows = await listRegistrations(host, signal);
    const match = rows.find(
      (row) => row.version === 2 && row.name.toLowerCase() === expected.toLowerCase(),
    );
    return match ? match.name : null;
  } catch {
    signal.throwIfAborted();
    return null;
  }
}

// POSIX /bin/sh script compatible with both BusyBox ash (Alpine) and dash/bash (Ubuntu/Debian/Kali).
// Strictly read-only: enumerates standard Linux dirs + common install dirs (ignoring /mnt/* so
// Windows host executables are never misreported as WSL installs), checks ELF or package.json
// metadata without executing any candidate binary.
const PROBE_SCRIPT = `
set +e
HOME_DIR=\${HOME:-$(getent passwd "$(id -u)" 2>/dev/null | cut -d: -f6)}
printf 'HOME\t%s\n' "$HOME_DIR"

collect_dirs() {
  for d in \
    /usr/local/sbin /usr/local/bin /usr/sbin /usr/bin /sbin /bin \
    "$HOME_DIR/.local/bin" \
    "$HOME_DIR/.opencode/bin" \
    "$HOME_DIR/.claude/local" \
    "$HOME_DIR/.kimi-code/bin" \
    "$HOME_DIR/.local/share/agy/bin" \
    "$HOME_DIR/.kilo/bin" \
    "$HOME_DIR/.amp/bin" \
    "$HOME_DIR/.grok/bin" \
    "$HOME_DIR/.bun/bin" \
    "$HOME_DIR/.volta/bin" \
    "$HOME_DIR/.npm-global/bin" \
    "$HOME_DIR/.local/share/pnpm" \
    "$HOME_DIR/.local/share/mise/shims" \
    "$HOME_DIR/.asdf/shims" \
    "$HOME_DIR/.nvm/current/bin" \
    "$HOME_DIR/.fnm/current/bin" \
    "$HOME_DIR/.cargo/bin" \
    "$HOME_DIR/go/bin" \
    "$HOME_DIR/.nix-profile/bin" \
    /run/current-system/sw/bin \
    /home/linuxbrew/.linuxbrew/bin \
    /snap/bin; do
    test -d "$d" && printf '%s\n' "$d"
  done
  if test -d "$HOME_DIR/.nvm/versions/node"; then
    ls -1 "$HOME_DIR/.nvm/versions/node" 2>/dev/null | sort -Vr | head -n 16 | while IFS= read -r v; do
      d="$HOME_DIR/.nvm/versions/node/$v/bin"
      test -d "$d" && printf '%s\n' "$d"
    done
  fi
  for fnm_root in "$HOME_DIR/.local/share/fnm/node-versions" "$HOME_DIR/.fnm/node-versions"; do
    if test -d "$fnm_root"; then
      ls -1 "$fnm_root" 2>/dev/null | sort -Vr | head -n 16 | while IFS= read -r v; do
        d="$fnm_root/$v/installation/bin"
        test -d "$d" && printf '%s\n' "$d"
      done
    fi
  done
  # Include distro PATH entries that are not Windows /mnt/* interop mounts.
  old_ifs=$IFS
  IFS=:
  for d in $PATH; do
    case "$d" in
      ""|/mnt/*|/mnt) continue ;;
      /*) test -d "$d" && printf '%s\n' "$d" ;;
    esac
  done
  IFS=$old_ifs
}

DIRS=$(collect_dirs | awk '!seen[$0]++')

NODE_PATH=""
while IFS= read -r d; do
  test -n "$d" || continue
  cand="$d/node"
  if test -f "$cand" && test -x "$cand"; then
    resolved=$(readlink -f "$cand" 2>/dev/null || printf '%s' "$cand")
    case "$resolved" in
      /mnt/*|/mnt) continue ;;
    esac
    base=$(basename "$resolved")
    if test "$base" = "volta-shim"; then
      NODE_PATH="$cand"
    else
      NODE_PATH="$resolved"
    fi
    break
  fi
done <<EOF
$DIRS
EOF
printf 'NODE\t%s\n' "$NODE_PATH"

is_elf() {
  head -c 4 "$1" 2>/dev/null | od -tx1 2>/dev/null | grep -qi '7f.*45.*4c.*46'
}

# Walks up at most 5 levels from a resolved JS entry to verify package.json name and read version.
node_pkg_version() {
  target="$1"
  expected="$2"
  dir=$(dirname "$target")
  depth=0
  while test "$depth" -lt 6 && test "$dir" != "/" && test -n "$dir"; do
    pkg="$dir/package.json"
    if test -f "$pkg"; then
      out=$(awk -v expected="$expected" '
        BEGIN { name=""; ver="" }
        /"name"[ \t]*:/ && name == "" {
          s=$0; sub(/^.*"name"[ \t]*:[ \t]*"/, "", s); sub(/".*$/, "", s); name=s
        }
        /"version"[ \t]*:/ && ver == "" {
          s=$0; sub(/^.*"version"[ \t]*:[ \t]*"/, "", s); sub(/".*$/, "", s); ver=s
        }
        END { if (name == expected) print ver }
      ' "$pkg" 2>/dev/null)
      if test -n "$out"; then
        printf '%s' "$out"
        return 0
      fi
      return 1
    fi
    dir=$(dirname "$dir")
    depth=$((depth + 1))
  done
  return 1
}

# Each positional argument is: agentId|cmd1,cmd2|pkgName|standalone(0/1)
for spec in "$@"; do
  agent_id=$(printf '%s' "$spec" | cut -d'|' -f1)
  cmds=$(printf '%s' "$spec" | cut -d'|' -f2)
  pkg_name=$(printf '%s' "$spec" | cut -d'|' -f3)
  standalone=$(printf '%s' "$spec" | cut -d'|' -f4)
  found_paths=""
  old_ifs=$IFS
  IFS=,
  for cmd in $cmds; do
    IFS=$old_ifs
    while IFS= read -r d; do
      test -n "$d" || continue
      cand="$d/$cmd"
      test -f "$cand" && test -x "$cand" || continue
      resolved=$(readlink -f "$cand" 2>/dev/null || printf '%s' "$cand")
      case "$resolved" in
        /mnt/*|/mnt) continue ;;
      esac
      base=$(basename "$resolved")
      if test "$base" = "volta-shim"; then
        launch="$cand"
      else
        launch="$resolved"
      fi
      case "
$found_paths
" in
        *"
$launch
"*) continue ;;
      esac
      ver=""
      is_node="0"
      if test -n "$pkg_name"; then
        ver=$(node_pkg_version "$resolved" "$pkg_name")
        if test -n "$ver"; then
          is_node="1"
        elif test "$standalone" = "1" && is_elf "$resolved"; then
          is_node="0"
        else
          continue
        fi
      fi
      found_paths="$found_paths
$launch"
      printf 'FOUND\t%s\t%s\t%s\t%s\n' "$agent_id" "$launch" "$ver" "$is_node"
    done <<EOF
$DIRS
EOF
  done
  IFS=$old_ifs
done
`;

const AgentIdToken = /^[a-z0-9_-]{1,64}$/;
const PosixAbsPath = /^\/[^\0\r\n]{1,4095}$/;
const SafeVersion = /^[0-9A-Za-z._ +-]{1,100}$/;

function sanitizeSpecArg(spec: WslAgentProbeSpec): string | undefined {
  if (!AgentIdToken.test(spec.id)) return undefined;
  const cmds = spec.commands.filter((cmd) => /^[a-zA-Z0-9._-]{1,64}$/.test(cmd));
  if (!cmds.length) return undefined;
  const pkg = spec.nodePackage?.name ?? "";
  if (pkg && !/^[@a-zA-Z0-9._/-]{1,128}$/.test(pkg)) return undefined;
  const standalone = spec.nodePackage?.standalone ? "1" : "0";
  return `${spec.id}|${cmds.join(",")}|${pkg}|${standalone}`;
}

/**
 * Inspects a single WSL2 distro read-only for the catalog's external agents.
 * Wakes the distro if it is stopped — callers must obtain explicit user consent first.
 */
export async function probeWslAgentsInDistro(
  env: Readonly<NodeJS.ProcessEnv>,
  distro: string,
  specs: readonly WslAgentProbeSpec[],
  signal: AbortSignal,
): Promise<WslDistroProbeResult | undefined> {
  const host = wslHostFromEnv(env);
  if (!host) return undefined;
  const rows = await listRegistrations(host, signal).catch(() => [] as WslRegistration[]);
  const registration = rows.find(
    (row) => row.version === 2 && row.name.toLowerCase() === distro.toLowerCase(),
  );
  if (!registration) return undefined;
  const specArgs = specs.map(sanitizeSpecArg).filter((item): item is string => !!item);
  if (!specArgs.length)
    return { distro: registration.name, home: "", nodePath: null, programs: [] };
  const result = await guestCommand(
    host,
    registration,
    ["/bin/sh", "-c", PROBE_SCRIPT, "pibot-wsl-agent-probe", ...specArgs],
    signal,
    { timeout: PROBE_TIMEOUT_MS },
  ).catch(() => undefined);
  if (result?.code !== 0) return undefined;

  let home = "";
  let nodePath: string | null = null;
  const programs: WslDetectedProgram[] = [];
  const seen = new Set<string>();
  for (const line of result.stdout.split(/\r?\n/)) {
    if (!line) continue;
    const parts = line.split("\t");
    const tag = parts[0];
    if (tag === "HOME" && parts[1] && PosixAbsPath.test(parts[1])) {
      home = parts[1];
    } else if (tag === "NODE" && parts[1] && PosixAbsPath.test(parts[1])) {
      nodePath = parts[1];
    } else if (tag === "FOUND" && parts.length >= 5) {
      const agentId = parts[1] ?? "";
      const program = parts[2] ?? "";
      const rawVersion = (parts[3] ?? "").trim();
      const isNodeEntry = parts[4] === "1";
      if (!AgentIdToken.test(agentId) || !PosixAbsPath.test(program)) continue;
      if (program === "/mnt" || program.startsWith("/mnt/")) continue;
      const dedupeKey = `${agentId}\0${program}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      const version = rawVersion && SafeVersion.test(rawVersion) ? rawVersion : null;
      programs.push({ agentId, program, version, isNodeEntry });
      if (programs.length >= MAX_AGENT_RESULTS) break;
    }
  }
  return { distro: registration.name, home, nodePath, programs };
}

/**
 * Reads small home-relative config files inside a WSL2 distro (read-only, capped per file) so a
 * sandboxed WSL agent can open its user-configured model gateway domains just like native Linux.
 */
export async function probeWslAgentConfigFiles(
  env: Readonly<NodeJS.ProcessEnv>,
  distro: string,
  homeRelativeFiles: readonly string[],
  signal: AbortSignal,
): Promise<string[]> {
  const host = wslHostFromEnv(env);
  if (!host || !homeRelativeFiles.length) return [];
  const safeFiles = homeRelativeFiles.filter(
    (file) =>
      file.length > 0 &&
      file.length <= 200 &&
      !file.startsWith("/") &&
      !file.includes("..") &&
      !file.includes("\\") &&
      !/[\0\r\n]/.test(file),
  );
  if (!safeFiles.length) return [];
  const registration = await findRegistration(
    host,
    isManagedWslDistributionName(distro) ? { kind: "managed" } : { kind: "existing", name: distro },
    signal,
    isManagedWslDistributionName(distro) ? distro : undefined,
  ).catch(() => undefined);
  if (registration?.version !== 2) return [];
  const marker = "---PIBOT-WSL-FILE-SEP---";
  const script = `
HOME_DIR=\${HOME:-$(getent passwd "$(id -u)" 2>/dev/null | cut -d: -f6)}
sep=$1
shift
for rel in "$@"; do
  f="$HOME_DIR/$rel"
  if test -f "$f" && test -r "$f"; then
    head -c ${MAX_CONFIG_BYTES} "$f" 2>/dev/null
    printf '\\n%s\\n' "$sep"
  fi
done
`;
  const result = await guestCommand(
    host,
    registration,
    ["/bin/sh", "-c", script, "pibot-wsl-config-read", marker, ...safeFiles],
    signal,
    { timeout: CONFIG_READ_TIMEOUT_MS },
  ).catch(() => undefined);
  if (result?.code !== 0) return [];
  return z.array(z.string().max(MAX_CONFIG_BYTES + 16)).parse(
    result.stdout
      .split(`\n${marker}\n`)
      .map((chunk) => chunk.trim())
      .filter(Boolean),
  );
}
