# Pi Bot's window driver (macOS and Linux)

Pi Bot reads windows and acts in them through Cua Driver. This folder holds what turns the official
0.71.1 into the one Pi Bot ships:

| Target | File | In the app |
|---|---|---|
| `darwin-arm64`, `darwin-x64` | the program `cua-driver`, for one architecture | `Contents/Resources/cua-driver`; Pi Bot starts it |
| `linux-x64`, `linux-arm64` | the library `libcua_driver_sdk.so` | in `@trycua/cua-driver-linux-<arch>-gnu`, in the place of the official one; Pi Bot loads it |

Windows, the JavaScript of `@trycua/cua-driver` and `cua_driver_node_runtime.node` stay official
everywhere. The JavaScript checks the library's interface when it loads it, so a fork that changes the
crates `cua-driver-sdk` or `cua-driver-contract` does not fit it any more.

- `manifest.json`: version, upstream commit of https://github.com/trycua/cua (MIT), the commit of Pi
  Bot's public fork that carries the changes on top of it and, per target, the size and hash of the
  file. `code`, for Macs, covers the program's sections only, so it also fits the program inside a
  signed app. `null` means that the target has to carry Pi Bot's file but none is pinned yet: a release
  build stops, a test build takes the official file.

What the fork changes: reads of a window say what they could not read, a click can select several
rows (`also_select`), `press_key` can repeat (`repeat`), keys are refused when the keyboard is in
another window, and background work switches between windows faster. A click in another window of the
front app gives the keyboard back, `set_value` can write only over an expected text
(`expected_value`), a sheet that covers a control is named, and an action that may have happened is
reported as uncertain, not as refused. Two options are off unless a call asks for them:
`rows_in_view_only` when reading a window, `reveal_only` when scrolling. The version stays 0.71.1.

`build.sh` builds the file for one target from the fork's commit, and signs it for a Mac.

The pinned programs for the Mac were built with `build.sh` on macOS 27.3 (26C62) with Xcode 27.3 (27C47,
macOS SDK 27.3) and Rust 1.97.1, from the commit in `manifest.json`. They name the upstream commit as
their source. To build with the same mark, set
`CUA_DRIVER_GIT_SHA=253215ed09f46baa91eb81ac35eeee7c9fe0ade9`.

## Packaging

`PIBOT_CUA_DRIVER_DIR` names the folder with `<target>/<file>`; without it the packager looks
in `.cache/pibot-cua-driver/<first 12 characters of the fork's commit>/`. The file itself is never
committed. A target in the manifest may also name a `url` (https) that the packager fetches the file
from when the folder lacks it; the pinned hash decides either way. A release fails when a pinned file is missing or differs; a test build warns and takes
the official file. `PIBOT_CUA_DRIVER=official` takes the official file on purpose. Targets without an
entry always get the official file. The licence text in the app follows the file it carries.

A development build prepares the same file: `node apps/desktop/scripts/package/prepare-cua-daemon.mjs`.

`"unpublished": true` under `source` means that the commit is not in the public fork yet. The licence
text then says so instead of naming a link, and a release build stops until the commit is public and
the line is gone.

## A new file

1. `build.sh <empty folder> <target>`, on a Mac. It needs Rust through rustup, Xcode's command line
   tools and network access. For Linux also cargo-zigbuild, zig and `PIBOT_LINUX_LIBS`: a folder of
   that architecture with `lib/` (`libX11.so`, `libXi.so`, `libxkbcommon.so`, only linked against) and
   `pc/` (`x11.pc`, `xi.pc`, `xtst.pc`).
2. Put the size and hashes it prints into `manifest.json`.
3. Package, and test the app that carries it: a new build is a new file, even from the same source.

`build.sh` replaces the builder's own folders in the file's messages and stops if any is left.
