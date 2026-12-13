import { createRequire } from "node:module";

// The current pure baseline functions use TypeScript syntax beyond Node's native stripping.
// Use the same Jiti loader as the existing eval suites; no app launch or dependency install.
try {
  const desktop = createRequire(new URL("../../apps/desktop/package.json", import.meta.url));
  const vite = createRequire(desktop.resolve("vite/package.json"));
  const { createJiti } = vite("jiti");
  const loader = createJiti(import.meta.url, { fsCache: false });
  const { main } = (await loader.import("./main.ts")) as typeof import("./main.ts");
  process.exitCode = await main(process.argv.slice(2));
} catch {
  // Diagnostics may originate in provider code. Do not echo an exception that could carry a key.
  console.error(
    "Jev evaluation could not complete / Jev 评测无法完成；请检查参数、预算锁和报告目录。",
  );
  process.exitCode = 1;
}
