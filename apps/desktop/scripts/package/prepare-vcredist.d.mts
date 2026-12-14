export declare const VCREDIST_VERSION: string;
export declare const VCREDIST_CRT_VERSION: string;
export declare const VCREDIST_ASSETS: Readonly<
  Record<
    string,
    {
      archive: string;
      url: string;
      archiveSha256: string;
      archiveSize: number;
      entry: string;
      dllName: string;
      dllSha256: string;
      dllSize: number;
    }
  >
>;
export declare function preparedVcRedistPath(desktop: string, arch: string): string;
export declare function prepareVcRedist(desktop: string, arch: string): Promise<string>;
export declare function installBundledVcRedist(
  appOutDir: string,
  desktop: string,
  arch: string,
): Promise<string>;
