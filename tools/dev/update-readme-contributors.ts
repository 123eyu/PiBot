import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const path = "README.md";
const start = "<!-- CONTRIBUTORS:START -->\n";
const end = "\n<!-- CONTRIBUTORS:END -->";
const readme = readFileSync(path, "utf8");
const from = readme.indexOf(start);
const to = readme.indexOf(end);
if (
  from === -1 ||
  from + start.length > to ||
  from !== readme.lastIndexOf(start) ||
  to !== readme.lastIndexOf(end)
) {
  throw new Error("Expected one contributor section in the English README");
}

function fetchPages(endpoint: string, ...format: string[]): string {
  try {
    return execFileSync(
      "gh",
      [
        "api",
        "--hostname",
        "github.com",
        "--paginate",
        ...format,
        `repos/pibotspace/PiBot/${endpoint}`,
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 60_000 },
    );
  } catch {
    throw new Error(`GitHub request failed for ${endpoint}`);
  }
}

function fetchContributors(): unknown {
  const body = fetchPages("contributors?per_page=100", "--slurp");
  try {
    return JSON.parse(body) as unknown;
  } catch {
    throw new Error("Invalid GitHub contributor response");
  }
}

const pages = fetchContributors();
const invalidResponse = () => new Error("Invalid GitHub contributor response");
if (!Array.isArray(pages) || pages.length === 0) throw invalidResponse();
const logins = new Map<string, string>();
const githubLogin = /^[a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38}$/i;
for (const page of pages) {
  if (!Array.isArray(page) || page.length === 0) throw invalidResponse();
  for (const contributor of page as unknown[]) {
    if (typeof contributor !== "object" || !contributor || !("type" in contributor))
      throw invalidResponse();
    if (contributor.type === "Anonymous") continue;
    if (!("login" in contributor) || typeof contributor.login !== "string") throw invalidResponse();
    if (contributor.type === "Bot") continue;
    if (contributor.type !== "User" || !githubLogin.test(contributor.login))
      throw invalidResponse();
    const key = contributor.login.toLowerCase();
    if (!logins.has(key)) logins.set(key, contributor.login);
  }
}
if (logins.size === 0) throw new Error("No linked GitHub contributors found");
// GitHub's /contributors REST API omits Co-authored-by trailers even though the repository
// sidebar lists them; include GitHub noreply co-authors from git history so they are not missed.
try {
  const trailers = execFileSync("git", ["log", "--grep=Co-authored-by:", "--format=%b"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    timeout: 30_000,
  });
  for (const match of trailers.matchAll(
    /^Co-authored-by:\s*[^<]+<(?:(\d+)\+)?([a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38})@users\.noreply\.github\.com>/gim,
  )) {
    const login = match[2];
    if (login && !logins.has(login.toLowerCase())) logins.set(login.toLowerCase(), login);
  }
} catch {
  // Safe to skip when running outside a git checkout; API + existing section still apply.
}
// The contributors endpoint can lag behind a merge and omit community branches.
// Filter each page in gh so large PR bodies never enter the output buffer.
const authors = fetchPages(
  "pulls?state=closed&per_page=100",
  "--jq",
  `.[] | select(.merged_at != null)
      | select(.base.ref == "main" or (.base.ref | startswith("community/")))
      | .user | select(.type == "User") | .login`,
);
for (const login of authors.split(/\r?\n/)) {
  if (!login) continue;
  if (!githubLogin.test(login)) throw new Error("Invalid GitHub pull request author");
  if (!logins.has(login.toLowerCase())) logins.set(login.toLowerCase(), login);
}

// Keep existing credits in place even when GitHub returns a stale or reordered list.
const credits = new Map<string, string>();
const existingSection = readme.slice(from + start.length, to);
for (const pattern of [/href="https:\/\/github\.com\/([^"/]+)"/g, /^- \[@([^\]]+)\]/gm]) {
  for (const match of existingSection.matchAll(pattern)) {
    const login = match[1];
    if (login && githubLogin.test(login) && !credits.has(login.toLowerCase()))
      credits.set(login.toLowerCase(), login);
  }
}

for (const [key, login] of logins) {
  if (!credits.has(key)) credits.set(key, login);
}

const columns = 6;
const entries = [...credits.values()];
const rows: string[] = [];
for (let index = 0; index < entries.length; index += columns) {
  const cells = entries
    .slice(index, index + columns)
    .map(
      (login) =>
        `      <td align="center" valign="top"><a href="https://github.com/${login}"><img src="https://github.com/${login}.png?size=96" width="64" height="64" alt="@${login}" /><br /><sub><b>@${login}</b></sub></a></td>`,
    )
    .join("\n");
  rows.push(`    <tr>\n${cells}\n    </tr>`);
}
const list = `<table>\n  <tbody>\n${rows.join("\n")}\n  </tbody>\n</table>`;
const updated = readme.slice(0, from + start.length) + list + readme.slice(to);
if (updated !== readme) writeFileSync(path, updated);
