import { checkConnectorSchema } from "./connector-schema-check.ts";
import { matchesFormat } from "./connector-schema-formats.ts";
import {
  isMultipleOf,
  isPlainSchemaObject,
  type JsonSchemaNode,
} from "./connector-schema-helpers.ts";

// Deliberately bounded JSON Schema subset. Unknown assertion keywords must not
// silently disappear before approval; unsupported schemas are never dispatched.
export class ConnectorSchemaError extends Error {
  readonly code: "connector_schema_unsupported" | "connector_args_invalid";
  constructor(code: "connector_schema_unsupported" | "connector_args_invalid") {
    super(code);
    this.code = code;
  }
}

function unsupported(): never {
  throw new ConnectorSchemaError("connector_schema_unsupported");
}

export function validateConnectorArgs(schema: unknown, args: Record<string, unknown>): void {
  const { root, resolvedRefs, compiledPatterns } = checkConnectorSchema(schema, unsupported);

  let steps = 0;
  function tick(): void {
    if (++steps > 20_000) throw new ConnectorSchemaError("connector_args_invalid");
  }
  function equal(a: unknown, b: unknown): boolean {
    tick();
    if (a === b) return true;
    if (Array.isArray(a) && Array.isArray(b))
      return a.length === b.length && a.every((entry, index) => equal(entry, b[index]));
    if (isPlainSchemaObject(a) && isPlainSchemaObject(b)) {
      const keys = Object.keys(a);
      return (
        keys.length === Object.keys(b).length &&
        keys.every((key) => Object.hasOwn(b, key) && equal(a[key], b[key]))
      );
    }
    return false;
  }

  function matches(s: JsonSchemaNode, value: unknown, depth = 0): boolean {
    tick();
    if (depth > 40) throw new ConnectorSchemaError("connector_args_invalid");
    if (typeof s === "boolean") return s;
    if (typeof s.$ref === "string") {
      const target = resolvedRefs.get(s.$ref);
      if (target === undefined || !matches(target, value, depth + 1)) return false;
    }
    const isType = (type: string) => {
      if (type === "null") return value === null;
      if (type === "object") return isPlainSchemaObject(value);
      if (type === "array") return Array.isArray(value);
      if (type === "integer") return typeof value === "number" && Number.isInteger(value);
      return typeof value === type;
    };
    if (
      s.type !== undefined &&
      !(Array.isArray(s.type) ? s.type : [s.type]).some((t) => isType(String(t)))
    )
      return false;
    if (s.enum && !(s.enum as unknown[]).some((entry) => equal(entry, value))) return false;
    if (Object.hasOwn(s, "const") && !equal(s.const, value)) return false;
    const test = (child: JsonSchemaNode) => matches(child, value, depth + 1);
    if (s.allOf && !(s.allOf as JsonSchemaNode[]).every(test)) return false;
    if (s.anyOf && !(s.anyOf as JsonSchemaNode[]).some(test)) return false;
    if (s.oneOf && (s.oneOf as JsonSchemaNode[]).filter(test).length !== 1) return false;
    if (s.not !== undefined && test(s.not as JsonSchemaNode)) return false;
    if (s.if !== undefined) {
      if (test(s.if as JsonSchemaNode)) {
        if (s.then !== undefined && !test(s.then as JsonSchemaNode)) return false;
      } else if (s.else !== undefined && !test(s.else as JsonSchemaNode)) {
        return false;
      }
    }
    if (typeof value === "string") {
      if (s.minLength !== undefined || s.maxLength !== undefined) {
        const length = [...value].length;
        if (s.minLength !== undefined && length < Number(s.minLength)) return false;
        if (s.maxLength !== undefined && length > Number(s.maxLength)) return false;
      }
      if (typeof s.format === "string" && !matchesFormat(s.format, value)) return false;
      if (typeof s.pattern === "string" && !compiledPatterns.get(s.pattern)?.test(value))
        return false;
    }
    if (typeof value === "number") {
      if (!Number.isFinite(value)) return false;
      if (s.minimum !== undefined && value < Number(s.minimum)) return false;
      if (s.maximum !== undefined && value > Number(s.maximum)) return false;
      if (s.exclusiveMinimum !== undefined && value <= Number(s.exclusiveMinimum)) return false;
      if (s.exclusiveMaximum !== undefined && value >= Number(s.exclusiveMaximum)) return false;
      if (s.multipleOf !== undefined && !isMultipleOf(value, Number(s.multipleOf))) return false;
    }
    if (Array.isArray(value)) {
      if (s.minItems !== undefined && value.length < Number(s.minItems)) return false;
      if (s.maxItems !== undefined && value.length > Number(s.maxItems)) return false;
      if (s.uniqueItems === true) {
        for (let i = 0; i < value.length; i += 1)
          for (let j = i + 1; j < value.length; j += 1) if (equal(value[i], value[j])) return false;
      }
      if (Array.isArray(s.prefixItems)) {
        const prefix = s.prefixItems as JsonSchemaNode[];
        for (let i = 0; i < Math.min(value.length, prefix.length); i += 1)
          if (!matches(prefix[i] as JsonSchemaNode, value[i], depth + 1)) return false;
        if (s.items !== undefined && !Array.isArray(s.items))
          for (let i = prefix.length; i < value.length; i += 1)
            if (!matches(s.items as JsonSchemaNode, value[i], depth + 1)) return false;
      } else if (Array.isArray(s.items)) {
        const tuple = s.items as JsonSchemaNode[];
        for (let i = 0; i < Math.min(value.length, tuple.length); i += 1)
          if (!matches(tuple[i] as JsonSchemaNode, value[i], depth + 1)) return false;
        if (s.additionalItems !== undefined)
          for (let i = tuple.length; i < value.length; i += 1)
            if (!matches(s.additionalItems as JsonSchemaNode, value[i], depth + 1)) return false;
      } else if (s.items !== undefined) {
        if (!value.every((v) => matches(s.items as JsonSchemaNode, v, depth + 1))) return false;
      }
      if (s.contains !== undefined) {
        let count = 0;
        for (const item of value)
          if (matches(s.contains as JsonSchemaNode, item, depth + 1)) count += 1;
        const min = s.minContains !== undefined ? Number(s.minContains) : 1;
        if (count < min) return false;
        if (s.maxContains !== undefined && count > Number(s.maxContains)) return false;
      }
    }
    if (isPlainSchemaObject(value)) {
      const keys = Object.keys(value);
      if (s.minProperties !== undefined && keys.length < Number(s.minProperties)) return false;
      if (s.maxProperties !== undefined && keys.length > Number(s.maxProperties)) return false;
      if (s.required && !(s.required as string[]).every((key) => Object.hasOwn(value, key)))
        return false;
      if (s.propertyNames !== undefined)
        for (const key of keys)
          if (!matches(s.propertyNames as JsonSchemaNode, key, depth + 1)) return false;
      if (s.dependentRequired) {
        for (const [prop, reqs] of Object.entries(s.dependentRequired as Record<string, string[]>))
          if (Object.hasOwn(value, prop) && !reqs.every((key) => Object.hasOwn(value, key)))
            return false;
      }
      if (s.dependentSchemas) {
        for (const [prop, dep] of Object.entries(
          s.dependentSchemas as Record<string, JsonSchemaNode>,
        ))
          if (Object.hasOwn(value, prop) && !test(dep)) return false;
      }
      if (s.dependencies) {
        for (const [prop, dep] of Object.entries(
          s.dependencies as Record<string, string[] | JsonSchemaNode>,
        )) {
          if (!Object.hasOwn(value, prop)) continue;
          if (Array.isArray(dep)) {
            if (!dep.every((key) => Object.hasOwn(value, key))) return false;
          } else if (!test(dep)) {
            return false;
          }
        }
      }
      const properties = (s.properties ?? {}) as Record<string, JsonSchemaNode>;
      for (const key of keys) {
        const child = Object.hasOwn(properties, key) ? properties[key] : s.additionalProperties;
        if (child !== undefined && !matches(child as JsonSchemaNode, value[key], depth + 1))
          return false;
      }
    }
    return true;
  }

  if (!matches(root, args)) throw new ConnectorSchemaError("connector_args_invalid");
}
