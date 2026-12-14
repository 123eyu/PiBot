# Microsoft Visual C++ Runtime (`vcruntime140.dll`), Windows builds only

The Windows build of Pi Bot includes an unmodified app-local copy of `vcruntime140.dll` next to
`srt-win.exe` so the Windows native command sandbox works on computers without the system-wide
Microsoft Visual C++ Redistributable installed.

| File | Version | License | Source |
|---|---|---|---|
| `resources/app.asar.unpacked/node_modules/@anthropic-ai/sandbox-runtime/vendor/srt-win/<arch>/vcruntime140.dll` | Visual Studio 2022 17.14 (`14.44.35211`, CRT `14.44.35112`) | Microsoft Visual Studio Redistributable License (app-local deployment) | `download.visualstudio.microsoft.com` (`Microsoft.VC.14.44.17.14.CRT.Redist.{X64,ARM64}.base.vsix`) |

Pinned SHA-256 digests verified at build time and before runtime staging:

- x64 `vcruntime140.dll`: `d5e4d9a3e835fa679450145d6a7d94e36573a509317111904d9b3712c30d9066`
- arm64 `vcruntime140.dll`: `d8a8513921544569837e400d37cc71302819967ae6defa932266a7ecb41dbaf9`
