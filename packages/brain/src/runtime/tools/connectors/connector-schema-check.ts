import { isValidFormatName } from "./connector-schema-formats.ts";
import {
  compileSafePattern,
  isPlainSchemaObject,
  type JsonSchemaNode,
  resolveLocalPointer,
} from "./connector-schema-helpers.ts";

const annotations = new Set([
  "title",
  "description",
  "default",
  "examples",
  "$comment",
  "$schema",
  "$id",
  "id",
  "readOnly",
  "writeOnly",
  "deprecated",
  "contentEncoding",
  "contentMediaType",
]);

const supportedSchemas = new Set([
  "http://json-schema.org/draft-07/schema",
  "http://json-schema.org/draft-07/schema#",
  "https://json-schema.org/draft-07/schema",
  "https://json-schema.org/draft-07/schema#",
  "http://json-schema.org/draft/2020-12/schema",
  "http://json-schema.org/draft/2020-12/schema#",
  "https://json-schema.org/draft/2020-12/schema",
  "https://json-schema.org/draft/2020-12/schema#",
]);

const keywords = new Set([
  "type",
  "properties",
  "required",
  "additionalProperties",
  "propertyNames",
  "dependentRequired",
  "dependentSchemas",
  "dependencies",
  "items",
  "prefixItems",
  "additionalItems",
  "contains",
  "minContains",
  "maxContains",
  "uniqueItems",
  "enum",
  "const",
  "format",
  "pattern",
  "minLength",
  "maxLength",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "minItems",
  "maxItems",
  "minProperties",
  "maxProperties",
  "allOf",
  "anyOf",
  "oneOf",
  "not",
  "if",
  "then",
  "else",
  "$defs",
  "definitions",
  "$ref",
]);

const types = new Set(["object", "array", "string", "number", "integer", "boolean", "null"]);
const schemaMapKeys = new Set(["$defs", "definitions", "properties", "dependentSchemas"]);
const singleSchemaKeys = new Set([
  "additionalProperties",
  "additionalItems",
  "propertyNames",
  "contains",
  "not",
  "if",
  "then",
  "else",
]);
const schemaArrayKeys = new Set(["prefixItems", "allOf", "anyOf", "oneOf"]);

export interface CheckedConnectorSchema {
  root: JsonSchemaNode;
  resolvedRefs: Map<string, JsonSchemaNode>;
  compiledPatterns: Map<string, RegExp>;
}

export function checkConnectorSchema(
  schema: unknown,
  unsupported: () => never,
): CheckedConnectorSchema {
  let nodes = 0;
  const checkedObjects = new WeakSet<object>();
  const resolvedRefs = new Map<string, JsonSchemaNode>();
  const compiledPatterns = new Map<string, RegExp>();

  function resolveCachedRef(ref: string): { target: JsonSchemaNode; depth: number } {
    const resolved = resolveLocalPointer(schema, ref);
    if (!resolved) unsupported();
    resolvedRefs.set(ref, resolved.target);
    return resolved;
  }

  function assertNoDirectRefCycle(start: Record<string, unknown>, initialRef: string): void {
    const seen = new Set<object>([start]);
    let ref: string | undefined = initialRef;
    while (ref !== undefined) {
      const { target } = resolveCachedRef(ref);
      if (!isPlainSchemaObject(target)) return;
      if (seen.has(target)) unsupported();
      seen.add(target);
      ref = typeof target.$ref === "string" ? target.$ref : undefined;
    }
  }

  function check(value: unknown, depth = 0): asserts value is JsonSchemaNode {
    if (typeof value === "boolean") return;
    if (!isPlainSchemaObject(value)) unsupported();
    if (checkedObjects.has(value)) return;
    if (++nodes > 2000 || depth > 24) unsupported();
    checkedObjects.add(value);
    for (const [key, entry] of Object.entries(value)) {
      // Vendor extensions (`x-…`, e.g. GitHub's `x-mcp-header`) are annotations by convention and
      // never constrain a value; rejecting them refused every call to GitHub's search tools and
      // broke the owner's routine connection trigger (2026-11-01).
      if (key.startsWith("x-")) continue;
      if (annotations.has(key)) {
        if (key === "$schema" && (typeof entry !== "string" || !supportedSchemas.has(entry)))
          unsupported();
        continue;
      }
      if (!keywords.has(key)) unsupported();
      if (key === "$ref") {
        if (typeof entry !== "string") unsupported();
        const { target, depth: targetDepth } = resolveCachedRef(entry);
        assertNoDirectRefCycle(value, entry);
        check(target, targetDepth);
      } else if (schemaMapKeys.has(key)) {
        if (!isPlainSchemaObject(entry)) unsupported();
        for (const child of Object.values(entry)) check(child, depth + 1);
      } else if (singleSchemaKeys.has(key)) {
        check(entry, depth + 1);
      } else if (key === "items") {
        if (Array.isArray(entry)) {
          if (entry.length > 100 || Object.hasOwn(value, "prefixItems")) unsupported();
          for (const child of entry) check(child, depth + 1);
        } else {
          check(entry, depth + 1);
        }
      } else if (schemaArrayKeys.has(key)) {
        if (!Array.isArray(entry) || !entry.length || entry.length > 100) unsupported();
        for (const child of entry) check(child, depth + 1);
      } else if (key === "type") {
        const list = Array.isArray(entry) ? entry : [entry];
        if (!list.length || list.some((kind) => typeof kind !== "string" || !types.has(kind)))
          unsupported();
      } else if (key === "required") {
        if (!Array.isArray(entry) || entry.some((name) => typeof name !== "string")) unsupported();
      } else if (key === "dependentRequired") {
        if (!isPlainSchemaObject(entry)) unsupported();
        for (const reqs of Object.values(entry))
          if (!Array.isArray(reqs) || reqs.some((name) => typeof name !== "string")) unsupported();
      } else if (key === "dependencies") {
        if (!isPlainSchemaObject(entry)) unsupported();
        for (const dep of Object.values(entry)) {
          if (Array.isArray(dep)) {
            if (dep.some((name) => typeof name !== "string")) unsupported();
          } else check(dep, depth + 1);
        }
      } else if (key === "enum") {
        if (!Array.isArray(entry) || !entry.length) unsupported();
      } else if (key === "uniqueItems") {
        if (typeof entry !== "boolean") unsupported();
      } else if (key === "format") {
        if (typeof entry !== "string" || !isValidFormatName(entry)) unsupported();
      } else if (key === "pattern") {
        if (typeof entry !== "string") unsupported();
        if (!compiledPatterns.has(entry)) {
          const compiled = compileSafePattern(entry);
          if (!compiled) unsupported();
          compiledPatterns.set(entry, compiled);
        }
      } else if (key === "multipleOf") {
        if (typeof entry !== "number" || !Number.isFinite(entry) || entry <= 0) unsupported();
      } else if (key !== "const") {
        if (typeof entry !== "number" || !Number.isFinite(entry)) unsupported();
        if (
          (key.startsWith("min") || key.startsWith("max")) &&
          !["minimum", "maximum"].includes(key) &&
          (!Number.isSafeInteger(entry) || entry < 0)
        )
          unsupported();
      }
    }
  }

  check(schema);
  return { root: schema, resolvedRefs, compiledPatterns };
}
