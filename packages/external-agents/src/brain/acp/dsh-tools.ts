// DeepSeek Harness's ACP bridge reports every tool call as kind "other", titled with the tool's
// own name. Pi Bot judges permission requests, shows steps and lists changed files by kind, so
// its built-in tools get the kind they are, and their bare name ("bash", "read") gives way to the
// command or path in rawInput, as with OpenCode's empty titles. Any other name (MCP tools such as
// `mcp__pibot__…`, subagents) stays "other" with its title. `str_replace_editor` is left
// out: its `command` argument ("view", "create") is not a shell command and is judged as one.
import type { SessionUpdate, ToolKind } from "@pibot/acp-schemas";

const DSH_TOOL_KINDS: Readonly<Record<string, ToolKind>> = {
  bash: "execute",
  pwsh: "execute",
  write: "edit",
  edit: "edit",
  apply_patch: "edit",
  read: "read",
  read_image: "read",
  glob: "search",
  grep: "search",
  web_fetch: "fetch",
  web_search: "fetch",
};

export function withDshToolKind(update: SessionUpdate): SessionUpdate {
  if (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update")
    return update;
  const title = update.title ?? "";
  if (!Object.hasOwn(DSH_TOOL_KINDS, title)) return update;
  const kind = update.kind && update.kind !== "other" ? update.kind : DSH_TOOL_KINDS[title];
  return { ...update, kind, title: "" };
}
