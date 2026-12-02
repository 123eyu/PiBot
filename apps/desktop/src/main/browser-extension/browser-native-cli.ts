// Standalone helper-Node entry for the browser native-messaging host.
// Windows GUI-subsystem Electron executables (RunAsNode=false) cannot reliably relay binary
// native-messaging stdio pipes; running on the bundled console Node avoids booting Chromium too.
import { startBrowserNativeEntry } from "./browser-native-entry.ts";

void startBrowserNativeEntry({
  env: process.env,
  dev: typeof __PIBOT_DEV_BUILD__ !== "undefined" && __PIBOT_DEV_BUILD__,
}).then(
  // Exit explicitly: the browser keeps stdin open, so a host whose Pi Bot quit or restarted would
  // otherwise stay alive, and the extension, which reconnects only when the host exits, would stay
  // attached to it until the browser restarts.
  (code) => process.exit(code),
  () => process.exit(1),
);
