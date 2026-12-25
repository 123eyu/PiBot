import { homedir, userInfo } from "node:os";
import { fileURLToPath } from "node:url";

const PATH_CHARS = 1024;
const HOME_FOLDERS = /^(?:Desktop|Documents|Downloads|Library|Movies|Music|Pictures|Public)$/;

/**
 * Where the file a window shows is kept, for the model: the file's name and a first folder that
 * every Mac has, `~` for the person's home. The folders between can name clients or cases, and
 * nobody asked for them; nor is an account name told. Undefined for a web page, a window without a
 * file, and a location that cannot be read as a path.
 */
export function documentPlace(
  location: string | undefined,
  home = homedir(),
  account = userInfo().username,
): string | undefined {
  if (!location?.startsWith("file://")) return undefined;
  let path: string;
  try {
    path = fileURLToPath(location, { windows: false });
  } catch {
    return undefined;
  }
  // A document that is a folder on disk (Pages, Keynote) ends with a slash.
  path = path.replace(/^\/System\/Volumes\/Data(?=\/)/, "").replace(/(?<=.)\/$/, "");
  const own = path === home || path.startsWith(`${home}/`);
  const parts = (own ? path.slice(home.length) : path).split("/");
  const named = parts.map((part, at) =>
    part && (part === account || parts[at - 1] === "Users") ? "…" : part,
  );
  // The first part is empty: every path here begins with a slash.
  if (named.length > 2) {
    const first = named[1] ?? "";
    const kept = own && !HOME_FOLDERS.test(first) ? "…" : first;
    const between = kept === "…" || named.length === 3 ? [] : ["…"];
    named.splice(1, named.length - 2, kept, ...between);
  }
  const shown = named.join("/");
  const place = `${own ? "~" : ""}${shown}`;
  return place.length <= PATH_CHARS ? place : undefined;
}
