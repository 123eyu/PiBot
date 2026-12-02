// No Node builtins here: intrinsic decisions are also the phone's portable policy.

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
function ipv4(host: string): number[] | undefined {
  const match = IPV4.exec(host);
  if (!match) return undefined;
  const octets = match.slice(1).map(Number);
  return octets.every((octet) => octet <= 255) ? octets : undefined;
}

/** Expands any valid IPv6 literal (including embedded dotted IPv4) into 8 16-bit groups. */
function ipv6Groups(host: string): number[] | undefined {
  if (!host.includes(":") || !/^[0-9a-f:.]+$/.test(host)) return undefined;
  let value = host;
  const lastColon = value.lastIndexOf(":");
  if (value.includes(".")) {
    const embedded = ipv4(value.slice(lastColon + 1));
    if (!embedded) return undefined;
    const high = ((embedded[0] ?? 0) << 8) | (embedded[1] ?? 0);
    const low = ((embedded[2] ?? 0) << 8) | (embedded[3] ?? 0);
    value = `${value.slice(0, lastColon + 1)}${high.toString(16)}:${low.toString(16)}`;
  }
  const halves = value.split("::");
  if (halves.length > 2) return undefined;
  const parsePart = (part: string) => {
    if (!part) return [];
    const items = part.split(":");
    const groups: number[] = [];
    for (const item of items) {
      if (!/^[0-9a-f]{1,4}$/.test(item)) return undefined;
      groups.push(Number.parseInt(item, 16));
    }
    return groups;
  };
  const left = parsePart(halves[0] ?? "");
  const right = halves.length === 2 ? parsePart(halves[1] ?? "") : [];
  if (!left || !right) return undefined;
  if (halves.length === 1) return left.length === 8 ? left : undefined;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return undefined;
  return [...left, ...Array<number>(missing).fill(0), ...right];
}

const ipv6 = (host: string) => ipv6Groups(host) !== undefined;
export const isIpLiteral = (host: string) => !!ipv4(host) || ipv6(host);

const bare = (host: string) =>
  host
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "");

/** Extracts an embedded IPv4 address from IPv4-mapped, translated, compatible or NAT64 IPv6. */
function embeddedIpv4(groups: readonly number[]): number[] | undefined {
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = groups;
  const isMapped = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff;
  const isTranslated = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0xffff && g5 === 0;
  const isCompatible =
    g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && (g6 !== 0 || g7 > 1);
  const isWellKnownNat64 =
    g0 === 0x0064 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0;
  const isLocalNat64 = g0 === 0x0064 && g1 === 0xff9b && g2 === 0x0001;
  if (!isMapped && !isTranslated && !isCompatible && !isWellKnownNat64 && !isLocalNat64)
    return undefined;
  return [g6 >> 8, g6 & 255, g7 >> 8, g7 & 255];
}

function isCloudMetadataIpv4(octets: readonly number[]): boolean {
  const [a = 0, b = 0, c = 0, d = 0] = octets;
  // Link-local 169.254.0.0/16 (AWS/GCP/Azure/DO/OCI/Hetzner 169.254.169.254, ECS 169.254.170.2, …)
  if (a === 169 && b === 254) return true;
  // Alibaba Cloud metadata endpoints (keep Tailscale MagicDNS 100.100.100.100 untouched)
  if (a === 100 && b === 100 && c === 100 && (d === 200 || d === 202)) return true;
  // Azure WireServer / platform virtual IP
  if (a === 168 && b === 63 && c === 129 && d === 16) return true;
  // Oracle Cloud legacy metadata address
  if (a === 192 && b === 0 && c === 0 && d === 192) return true;
  return false;
}

/** Hard-denied cloud metadata and link-local IP addresses (never approvable). */
export function isCloudMetadataAddress(raw: string): boolean {
  const host = bare(raw);
  const v4 = ipv4(host);
  if (v4) return isCloudMetadataIpv4(v4);
  const groups = ipv6Groups(host);
  if (!groups) return false;
  const embedded = embeddedIpv4(groups);
  if (embedded && isCloudMetadataIpv4(embedded)) return true;
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = groups;
  // IPv6 link-local fe80::/10 (includes link-local metadata endpoints such as fe80::a9fe:a9fe)
  if ((g0 & 0xffc0) === 0xfe80) return true;
  // AWS EC2 IPv6 IMDS: fd00:ec2::254
  if (
    g0 === 0xfd00 &&
    g1 === 0x0ec2 &&
    g2 === 0 &&
    g3 === 0 &&
    g4 === 0 &&
    g5 === 0 &&
    g6 === 0 &&
    g7 === 0x0254
  )
    return true;
  return false;
}

