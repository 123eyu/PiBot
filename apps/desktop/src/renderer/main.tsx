import { hostPlatform } from "@pibot/renderer-kit/platform";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import "@pibot/ui/tokens.css";
import "@pibot/ui/scrollbars.css";
// The "Bot at work" glow, cursor and pill over the Bot browser picture.
import "@pibot/ui/agent-overlay.css";
import "./window-titlebar.css";
import { RendererBoundary, RendererRecovery } from "./app/renderer-recovery.tsx";
import { readStartupDisplay } from "./app/startup-read.ts";
import {
  CachedStartupScreen,
  resolveStartupLanguage,
  StartupPlaceholder,
} from "./app/startup-screen.tsx";
import { hasTitleStrip, WindowTitleBar } from "./features/window-titlebar/WindowTitleBar.tsx";

const element = document.getElementById("root");
if (!element) throw new Error("Missing renderer root");
const platform = hostPlatform();
if (platform === "win32" || platform === "linux") {
  document.documentElement.dataset.platform = platform;
}
const root = createRoot(element);
const takeover = window.location.hash === "#browser-takeover";
const quickAsk = window.location.hash === "#quick-ask";
if (takeover) {
  const { TakeoverToolbar } = await import("@pibot/browser/ui");
  root.render(<TakeoverToolbar />);
} else if (quickAsk) {
  const { QuickAskSurface } = await import("./features/quick-ask/QuickAskSurface.tsx");
  root.render(<QuickAskSurface />);
} else {
  const strip = hasTitleStrip();
  if (strip) document.documentElement.dataset.titleStrip = "";
  flushSync(() =>
    root.render(
      <RendererBoundary language={resolveStartupLanguage("system", navigator.language)}>
        {strip && <WindowTitleBar />}
        <StartupPlaceholder systemLocale={navigator.language} labels={null} />
      </RendererBoundary>,
    ),
  );
  // Main serves these before it evaluates its role graph, so the deadline only bounds a
  // stalled main process (loading the translation tables for the labels included); the blank
  // starting page is already up meanwhile.
  const { snapshot, systemLocale, labels } = await readStartupDisplay(
    window.pibotStartup,
    navigator.language,
    1500,
  );
  const language = resolveStartupLanguage(snapshot?.language ?? "system", systemLocale);
  // Only the bounded initial read supplies this display; late IPC replies cannot replace App.
  flushSync(() =>
    root.render(
      <RendererBoundary language={language}>
        {strip && <WindowTitleBar />}
        {snapshot && labels ? (
          <CachedStartupScreen snapshot={snapshot} labels={labels} systemLocale={systemLocale} />
        ) : (
          <StartupPlaceholder systemLocale={systemLocale} labels={labels} />
        )}
      </RendererBoundary>,
    ),
  );
  // The App graph is evaluated after the cached frame so it cannot delay it. It renders only once
  // the GUI main process has registered the handlers it calls; an older or
  // test main without that gate answers with an error, which only means "already ready".
  const app = await Promise.all([
    import("./app/App.tsx"),
    window.pibotStartup?.ready().catch(() => {}),
  ]).catch(() => null);
  const App = app?.[0].App;
  root.render(
    <RendererBoundary language={language}>
      {strip && <WindowTitleBar />}
      {App ? (
        <App snapshot={snapshot} systemLocale={systemLocale} />
      ) : (
        <RendererRecovery language={language} fault="bootstrap_error" />
      )}
    </RendererBoundary>,
  );
}
