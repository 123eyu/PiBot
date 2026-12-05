// Tool dispatch table for the Douyin built-in plugin.
import type { PluginHost } from "@pibot/plugin-sdk";
import type { DouyinResult } from "./cli.ts";
import { createDouyinLogin } from "./login.ts";
import { Blocked, type DouyinService, failure } from "./service.ts";

const reply = (result: DouyinResult) =>
  result.ok ? { ok: true, data: result.data, untrusted: true } : failure(result.code);

function rangeArgs(args: Record<string, unknown>) {
  return {
    ...(typeof args.count === "number" ? { count: args.count } : {}),
    ...(typeof args.before === "number" ? { maxTime: args.before } : {}),
  };
}

export function createDouyinDispatcher(
  service: DouyinService,
  host: Pick<PluginHost, "postChatNotice" | "updateChatNotice">,
  loginOptions?: Parameters<typeof createDouyinLogin>[2],
) {
  const login = createDouyinLogin(service, host, loginOptions);

  return async function call(tool: string, args: Record<string, unknown>, signal: AbortSignal) {
    try {
      switch (tool) {
        case "douyin_status": {
          const result = await service.run({ kind: "auth_status" }, signal);
          if (!result.ok) return failure(result.code);
          const status = result.data as {
            logged_in?: unknown;
            reauthorization_required?: unknown;
          };
          return {
            ok: true,
            ready: true,
            signedIn: status.logged_in === true && status.reauthorization_required !== true,
          };
        }
        case "douyin_login":
          return await login(args.force === true, signal);
        case "douyin_videos":
          return reply(await service.run({ kind: "video_list", ...rangeArgs(args) }, signal));
        case "douyin_video_text": {
          const videoId = typeof args.videoId === "string" ? args.videoId : "";
          if (!/^[1-9][0-9]{0,24}$/.test(videoId)) return failure("INVALID_ARGUMENT");
          return reply(await service.run({ kind: "video_text", videoId }, signal));
        }
        case "douyin_favorites":
          return reply(await service.run({ kind: "favorites", ...rangeArgs(args) }, signal));
        case "douyin_disconnect":
          return await service.disconnect(signal);
      }
      throw new Error("douyin_tool_unavailable");
    } catch (error) {
      if (error instanceof Blocked) return failure(error.message);
      throw error;
    }
  };
}