const CLOUD_METADATA_HOSTNAMES = new Set([
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
  "instance-data.ec2.internal",
  "metadata.tencentyun.com",
]);

/** Hard-denied cloud metadata IP literals and well-known metadata hostnames. */
export function isCloudMetadataHost(raw: string): boolean {
  const host = bare(raw);
  if (!host) return false;
  if (isCloudMetadataAddress(host)) return true;
  return CLOUD_METADATA_HOSTNAMES.has(host) || host.endsWith(".metadata.google.internal");
}

function isLoopbackOrUnspecifiedIpv4(octets: readonly number[]): boolean {
  const [a = 0] = octets;
  return a === 127 || a === 0;
}

/** Loopback and unspecified targets (includes Pi Bot's own loopback services). */
export function isLoopbackOrUnspecifiedAddress(raw: string): boolean {
  const host = bare(raw);
  if (!host) return false;
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  const v4 = ipv4(host);
  if (v4) return isLoopbackOrUnspecifiedIpv4(v4);
  const groups = ipv6Groups(host);
  if (!groups) return false;
  const embedded = embeddedIpv4(groups);
  if (embedded && isLoopbackOrUnspecifiedIpv4(embedded)) return true;
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = groups;
  return (
    g0 === 0 &&
    g1 === 0 &&
    g2 === 0 &&
    g3 === 0 &&
    g4 === 0 &&
    g5 === 0 &&
    g6 === 0 &&
    (g7 === 0 || g7 === 1)
  );
}

/** Clash / proxy fake-IP range (198.18.0.0/15), treated as proxy-routed public DNS answers. */
export function isProxyFakeIp(raw: string): boolean {
  const v4 = ipv4(bare(raw));
  return !!v4 && v4[0] === 198 && (v4[1] === 18 || v4[1] === 19);
}

/** Pure-JS counterpart to `isPublicAddress` in execution, for portable policy DNS checks. */
export function isPublicIpAddress(raw: string): boolean {
  const host = bare(raw);
  if (isCloudMetadataAddress(host) || isLoopbackOrUnspecifiedAddress(host)) return false;
  const v4 = ipv4(host);
  if (v4) {
    const [a = 0, b = 0, c = 0] = v4;
    if (
      a === 0 ||
      a === 10 ||
      (a === 100 && b >= 64 && b <= 127) ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 0 && (c === 0 || c === 2)) ||
      (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19)) ||
      (a === 198 && b === 51 && c === 100) ||
      (a === 203 && b === 0 && c === 113) ||
      a >= 224
    )
      return false;
    return true;
  }
  const groups = ipv6Groups(host);
  if (!groups) return false;
  const embedded = embeddedIpv4(groups);
  if (embedded) return isPublicIpAddress(embedded.join("."));
  const [g0 = 0, g1 = 0] = groups;
  // Global unicast 2000::/3 excluding Teredo 2001::/32, documentation 2001:db8::/32, 6to4 2002::/16
  if ((g0 & 0xe000) !== 0x2000) return false;
  if (g0 === 0x2001 && (g1 === 0 || g1 === 0x0db8)) return false;
  if (g0 === 0x2002) return false;
  return true;
}

/**
 * Private/intranet IP addresses that a user may explicitly approve in the Bot browser:
 * RFC 1918 (10/8, 172.16/12, 192.168/16), CGNAT/Tailscale (100.64/10 minus cloud metadata),
 * and IPv6 ULA (fc00::/7 minus AWS IPv6 IMDS). Cloud metadata, link-local, loopback, unspecified,
 * multicast and proxy fake-IP ranges are never approvable.
 */
export function isApprovablePrivateIp(raw: string): boolean {
  const host = bare(raw);
  if (isCloudMetadataAddress(host) || isLoopbackOrUnspecifiedAddress(host)) return false;
  const checkV4 = (octets: readonly number[]) => {
    const [a = 0, b = 0] = octets;
    return (
      a === 10 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  };
  const v4 = ipv4(host);
  if (v4) return checkV4(v4);
  const groups = ipv6Groups(host);
  if (!groups) return false;
  // IPv4-mapped IPv6 (::ffff:a.b.c.d) inherits its IPv4 classification; NAT64/compatible do not.
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = groups;
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff)
    return checkV4([g6 >> 8, g6 & 255, g7 >> 8, g7 & 255]);
  // IPv6 Unique Local Address (fc00::/7); fd00:ec2::254 was already rejected above.
  return (g0 & 0xfe00) === 0xfc00;
}

