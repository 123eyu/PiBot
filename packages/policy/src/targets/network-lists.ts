function isIpLiteral(host: string): boolean {
  const bare = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(bare)) {
    return bare.split(".").every((part) => Number(part) <= 255);
  }
  return bare.includes(":") && /^[0-9a-fA-F:.]+$/.test(bare);
}

/**
 * Single policy source of truth for fixed host lists used by sandboxed commands.
 * Changing any host entry is a security-reviewed policy change.
 *
 * Generic cloud object storage buckets (`storage.googleapis.com`, `*.s3.amazonaws.com`,
 * `*.blob.core.windows.net`) are deliberately excluded because arbitrary uploads cannot be
 * distinguished from downloads at the HTTPS CONNECT hostname boundary.
 */

/** Official language and runtime package registries allowed by default inside a verified sandbox. */
export const PACKAGE_REGISTRY_HOSTS = [
  // npm official JavaScript package registry
  "registry.npmjs.org",
  // Python Package Index metadata and API
  "pypi.org",
  // Python Package Index wheel and sdist file CDN
  "files.pythonhosted.org",
  // Rust Cargo crate registry API
  "crates.io",
  // Rust Cargo static crate download CDN
  "static.crates.io",
  // Rust Cargo sparse index host
  "index.crates.io",
  // Go official module proxy
  "proxy.golang.org",
  // Go official module checksum database
  "sum.golang.org",
  // Apache Maven Central repository mirror
  "repo.maven.apache.org",
  // Sonatype Maven Central primary host
  "repo1.maven.org",
  // RubyGems official package host
  "rubygems.org",
  // .NET NuGet official package feed
  "api.nuget.org",
  // Yarn classic official registry alias
  "registry.yarnpkg.com",
  // JavaScript Registry (JSR)
  "jsr.io",
  // Deno third-party module registry
  "deno.land",
] as const;

/** Common China mirror registries allowed by default inside a verified sandbox. */
export const CHINA_MIRROR_HOSTS = [
  // npmmirror (Taobao / Alibaba) npm registry
  "registry.npmmirror.com",
  // npmmirror binary and tarball CDN
  "cdn.npmmirror.com",
  // Tsinghua University TUNA PyPI mirror
  "pypi.tuna.tsinghua.edu.cn",
  // Alibaba Cloud open-source mirrors (PyPI, APT, Alpine, etc.)
  "mirrors.aliyun.com",
  // Tencent Cloud open-source mirrors
  "mirrors.cloud.tencent.com",
  // Huawei Cloud open-source mirrors
  "repo.huaweicloud.com",
  // USTC open-source mirrors
  "mirrors.ustc.edu.cn",
  // Go China module proxy
  "goproxy.cn",
  // Rust China sparse index and crate mirror
  "rsproxy.cn",
] as const;

/** Public code hosting domains allowed for read-only clone, fetch, and release downloads inside a sandbox. */
export const CODE_HOSTING_HOSTS = [
  // GitHub web and Git HTTPS endpoint
  "github.com",
  // GitHub source archive downloads
  "codeload.github.com",
  // GitHub release assets and Git LFS objects
  "objects.githubusercontent.com",
  // GitHub raw file downloads
  "raw.githubusercontent.com",
  // GitLab web and Git HTTPS endpoint
  "gitlab.com",
  // Gitee web and Git HTTPS endpoint
  "gitee.com",
  // Bitbucket web and Git HTTPS endpoint
  "bitbucket.org",
] as const;

/** Fixed toolchain and browser runtime download hosts allowed inside a verified sandbox. */
export const TOOLCHAIN_DOWNLOAD_HOSTS = [
  // Node.js official runtime releases
  "nodejs.org",
  // Python official runtime releases
  "python.org",
  // Rustup official toolchain binaries
  "static.rust-lang.org",
  // Go official toolchain website
  "go.dev",
  // Google official Go binary downloads (dl.google.com/go)
  "dl.google.com",
  // Playwright official browser binary CDN
  "playwright.azureedge.net",
  // Playwright secondary CDN
  "cdn.playwright.dev",
  // Chrome for Testing official downloads used by Puppeteer/Playwright
  "edgedl.me.gvt1.com",
  // Electron official release mirror
  "releases.electronjs.org",
  // Alpine Linux minirootfs CDN used for managed Linux environments
  "dl-cdn.alpinelinux.org",
] as const;

