import { spawn } from "node:child_process";

export async function packageCommand(program: string, args: string[], cwd?: string) {
  let command = program;
  let commandArgs = args;
  let shell = false;
  if (process.platform === "win32" && program === "pnpm") {
    const execPath = process.env.npm_execpath;
    if (execPath && /\.(?:c|m)?js$/iu.test(execPath)) {
      command = process.execPath;
      commandArgs = [execPath, ...args];
    } else {
      command = "pnpm.cmd";
      shell = true;
    }
  }
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command, commandArgs, {
      cwd,
      stdio: "inherit",
      shell,
      signal: AbortSignal.timeout(600_000),
    });
    child.once("error", reject);
    child.once("close", (code) =>
      code === 0 ? resolve() : reject(new Error(`runner_build_command_failed:${code ?? "signal"}`)),
    );
  });
}
