// Douyin as a built-in plugin: the pinned official CLI behind fixed MCP tools. Pi Bot's connection
// runtime decides where this server runs; it can sign in only outside the sandbox, which the
// person allows with the connection's own "Run outside the sandbox (as you)" native confirmation.
import { serveStdio } from "@pibot/plugin-sdk";
import { createDouyinDispatcher } from "./dispatcher.ts";
import { createDouyinService } from "./service.ts";
import { douyinTools } from "./tools.ts";

await serveStdio({
  id: "douyin",
  open: async ({ host }) => {
    const service = createDouyinService({ host });
    const call = createDouyinDispatcher(service, host);
    return {
      listTools: async () => ({ tools: [...douyinTools] }),
      onToolsChanged: () => () => undefined,
      callTool: async ({ tool, args, signal }) => call(tool, args, signal),
      close: async () => undefined,
    };
  },
});
