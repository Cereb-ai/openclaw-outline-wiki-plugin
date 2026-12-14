// CP-6663 — SecretRef support for apiToken / endpoint / mcpEndpoint.
//
// The plugin config schema (both the static openclaw.plugin.json manifest and
// the runtime TypeBox schema published via defineToolPlugin) must accept a
// literal string OR an official OpenClaw SecretRef object:
//
//   { source: "env" | "file" | "exec" | "store", provider: string, id: string }
//
// Invalid values (wrong primitive, missing SecretRef fields, unknown source,
// extra properties, empty string) must be rejected. The manifest also
// declares the three paths in configContracts.secretInputs so OpenClaw knows
// where to resolve SecretRefs before invoking the plugin runtime.

import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import plugin from "../src/index";
import { getToolPluginMetadata } from "openclaw/plugin-sdk/tool-plugin";

const SECRET_FIELDS = ["apiToken", "endpoint", "mcpEndpoint"] as const;
const VALID_SOURCES = ["env", "file", "exec", "store"] as const;

const VALID_REF = {
  source: "env",
  provider: "default",
  id: "OUTLINE_API_TOKEN",
};

const manifest = JSON.parse(
  readFileSync(new URL("../openclaw.plugin.json", import.meta.url), "utf-8"),
);
const manifestSchema = manifest.configSchema;

const metadata = getToolPluginMetadata(plugin);
if (!metadata) throw new Error("plugin metadata is unavailable");
const runtimeSchema = JSON.parse(JSON.stringify(metadata.configSchema));

type Validator = (params: {
  schema: unknown;
  value: unknown;
  cacheKey?: string;
}) => { ok: boolean; errors?: unknown };

let cachedValidator: Validator | undefined;
let cacheCounter = 0;

async function validate(schema: unknown, value: unknown) {
  if (!cachedValidator) {
    const mod: any = await import(
      "../node_modules/openclaw/dist/schema-validator-B6lYLK9r.js"
    );
    cachedValidator =
      mod.n ??
      (Object.values(mod).find(
        (candidate: unknown) => typeof candidate === "function",
      ) as Validator);
  }
  if (!cachedValidator) throw new Error("schema validator unavailable");
  return cachedValidator({
    schema,
    value,
    cacheKey: `cp6663-${cacheCounter++}`,
  });
}

const SCHEMAS: Array<[name: string, schema: unknown]> = [
  ["manifest", manifestSchema],
  ["runtime", runtimeSchema],
];

describe("CP-6663: outline plugin SecretRef config schema", () => {
  describe("manifest configContracts.secretInputs", () => {
    test("declares apiToken / endpoint / mcpEndpoint with expected string", () => {
      const paths = manifest.configContracts?.secretInputs?.paths;
      expect(Array.isArray(paths)).toBe(true);
      expect(paths).toHaveLength(3);
      for (const field of SECRET_FIELDS) {
        expect(paths).toContainEqual({
          path: field,
          expected: "string",
        });
      }
    });
  });

  describe("accepts literal strings for the three secret fields", () => {
    test("empty config is valid (all three fields stay optional)", async () => {
      for (const [name, schema] of SCHEMAS) {
        const result = await validate(schema, {});
        expect(result.ok, `${name} empty config`).toBe(true);
      }
    });

    test("each field accepts a non-empty string", async () => {
      for (const [name, schema] of SCHEMAS) {
        for (const field of SECRET_FIELDS) {
          const result = await validate(schema, { [field]: "literal-value" });
          expect(result.ok, `${name} ${field}`).toBe(true);
        }
      }
    });

    test("all three fields accept strings together", async () => {
      const config = {
        apiToken: "inline-token",
        endpoint: "https://outline.example.test/api",
        mcpEndpoint: "https://outline.example.test/mcp",
      };
      for (const [name, schema] of SCHEMAS) {
        const result = await validate(schema, config);
        expect(result.ok, `${name} mixed config`).toBe(true);
      }
    });
  });

  describe("accepts valid SecretRef objects for the three secret fields", () => {
    test("each field accepts a valid SecretRef for every source", async () => {
      for (const [name, schema] of SCHEMAS) {
        for (const field of SECRET_FIELDS) {
          for (const source of VALID_SOURCES) {
            const ref = { ...VALID_REF, source };
            const result = await validate(schema, { [field]: ref });
            expect(
              result.ok,
              `${name} ${field} source=${source}: ${JSON.stringify(result.errors ?? "")}`,
            ).toBe(true);
          }
        }
      }
    });

    test("mixed literal strings and SecretRefs are accepted", async () => {
      const config = {
        apiToken: VALID_REF,
        endpoint: "https://outline.example.test/api",
        mcpEndpoint: { source: "file", provider: "mounted-json", id: "/outline/mcpEndpoint" },
      };
      for (const [name, schema] of SCHEMAS) {
        const result = await validate(schema, config);
        expect(result.ok, `${name} mixed config`).toBe(true);
      }
    });
  });

  describe("rejects invalid values for the three secret fields", () => {
    const invalidValues: Array<[label: string, value: unknown]> = [
      ["empty string", ""],
      ["number", 123],
      ["boolean", true],
      ["null", null],
      ["array", ["apiToken"]],
      ["empty object", {}],
      [
        "missing id",
        { source: "env", provider: "default" },
      ],
      [
        "missing provider",
        { source: "env", id: "OUTLINE_API_TOKEN" },
      ],
      [
        "missing source",
        { provider: "default", id: "OUTLINE_API_TOKEN" },
      ],
      [
        "unknown source",
        { source: "vault", provider: "default", id: "OUTLINE_API_TOKEN" },
      ],
      [
        "non-string id",
        { source: "env", provider: "default", id: 123 },
      ],
      [
        "non-string provider",
        { source: "env", provider: 123, id: "OUTLINE_API_TOKEN" },
      ],
      [
        "extra object property",
        { ...VALID_REF, extra: true },
      ],
    ];

    test("each field rejects every invalid value in both schemas", async () => {
      for (const [name, schema] of SCHEMAS) {
        for (const field of SECRET_FIELDS) {
          for (const [label, value] of invalidValues) {
            const result = await validate(schema, { [field]: value });
            expect(
              result.ok,
              `${name} ${field} ${label} must be rejected`,
            ).toBe(false);
          }
        }
      }
    });
  });

  describe("other config schema behavior is unchanged", () => {
    test("defaultCollectionId stays a plain string field", async () => {
      for (const [name, schema] of SCHEMAS) {
        const accepted = await validate(schema, {
          defaultCollectionId: "collection-id",
        });
        expect(accepted.ok, `${name} string defaultCollectionId`).toBe(true);
        const rejected = await validate(schema, {
          defaultCollectionId: VALID_REF,
        });
        expect(rejected.ok, `${name} SecretRef defaultCollectionId`).toBe(false);
      }
    });

    test("unknown top-level properties are still rejected", async () => {
      for (const [name, schema] of SCHEMAS) {
        const result = await validate(schema, { unknownField: "value" });
        expect(result.ok, `${name} unknown field`).toBe(false);
      }
    });
  });
});
