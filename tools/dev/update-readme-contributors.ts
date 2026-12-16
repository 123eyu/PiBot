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

function fetchContributors(): unknown {
  let body: string;
  try {
    body = execFileSync(
      "gh",
      [
        "api",
        "--hostname",
        "github.com",
        "--paginate",
        "--slurp",
        "repos/pibotspace/PiBot/contributors?per_page=100",
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 60_000 },
    );
  } catch {
    throw new Error("GitHub contributor request failed");
  }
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
// GitHub serves cached contributor data for hours after a merge; a name already listed (added by
// hand right after a merge, or by an earlier run) is never removed by a stale response.
const existingSection = readme.slice(from + start.length, to);
for (const pattern of [/href="https:\/\/github\.com\/([^"/]+)"/g, /^- \[@([^\]]+)\]/gm]) {
  for (const match of existingSection.matchAll(pattern)) {
    const login = match[1];
    if (login && githubLogin.test(login) && !logins.has(login.toLowerCase()))
      logins.set(login.toLowerCase(), login);
  }
}

const columns = 6;
const entries = [...logins.values()];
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
