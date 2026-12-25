import type { Configuration } from "electron-builder";
import type { PackageMode } from "./package-options.ts";

type BeforePack = Exclude<Configuration["beforePack"], string | null | undefined>;
declare const prepare: (
  context: Parameters<BeforePack>[0],
  mode?: PackageMode,
) => ReturnType<BeforePack>;
export default prepare;
