import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type ThirdPartyPackage, thirdPartyPackages } from "./third-party-dependencies.ts";

/** Texts taken from the projects, for packages that are published without one. */
const PROVIDED: readonly (readonly [RegExp, string])[] = [
  [/^@earendil-works\/pi-/, "pi.txt"],
  [/^@trycua\/cua-driver/, "cua.txt"],
  [/^@nodable\/entities$/, "nodable.txt"],
  [/^proxy-agent-negotiate$/, "proxy-agents.txt"],
  [/^saxes$/, "saxes.txt"],
  [/^standardwebhooks$/, "standardwebhooks.txt"],
  [/^lazy-val$/, "lazy-val.txt"],
  [/^https$/, "https.txt"],
];
/** Licences whose text names no copyright holder: the full text ships in licenses/ already. */
const STANDARD: Readonly<Record<string, string>> = {
  "Apache-2.0": "Apache-2.0.txt",
  "MPL-2.0": "MPL-2.0.txt",
};
const texts = fileURLToPath(new URL("./license-texts/", import.meta.url));
const CODE = /\.(?:[cm]?[jt]s|json|map|html)$/i;
const read = (...path: string[]) =>
  readFileSync(join(...path), "utf8")
    .replace(/^\uFEFF/, "")
    .replaceAll("\r\n", "\n")
    .trim();

function licenseTexts({ name, version, license, directory }: ThirdPartyPackage): string[] {
  const files = readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && !CODE.test(entry.name))
    .map((entry) => entry.name)
    .sort();
  const notices = files
    .filter((file) => /^notice/i.test(file))
    .map((file) => read(directory, file));
  const own = files
    .filter((file) => /^(?:licen[cs]e|copying|copyright|unlicense)/i.test(file))
    .map((file) => read(directory, file))
    .filter(Boolean);
  if (own.length) return [...own, ...notices];

  // Some projects keep the text at the end of their README.
  const readme = files.find((file) => /^readme/i.test(file));
  const section =
    readme &&
    read(directory, readme)
      .split(/^#+ .*licen[cs]e.*$/im)
      .at(-1);
  if (section && /Permission is hereby granted|Redistribution and use/.test(section))
    return [section.trim(), ...notices];

  const provided = PROVIDED.find(([pattern]) => pattern.test(name));
  const standard = Object.entries(STANDARD).filter(([id]) => license.split(" AND ").includes(id));
  const found = [
    ...(provided ? [read(texts, provided[1])] : []),
    ...standard.map(([id, file]) => `${id}: the full text is in ${file} next to this file.`),
    ...notices,
  ];
  // Every part of "MIT AND MPL-2.0" needs its text, not just one of them.
  if (provided || standard.length === license.split(" AND ").length) return found;
  throw new Error(
    `No licence text for ${name}@${version} (${license}). Take it from the project and add it to scripts/package/license-texts.`,
  );
}

/** One file with the licence texts of every bundled library; equal texts appear once. */
export function thirdPartyLicenses(manifest: string): string {
  const groups = new Map<string, string[]>();
  for (const item of thirdPartyPackages(manifest)) {
    const title = `${item.name}@${item.version} (${item.license})`;
    for (const text of new Set(licenseTexts(item)))
      groups.set(text, [...(groups.get(text) ?? []), title]);
  }
  const line = "-".repeat(79);
  return [
    "Licenses of the libraries bundled with Pi Bot",
    "",
    "Collected from the installed packages when the app was built. The list covers all supported",
    "systems, so it can name parts that this package leaves out. See THIRD_PARTY_NOTICES.txt for",
    "bundled programs and changed code.",
    ...[...groups].flatMap(([text, titles]) => ["", line, ...titles, line, "", text]),
    "",
  ].join("\n");
}

/** Package check: every library in the shipped list has its entry in the shipped texts. */
export function assertLicensesCover(
  list: readonly { name: string; version: string }[],
  file: string,
) {
  if (!existsSync(file)) throw new Error("Missing the licence texts of the bundled libraries");
  const titles = new Set(
    readFileSync(file, "utf8")
      .split("\n")
      .map((line) => /^(@?[^\s@]+@\S+) \(/.exec(line)?.[1]),
  );
  const missing = list
    .map(({ name, version }) => `${name}@${version}`)
    .filter((id) => !titles.has(id));
  if (!list.length || missing.length)
    throw new Error(
      `Bundled libraries without a licence text: ${missing.join(", ") || "empty list"}`,
    );
}
