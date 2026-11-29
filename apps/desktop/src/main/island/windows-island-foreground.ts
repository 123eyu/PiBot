import { execFile } from "node:child_process";
import { win32 } from "node:path";
import type { Logger } from "@pibot/observability";

const MAX_INT64 = 0x7fff_ffff_ffff_ffffn;

function parseHwnd(value: string | undefined): string {
  if (!value || !/^[1-9][0-9]{0,18}$/.test(value)) return "0";
  const parsed = BigInt(value);
  return parsed > 0n && parsed <= MAX_INT64 ? value : "0";
}

/**
 * Windows lets a child spawned by the foreground process pass activation to the attached GUI and
 * restore/raise its verified HWND directly. Uses in-memory Reflection.Emit P/Invoke instead of
 * `Add-Type` so no C# compiler (`csc.exe`), temp files, or PowerShell cmdlet modules are loaded.
 */
export async function grantIslandForeground(
  systemRoot: string | undefined,
  pid: number,
  signal: AbortSignal,
  hwnd?: string,
  logger?: Pick<Logger, "info" | "warn">,
): Promise<void> {
  if (
    !systemRoot ||
    !win32.isAbsolute(systemRoot) ||
    !Number.isSafeInteger(pid) ||
    pid <= 0 ||
    pid > 0xffffffff ||
    signal.aborted
  )
    return;
  const hwndLiteral = parseHwnd(hwnd);
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)",
    "try {",
    "  $asm = [AppDomain]::CurrentDomain.DefineDynamicAssembly([Reflection.AssemblyName]::new('PiBotIslandWin32'), [Reflection.Emit.AssemblyBuilderAccess]::Run)",
    "  $mod = $asm.DefineDynamicModule('M')",
    "  $tb = $mod.DefineType('U32', 'Public,Abstract,Sealed')",
    "  $attrs = [Reflection.MethodAttributes]'Public,Static,PinvokeImpl'",
    "  $cc = [Runtime.InteropServices.CallingConvention]::Winapi",
    "  $cs = [Runtime.InteropServices.CharSet]::Unicode",
    "  function Def($name, $ret, [Type[]]$params) {",
    "    $m = $tb.DefinePInvokeMethod($name, 'user32.dll', $attrs, [Reflection.CallingConventions]::Standard, $ret, $params, $cc, $cs)",
    "    $m.SetImplementationFlags([Reflection.MethodImplAttributes]::PreserveSig)",
    "  }",
    "  Def 'AllowSetForegroundWindow' ([bool]) @([uint32])",
    "  Def 'IsWindow' ([bool]) @([IntPtr])",
    "  Def 'IsWindowVisible' ([bool]) @([IntPtr])",
    "  Def 'IsIconic' ([bool]) @([IntPtr])",
    "  Def 'ShowWindowAsync' ([bool]) @([IntPtr], [int])",
    "  Def 'BringWindowToTop' ([bool]) @([IntPtr])",
    "  Def 'SetForegroundWindow' ([bool]) @([IntPtr])",
    "  Def 'SetWindowPos' ([bool]) @([IntPtr], [IntPtr], [int], [int], [int], [int], [uint32])",
    "  Def 'GetWindowThreadProcessId' ([uint32]) @([IntPtr], [uint32].MakeByRefType())",
    "  $u32 = $tb.CreateType()",
    `  $targetPid = [uint32]${pid}`,
    "  $allowed = [bool]$u32::AllowSetForegroundWindow($targetPid)",
    `  $hwndVal = [int64]${hwndLiteral}`,
    "  $windowValid = $false",
    "  $shown = $false",
    "  $foreground = $false",
    "  if ($hwndVal -gt 0) {",
    "    $h = [IntPtr]::new($hwndVal)",
    "    if ($u32::IsWindow($h)) {",
    "      $ownerPid = [uint32]0",
    "      [void]$u32::GetWindowThreadProcessId($h, [ref]$ownerPid)",
    "      if ($ownerPid -eq $targetPid) {",
    "        $windowValid = $true",
    "        if ($u32::IsIconic($h)) { [void]$u32::ShowWindowAsync($h, 9) }",
    "        elseif (-not $u32::IsWindowVisible($h)) { [void]$u32::ShowWindowAsync($h, 5) }",
    "        for ($i = 0; $i -lt 12; $i++) {",
    "          if ($u32::IsWindowVisible($h) -and -not $u32::IsIconic($h)) { break }",
    "          [Threading.Thread]::Sleep(15)",
    "        }",
    "        $shown = [bool]($u32::IsWindowVisible($h) -and -not $u32::IsIconic($h))",
    "        if ($shown) {",
    "          [void]$u32::BringWindowToTop($h)",
    "          $foreground = [bool]$u32::SetForegroundWindow($h)",
    "          if (-not $foreground) {",
    "            [void]$u32::SetWindowPos($h, [IntPtr]::new(-1), 0, 0, 0, 0, [uint32]0x0043)",
    "            [void]$u32::SetWindowPos($h, [IntPtr]::new(-2), 0, 0, 0, 0, [uint32]0x0043)",
    "            $foreground = [bool]$u32::SetForegroundWindow($h)",
    "          }",
    "        }",
    "      }",
    "    }",
    "  }",
    "  '{\"ok\":true,\"allowed\":' + $allowed.ToString().ToLowerInvariant() + ',\"windowValid\":' + $windowValid.ToString().ToLowerInvariant() + ',\"shown\":' + $shown.ToString().ToLowerInvariant() + ',\"foreground\":' + $foreground.ToString().ToLowerInvariant() + '}'",
    "} catch {",
    "  '{\"ok\":false}'",
    "}",
  ].join("\n");
  await new Promise<void>((resolve) => {
    execFile(
      win32.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        Buffer.from(script, "utf16le").toString("base64"),
      ],
      { signal, timeout: 8000, windowsHide: true, maxBuffer: 4096 },
      (error, stdout) => {
        if (logger && !signal.aborted) {
          const line = stdout?.trim();
          const detail = (() => {
            if (!line) return undefined;
            try {
              const parsed = JSON.parse(line) as {
                ok?: unknown;
                allowed?: unknown;
                windowValid?: unknown;
                shown?: unknown;
                foreground?: unknown;
              };
              if (typeof parsed.ok !== "boolean") return undefined;
              return {
                ok: parsed.ok,
                ...(typeof parsed.allowed === "boolean" ? { allowed: parsed.allowed } : {}),
                ...(typeof parsed.windowValid === "boolean"
                  ? { windowValid: parsed.windowValid }
                  : {}),
                ...(typeof parsed.shown === "boolean" ? { shown: parsed.shown } : {}),
                ...(typeof parsed.foreground === "boolean"
                  ? { foreground: parsed.foreground }
                  : {}),
              };
            } catch {
              return undefined;
            }
          })();
          const succeeded = !error && detail?.ok === true && (detail.foreground || detail.allowed);
          logger[succeeded ? "info" : "warn"](
            JSON.stringify({
              module: "live-island",
              event: "foreground_grant",
              platform: "win32",
              hasHwnd: hwndLiteral !== "0",
              ...(detail ?? { ok: false }),
            }),
          );
        }
        resolve();
      },
    );
  });
}