/** Model and dataset hubs that always ask once per Bot + domain (large files, possible uploads). */
export const MODEL_DATA_HOSTS = [
  // Hugging Face model and dataset hub
  "huggingface.co",
  // Hugging Face Git LFS file CDN
  "cdn-lfs.huggingface.co",
  // ModelScope model and dataset hub
  "modelscope.cn",
] as const;

/**
 * Telemetry, analytics, and background update-check hosts that are silently denied inside the
 * sandbox without showing an approval card (summarized once in audit).
 */
export const TELEMETRY_DENY_HOSTS = [
  // Next.js anonymous framework telemetry
  "telemetry.nextjs.org",
  // Astro anonymous framework telemetry
  "telemetry.astro.build",
  // Expo CLI telemetry
  "telemetry.expo.dev",
  // Yarn telemetry endpoint
  "telemetry.yarnpkg.com",
  // Homebrew analytics endpoint
  "analytics.homebrew.sh",
  // .NET / Visual Studio telemetry collector
  "dc.services.visualstudio.com",
  // Google Analytics collector used by several CLIs
  "www.google-analytics.com",
  // Google Analytics measurement endpoint
  "region1.google-analytics.com",
  // Sentry error telemetry default host
  "sentry.io",
  // Scarf package-install analytics pixel
  "scarf.sh",
  // Scarf static gateway
  "static.scarf.sh",
  // Grafana CLI usage stats
  "stats.grafana.org",
  // Turborepo telemetry
  "telemetry.vercel.com",
  // Segment analytics API used by several dev CLIs
  "api.segment.io",
  // PostHog cloud telemetry collector
  "us.i.posthog.com",
  // PostHog EU cloud telemetry collector
  "eu.i.posthog.com",
] as const;

/** Combined default allowlist for sandboxed commands in non-sensitive folders. */
export const SANDBOX_DEFAULT_ALLOWED_HOSTS: readonly string[] = [
  ...new Set([
    ...PACKAGE_REGISTRY_HOSTS,
    ...CHINA_MIRROR_HOSTS,
    ...CODE_HOSTING_HOSTS,
    ...TOOLCHAIN_DOWNLOAD_HOSTS,
  ]),
];

const DEFAULT_ALLOWED_SET = new Set<string>(SANDBOX_DEFAULT_ALLOWED_HOSTS);
const MODEL_DATA_SET = new Set<string>(MODEL_DATA_HOSTS);
const TELEMETRY_SET = new Set<string>(TELEMETRY_DENY_HOSTS);

function normalizeHost(host: string): string {
  return host
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/gu, "")
    .replace(/\.$/u, "");
}

export function isSandboxDefaultAllowedHost(host: string): boolean {
  return DEFAULT_ALLOWED_SET.has(normalizeHost(host));
}

export function isModelDataHost(host: string): boolean {
  const clean = normalizeHost(host);
  return MODEL_DATA_SET.has(clean) || clean.endsWith(".huggingface.co");
}

export function isTelemetryHost(host: string): boolean {
  const clean = normalizeHost(host);
  if (TELEMETRY_SET.has(clean)) return true;
  // Matches per-org Sentry ingest hosts such as o12345.ingest.sentry.io.
  return /^o\d+\.ingest(?:\.[a-z0-9-]+)?\.sentry\.io$/u.test(clean);
}

export interface WebsiteLabel {
  known: boolean;
  zh: string;
  en: string;
  kind: "registry" | "code" | "model" | "api" | "local" | "unknown";
}

