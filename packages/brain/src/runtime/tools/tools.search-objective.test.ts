import { describe, expect, it } from "vitest";
import { createToolDefinitions, parseTool } from "./tools.ts";

const registry = { specs: {}, groups: [] };
const webSearch = (searchObjective?: boolean) =>
  createToolDefinitions(registry, searchObjective).find((tool) => tool.name === "web_search");

describe("web_search objective", () => {
  it("leaves the schema of every other search service exactly as it was", () => {
    expect(webSearch()?.parameters).toEqual({
      type: "object",
      properties: {
        query: { type: "string", minLength: 1, maxLength: 2000 },
        count: { type: "integer", minimum: 1, maximum: 10 },
      },
      required: ["query"],
      additionalProperties: false,
    });
    expect(webSearch(false)).toEqual(webSearch());
  });

  it("adds one optional line for Keenable and nothing else changes", () => {
    const base = createToolDefinitions(registry);
    const withObjective = createToolDefinitions(registry, true);
    expect(withObjective.map((tool) => tool.name)).toEqual(base.map((tool) => tool.name));
    const changed = withObjective.filter(
      (tool, i) => JSON.stringify(tool) !== JSON.stringify(base[i]),
    );
    expect(changed.map((tool) => tool.name)).toEqual(["web_search"]);
    const parameters = changed[0]?.parameters as {
      properties: { objective: { description: string } };
      required: string[];
    };
    expect(parameters.required).toEqual(["query"]);
    expect(parameters.properties.objective.description).not.toContain("\n");
  });

  it("parses a call with or without an objective", () => {
    const call = (input: Record<string, unknown>) =>
      parseTool({ id: "1", tool: "web_search", input }, registry);
    expect(call({ query: "q" })).toEqual({ tool: "web_search", args: { query: "q" } });
    expect(call({ query: "q", objective: "x" })).toEqual({
      tool: "web_search",
      args: { query: "q", objective: "x" },
    });
  });
});
