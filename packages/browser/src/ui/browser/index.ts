// Public surface for T13's side pane (and the chat title bar): the view and the activity hook.
export {
  BrowserPane,
  type BrowserPaneAgent,
  type BrowserPaneProps,
} from "./pane/BrowserPane.tsx";
export { type BrowserActivity, useBrowserActivity } from "./pane/use-browser-activity.ts";
