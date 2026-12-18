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
  cd: { zh: "切换目录（cd）", en: "Change directory (cd)" },
  chdir: { zh: "切换目录（chdir）", en: "Change directory (chdir)" },
  "set-location": { zh: "切换目录（Set-Location）", en: "Change directory (Set-Location)" },
  sl: { zh: "切换目录（sl）", en: "Change directory (sl)" },
  pushd: { zh: "切换目录（pushd）", en: "Change directory (pushd)" },
  "push-location": { zh: "切换目录（Push-Location）", en: "Change directory (Push-Location)" },
  popd: { zh: "返回上一个目录（popd）", en: "Return to previous directory (popd)" },
  "pop-location": {
    zh: "返回上一个目录（Pop-Location）",
    en: "Return to previous directory (Pop-Location)",
  },
  mv: { zh: "移动或重命名文件（mv）", en: "Move or rename files (mv)" },
  move: { zh: "移动或重命名文件（move）", en: "Move or rename files (move)" },
  "move-item": { zh: "移动或重命名文件（Move-Item）", en: "Move or rename files (Move-Item)" },
  cp: { zh: "复制文件（cp）", en: "Copy files (cp)" },
  copy: { zh: "复制文件（copy）", en: "Copy files (copy)" },
  "copy-item": { zh: "复制文件（Copy-Item）", en: "Copy files (Copy-Item)" },
  mkdir: { zh: "创建文件夹（mkdir）", en: "Create folder (mkdir)" },
  md: { zh: "创建文件夹（md）", en: "Create folder (md)" },
  "new-item": { zh: "创建文件或文件夹（New-Item）", en: "Create file or folder (New-Item)" },
  rm: { zh: "删除文件或文件夹（rm）", en: "Delete files or folders (rm)" },
  rmdir: { zh: "删除空文件夹（rmdir）", en: "Remove empty folder (rmdir)" },
  del: { zh: "删除文件（del）", en: "Delete files (del)" },
  "remove-item": {
    zh: "删除文件或文件夹（Remove-Item）",
    en: "Delete files or folders (Remove-Item)",
  },
  touch: { zh: "创建或更新文件（touch）", en: "Create or update file (touch)" },
  ln: { zh: "创建文件链接（ln）", en: "Create file link (ln)" },
  chmod: { zh: "修改文件权限（chmod）", en: "Change file permissions (chmod)" },
  ls: { zh: "列出文件（ls）", en: "List files (ls)" },
  dir: { zh: "列出文件（dir）", en: "List files (dir)" },
  "get-childitem": { zh: "列出文件（Get-ChildItem）", en: "List files (Get-ChildItem)" },
  find: { zh: "查找文件（find）", en: "Find files (find)" },
  fd: { zh: "查找文件（fd）", en: "Find files (fd)" },
  rg: { zh: "搜索文件内容（rg）", en: "Search file contents (rg)" },
  grep: { zh: "搜索文件内容（grep）", en: "Search file contents (grep)" },
  cat: { zh: "读取文件内容（cat）", en: "Read file contents (cat)" },
  head: { zh: "查看文件开头（head）", en: "View start of file (head)" },
  tail: { zh: "查看文件末尾（tail）", en: "View end of file (tail)" },
  wc: { zh: "统计文件行数和字数（wc）", en: "Count lines and words (wc)" },
  sort: { zh: "排序文本（sort）", en: "Sort text (sort)" },
  uniq: { zh: "去重文本行（uniq）", en: "Filter duplicate lines (uniq)" },
  sed: { zh: "处理文本（sed）", en: "Transform text (sed)" },
  awk: { zh: "处理文本数据（awk）", en: "Process text data (awk)" },
  diff: { zh: "对比文件差异（diff）", en: "Compare file differences (diff)" },
  tar: { zh: "打包或解压归档（tar）", en: "Archive or extract files (tar)" },
  zip: { zh: "压缩文件（zip）", en: "Compress files (zip)" },
  unzip: { zh: "解压文件（unzip）", en: "Extract files (unzip)" },
  gzip: { zh: "压缩文件（gzip）", en: "Compress files (gzip)" },
  gunzip: { zh: "解压文件（gunzip）", en: "Extract files (gunzip)" },
  echo: { zh: "输出文本（echo）", en: "Print text (echo)" },
  printf: { zh: "格式化输出文本（printf）", en: "Print formatted text (printf)" },
  pwd: { zh: "查看当前目录（pwd）", en: "Print working directory (pwd)" },
  stat: { zh: "查看文件信息（stat）", en: "Inspect file metadata (stat)" },
  file: { zh: "识别文件类型（file）", en: "Detect file type (file)" },
  open: { zh: "用系统应用打开（open）", en: "Open with system app (open)" },
};

const SCRIPT_RUNNERS = new Set(["npm", "pnpm", "yarn", "bun"]);
const PLAIN_SCRIPTS = new Set(["build", "dev", "lint", "start", "test", "typecheck"]);

/** The project's own script a package manager runs ("npm run build"), or undefined. */
function projectScript(leaf: string, args: readonly string[]) {
  if (!SCRIPT_RUNNERS.has(leaf)) return undefined;
  const [first, second] = args.filter((arg) => !arg.startsWith("-"));
  const name =
    first === "run" || first === "run-script"
      ? second
      : first && PLAIN_SCRIPTS.has(first)
        ? first
        : undefined;
  return name && /^[\w:.-]{1,40}$/.test(name) ? name : undefined;
}

export function describeProgram(program: string, args: readonly string[] = []): ProgramLabel {
  const leaf = (program.replaceAll("\\", "/").split("/").at(-1) ?? program)
    .replace(/\.(?:exe|cmd|bat)$/i, "")
    .toLowerCase();
  const script = projectScript(leaf, args);
  if (script)
    return {
      known: true,
      zh: `运行项目自带的脚本 ${script}（${leaf}）`,
      en: `Run the project's “${script}” script (${leaf})`,
    };
  const known = COMMON_PROGRAMS[leaf];
  if (known) return { known: true, ...known };
  return {
    known: false,
    zh: `运行一个 Pi Bot 不认识的程序 ${leaf || program}`,
    en: `Run a program Pi Bot does not recognize (${leaf || program})`,
  };
}