const KNOWN_WEBSITE_LABELS: Record<string, Omit<WebsiteLabel, "known">> = {
  "registry.npmjs.org": {
    kind: "registry",
    zh: "npm 官方软件包源（下载 JavaScript 依赖）",
    en: "Official npm registry (downloads JavaScript packages)",
  },
  "registry.npmmirror.com": {
    kind: "registry",
    zh: "npmmirror 国内镜像（下载 JavaScript 依赖）",
    en: "npmmirror registry mirror (downloads JavaScript packages)",
  },
  "pypi.org": {
    kind: "registry",
    zh: "PyPI 官方 Python 软件包源",
    en: "Official PyPI registry (downloads Python packages)",
  },
  "files.pythonhosted.org": {
    kind: "registry",
    zh: "PyPI 官方软件包下载站",
    en: "Official PyPI package download CDN",
  },
  "pypi.tuna.tsinghua.edu.cn": {
    kind: "registry",
    zh: "清华大学 TUNA Python 软件源镜像",
    en: "Tsinghua TUNA Python package mirror",
  },
  "crates.io": {
    kind: "registry",
    zh: "Rust 官方软件包源（crates.io）",
    en: "Official Rust package registry (crates.io)",
  },
  "proxy.golang.org": {
    kind: "registry",
    zh: "Go 官方模块代理",
    en: "Official Go module proxy",
  },
  "github.com": {
    kind: "code",
    zh: "GitHub（代码托管和开源项目）",
    en: "GitHub (code hosting and open-source projects)",
  },
  "gitlab.com": {
    kind: "code",
    zh: "GitLab（代码托管）",
    en: "GitLab (code hosting)",
  },
  "gitee.com": {
    kind: "code",
    zh: "Gitee（国内代码托管）",
    en: "Gitee (code hosting)",
  },
  "huggingface.co": {
    kind: "model",
    zh: "Hugging Face（下载 AI 模型和数据的网站）",
    en: "Hugging Face (site for downloading AI models and datasets)",
  },
  "cdn-lfs.huggingface.co": {
    kind: "model",
    zh: "Hugging Face（下载 AI 模型和数据的网站）",
    en: "Hugging Face (site for downloading AI models and datasets)",
  },
  "modelscope.cn": {
    kind: "model",
    zh: "魔搭 ModelScope（下载 AI 模型和数据的网站）",
    en: "ModelScope (site for downloading AI models and datasets)",
  },
  "api.openai.com": {
    kind: "api",
    zh: "OpenAI 接口服务",
    en: "OpenAI API service",
  },
  "api.anthropic.com": {
    kind: "api",
    zh: "Anthropic 接口服务",
    en: "Anthropic API service",
  },
  "api.github.com": {
    kind: "api",
    zh: "GitHub 接口服务",
    en: "GitHub API service",
  },
};

export function describeWebsite(host: string): WebsiteLabel {
  const clean = normalizeHost(host);
  const direct = KNOWN_WEBSITE_LABELS[clean];
  if (direct) return { known: true, ...direct };
  if (isSandboxDefaultAllowedHost(clean)) {
    return {
      known: true,
      kind: "registry",
      zh: "Pi Bot 内置信任的软件包或工具下载站",
      en: "Built-in trusted package or toolchain download site",
    };
  }
  if (isModelDataHost(clean)) {
    return {
      known: true,
      kind: "model",
      zh: "AI 模型与数据下载网站",
      en: "AI model and dataset download site",
    };
  }
  if (
    clean === "localhost" ||
    clean.endsWith(".local") ||
    clean.endsWith(".lan") ||
    clean.endsWith(".internal") ||
    isIpLiteral(clean)
  ) {
    return {
      known: true,
      kind: "local",
      zh: "你家里的设备或局域网服务（如打印机、NAS、内网接口）",
      en: "A device or service on your local network (such as a printer, NAS, or intranet)",
    };
  }
  return {
    known: false,
    kind: "unknown",
    zh: "一个 Pi Bot 不认识的网站",
    en: "A website Pi Bot does not recognize",
  };
}
