export const bareHost = (url: URL) =>
  url.hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "");

/** `scheme://host:port`, written the way the browser's private-origin approvals write it. */
export function checkOrigin(url: URL): string {
  const host = bareHost(url);
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  return `${url.protocol}//${host.includes(":") ? `[${host}]` : host}:${port}`;
}