/** Canonicalizes host/IP spellings so IPv6 compression or IPv4-mapped forms match reliably. */
function canonicalHostKey(raw: string): string {
  const host = bare(raw);
  const v4 = ipv4(host);
  if (v4) return v4.join(".");
  const groups = ipv6Groups(host);
  if (!groups) return host;
  const embedded = embeddedIpv4(groups);
  if (embedded) return embedded.join(".");
  return groups.map((g) => g.toString(16).padStart(4, "0")).join(":");
}

/** Whether (host, port) hits one of Pi Bot's own active local or LAN service endpoints. */
export function matchesPibotServiceEndpoint(
  host: string,
  port: number,
  endpoints: readonly { host: string; port: number }[] | undefined,
): boolean {
  if (!endpoints?.length) return false;
  const key = canonicalHostKey(host);
  if (!key) return false;
  return endpoints.some((ep) => ep.port === port && canonicalHostKey(ep.host) === key);
}

/**
 * The user's own local network (a router's admin page, a LAN device): 10/8, 172.16/12,
 * 192.168/16, IPv6 ULA and mDNS `.local` names. Cloud metadata, link-local (169.254/16, fe80::/10)
 * and loopback are excluded and stay hard-denied.
 */
export function privateNetworkHost(raw: string): string | undefined {
  const host = bare(raw);
  if (!host || host.length > 253 || /[\s/@%]/u.test(host)) return undefined;
  if (isCloudMetadataHost(host) || isLoopbackOrUnspecifiedAddress(host)) return undefined;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(host)?.[1];
  const v4 = ipv4(mapped ?? host);
  if (v4) {
    const [a = 0, b = 0] = v4;
    const local = a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
    return local ? host : undefined;
  }
  const groups = ipv6Groups(host);
  if (groups) {
    const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0] = groups;
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
      const [a = 0, b = 0] = [g6 >> 8, g6 & 255];
      return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
        ? host
        : undefined;
    }
    return (g0 & 0xfe00) === 0xfc00 ? host : undefined;
  }
  // mDNS names are always on the local link; one label before ".local" at least.
  return /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+local$/.test(host) ? host : undefined;
}

/** Browser-only static private candidates. Names still require scoped DNS validation at dial. */
export function browserPrivateNetworkHost(raw: string): string | undefined {
  const host = bare(raw);
  if (!host || isCloudMetadataHost(host) || isLoopbackOrUnspecifiedAddress(host)) return undefined;
  const octets = ipv4(host);
  if (octets?.[0] === 100 && (octets[1] ?? 0) >= 64 && (octets[1] ?? 0) <= 127) return host;
  if (/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){2,}ts\.net$/.test(host) && host.length <= 253)
    return host;
  return privateNetworkHost(host);
}

/** `http://192.168.1.1/x` → `http://192.168.1.1:80`; ws(s) count as the page's own origin. */
export function privateNetworkOrigin(url: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  const scheme =
    parsed.protocol === "ws:" ? "http:" : parsed.protocol === "wss:" ? "https:" : parsed.protocol;
  if ((scheme !== "http:" && scheme !== "https:") || parsed.username || parsed.password)
    return undefined;
  const host = browserPrivateNetworkHost(parsed.hostname);
  if (!host) return undefined;
  const port = parsed.port || (scheme === "https:" ? "443" : "80");
  return `${scheme}//${ipv6(host) ? `[${host}]` : host}:${port}`;
}

const VALID_HOSTNAME =
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * Canonical origin (`scheme://host:port`) for any Bot-browser private-network target — static
 * private IPs / `.local` / `.ts.net` as well as internal domains that resolve to private IPs.
 * Rejects cloud metadata, link-local, loopback, unspecified, and non-approvable IP literals.
 */
export function browserPrivateOrigin(url: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  const scheme =
    parsed.protocol === "ws:" ? "http:" : parsed.protocol === "wss:" ? "https:" : parsed.protocol;
  if ((scheme !== "http:" && scheme !== "https:") || parsed.username || parsed.password)
    return undefined;
  const host = bare(parsed.hostname);
  if (!host || host.length > 253 || /[\s/@%]/u.test(host)) return undefined;
  if (isCloudMetadataHost(host) || isLoopbackOrUnspecifiedAddress(host)) return undefined;
  if (isIpLiteral(host)) {
    if (!isApprovablePrivateIp(host)) return undefined;
  } else if (!VALID_HOSTNAME.test(host)) {
    return undefined;
  }
  const port = parsed.port || (scheme === "https:" ? "443" : "80");
  return `${scheme}//${ipv6(host) ? `[${host}]` : host}:${port}`;
}
