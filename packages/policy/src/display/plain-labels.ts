import { describeWebsite, type WebsiteLabel } from "../targets/network-lists.ts";

export { describeWebsite, type WebsiteLabel };

export interface ProgramLabel {
  known: boolean;
  zh: string;
  en: string;
}

const COMMON_PROGRAMS: Readonly<Record<string, { zh: string; en: string }>> = {
  git: { zh: "版本管理（git）", en: "Version control (git)" },
  npm: { zh: "装 JavaScript 依赖（npm）", en: "JavaScript package manager (npm)" },
  pnpm: { zh: "装 JavaScript 依赖（pnpm）", en: "JavaScript package manager (pnpm)" },
  yarn: { zh: "装 JavaScript 依赖（yarn）", en: "JavaScript package manager (yarn)" },
  bun: { zh: "运行和安装 JavaScript（bun）", en: "JavaScript runtime and packages (bun)" },
  node: { zh: "运行 JavaScript（node）", en: "Run JavaScript (node)" },
  npx: { zh: "运行 JavaScript 工具（npx）", en: "Run a JavaScript tool (npx)" },
  python: { zh: "运行 Python 脚本", en: "Run a Python script" },
  python3: { zh: "运行 Python 脚本", en: "Run a Python script" },
  pip: { zh: "装 Python 依赖（pip）", en: "Python package manager (pip)" },
  pip3: { zh: "装 Python 依赖（pip3）", en: "Python package manager (pip3)" },
  uv: { zh: "管理 Python 环境和依赖（uv）", en: "Python environment and packages (uv)" },
  pytest: { zh: "运行 Python 测试（pytest）", en: "Run Python tests (pytest)" },
  cargo: { zh: "构建和安装 Rust 项目（cargo）", en: "Build and manage Rust packages (cargo)" },
  rustc: { zh: "编译 Rust 代码", en: "Compile Rust code" },
  go: { zh: "构建和运行 Go 项目", en: "Build and run Go code" },
  dotnet: { zh: "构建和运行 .NET 项目", en: "Build and run .NET code" },
  mvn: { zh: "构建 Java 项目（Maven）", en: "Build Java project (Maven)" },
  gradle: { zh: "构建 Java 项目（Gradle）", en: "Build Java project (Gradle)" },
  ruby: { zh: "运行 Ruby 脚本", en: "Run a Ruby script" },
  gem: { zh: "装 Ruby 依赖（gem）", en: "Ruby package manager (gem)" },
  docker: { zh: "容器（Docker）", en: "Container tool (Docker)" },
  gh: { zh: "GitHub 命令行（gh）", en: "GitHub CLI (gh)" },
  aws: { zh: "AWS 云服务命令行", en: "AWS cloud CLI" },
  gcloud: { zh: "Google Cloud 命令行", en: "Google Cloud CLI" },
  az: { zh: "Azure 云服务命令行", en: "Azure cloud CLI" },
  kubectl: { zh: "Kubernetes 集群命令行", en: "Kubernetes cluster CLI" },
  terraform: { zh: "云基础设施部署（Terraform）", en: "Cloud infrastructure tool (Terraform)" },
  ssh: { zh: "连接远程主机（SSH）", en: "Connect to a remote host (SSH)" },
  scp: { zh: "向远程主机传文件（scp）", en: "Copy files to/from a remote host (scp)" },
  rsync: { zh: "同步文件（rsync）", en: "Sync files (rsync)" },
  curl: { zh: "发起网络请求（curl）", en: "Make a web request (curl)" },
  wget: { zh: "下载网络文件（wget）", en: "Download from the web (wget)" },
  ffmpeg: { zh: "音视频处理（ffmpeg）", en: "Audio and video processing (ffmpeg)" },
  brew: { zh: "在电脑上装软件（Homebrew）", en: "Install software on this Mac (Homebrew)" },
  winget: { zh: "在电脑上装软件（winget）", en: "Install software on Windows (winget)" },
  choco: { zh: "在电脑上装软件（Chocolatey）", en: "Install software on Windows (Chocolatey)" },
  scoop: { zh: "在电脑上装软件（Scoop）", en: "Install software on Windows (Scoop)" },
  apt: { zh: "在系统里装软件（apt）", en: "Install system software (apt)" },
  "apt-get": { zh: "在系统里装软件（apt-get）", en: "Install system software (apt-get)" },
  make: { zh: "运行构建脚本（make）", en: "Run build tasks (make)" },
  cmake: { zh: "配置和构建项目（CMake）", en: "Configure and build project (CMake)" },
};

export function describeProgram(program: string): ProgramLabel {
  const leaf = (program.replaceAll("\\", "/").split("/").at(-1) ?? program)
    .replace(/\.(?:exe|cmd|bat)$/i, "")
    .toLowerCase();
  const known = COMMON_PROGRAMS[leaf];
  if (known) return { known: true, ...known };
  return {
    known: false,
    zh: `运行一个 Pi Bot 不认识的程序 ${leaf || program}`,
    en: `Run a program Pi Bot does not recognize (${leaf || program})`,
  };
}
