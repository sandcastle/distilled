#!/usr/bin/env -S node --conditions=bun
/**
 * convert — Buildkite REST API v2 docs + Test Engine OpenAPI 3.1 → Smithy JSON
 * models in `.generated-specs/`.
 *
 * - REST API v2 services are parsed from the mirrored Markdown pages in
 *   `specs/spec-mirror-buildkite/specs/` via `docs-to-openapi.ts`.
 * - Test Engine (`test_engine`) is converted directly from Buildkite's official
 *   OpenAPI 3.1 specification (`analytics-openapi.yaml`), prefixing paths with
 *   `/v2/analytics` so every service shares `https://api.buildkite.com`.
 * - Link-header pagination (`page`/`per_page` → `rel="next"`) is stamped on
 *   every GET list operation.
 * - `finalizeConvert` applies any RFC-6902 patches under `patches/`.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { clearModels, readModel, writeModel } from "@distilled.cloud/dev/codegen/models";
import { convertOpenApiToSmithy } from "@distilled.cloud/dev/codegen/openapi";
import { finalizeConvert } from "@distilled.cloud/dev/codegen/patches";
import { resolveSpecPath } from "@distilled.cloud/dev/codegen/spec-path";
import YAML from "yaml";
import { docsToOpenApi } from "./docs-to-openapi.ts";

const root = path.resolve(import.meta.dirname, "..");
const MANIFEST = "specs/spec-mirror-buildkite/specs/_manifest.json";
const ANALYTICS_SPEC = "specs/spec-mirror-buildkite/specs/analytics-openapi.yaml";
const outDir = path.join(root, ".generated-specs");

const toPascal = (slug: string): string =>
  slug
    .split("_")
    .filter(Boolean)
    .map((s) => s.charAt(0).toUpperCase() + s.slice(1))
    .join("");

const queryParam = (member: any): string | undefined => member?.traits?.["smithy.api#httpQuery"];

/**
 * Stamp RFC 5988 `Link` header pagination on every GET operation that accepts
 * `page` and `per_page` and returns a single list member (bare array or
 * single-list envelope).
 */
const stampPagination = (model: { shapes: Record<string, any> }): void => {
  for (const op of Object.values<any>(model.shapes)) {
    if (op.type !== "operation" || op.traits?.["smithy.api#http"]?.method !== "GET") continue;
    const input = Object.values<any>(model.shapes[op.input?.target]?.members ?? {});
    if (!input.some((m) => queryParam(m) === "page")) continue;
    const output = Object.entries<any>(model.shapes[op.output?.target]?.members ?? {});
    const lists = output.filter(([, m]) => model.shapes[m.target]?.type === "list");
    if (lists.length !== 1) continue;
    op.traits = {
      ...op.traits,
      "smithy.api#paginated": {
        mode: "link",
        inputToken: "page",
        ...(input.some((m) => queryParam(m) === "per_page") ? { pageSize: "per_page" } : {}),
        items: lists[0]![0],
      },
    };
  }
};

clearModels(outDir);

const manifestPath = resolveSpecPath(root, MANIFEST);
const docs = docsToOpenApi(path.dirname(manifestPath));
for (const warning of docs.warnings) {
  console.log(`   ⚠️  ${warning}`);
}

// 1. Convert every REST v2 service parsed from buildkite/docs
for (const { slug, spec } of docs.services) {
  const model = convertOpenApiToSmithy(spec, {
    namespace: `com.buildkite.${slug}`,
    serviceName: `Buildkite${toPascal(slug)}`,
    skipDeprecated: true,
    statusToErrorClass: {},
    operationNaming: "as-is",
    deferNaming: true,
  });
  stampPagination(model as { shapes: Record<string, any> });
  writeModel(path.join(outDir, `${slug}.json`), model);
}

// 2. Convert Test Engine from official analytics-openapi.yaml (prefixed with /v2/analytics)
const analyticsPath = resolveSpecPath(root, ANALYTICS_SPEC);
const analyticsDoc = YAML.parse(fs.readFileSync(analyticsPath, "utf8")) as Record<string, any>;
const prefixedPaths: Record<string, any> = {};
for (const [p, item] of Object.entries<any>(analyticsDoc.paths ?? {})) {
  const fullPath = p.startsWith("/v2/analytics")
    ? p
    : `/v2/analytics${p.startsWith("/") ? p : `/${p}`}`;
  prefixedPaths[fullPath] = item;
}
const analyticsSpec = {
  ...analyticsDoc,
  paths: prefixedPaths,
};
const testEngineModel = convertOpenApiToSmithy(analyticsSpec, {
  namespace: "com.buildkite.test_engine",
  serviceName: "BuildkiteTestEngine",
  skipDeprecated: true,
  statusToErrorClass: {},
  deferNaming: true,
});
stampPagination(testEngineModel as { shapes: Record<string, any> });
writeModel(path.join(outDir, "test_engine.json"), testEngineModel);

// Normalize any bracketed query params (e.g. `state[]`, `meta_data[key]`) into valid TS identifiers
const bracketMember = (wire: string): string =>
  wire
    .replace(/\[\]$/, "")
    .replace(/\]\[|\[/g, "_")
    .replace(/\]/g, "")
    .replace(/[^A-Za-z0-9_]/g, "_");

for (const slug of [...docs.services.map((s) => s.slug), "test_engine"]) {
  const modelPath = path.join(outDir, `${slug}.json`);
  const model = readModel(modelPath) as { shapes: Record<string, any> };
  for (const [shapeId, shape] of Object.entries<any>(model.shapes)) {
    if (shape.type === "structure" && shape.members) {
      const renamed: Record<string, any> = {};
      for (const [member, def] of Object.entries<any>(shape.members)) {
        const wire = queryParam(def) ?? def.traits?.["smithy.api#jsonName"];
        const tsName =
          typeof wire === "string" && (wire.includes("[") || wire.includes("-"))
            ? bracketMember(wire)
            : member.replace(/[^A-Za-z0-9_]/g, "_");
        // Mark secret-value inputs sensitive so the SDK accepts Redacted<string>.
        if (
          slug === "cluster_secrets" &&
          member === "value" &&
          (shapeId.endsWith("#CreateSecretRequest") ||
            shapeId.endsWith("#UpdateSecretValueRequest"))
        ) {
          def.traits = {
            ...def.traits,
            "smithy.api#sensitive": {},
          };
        }
        renamed[tsName in renamed ? member : tsName] = def;
      }
      shape.members = renamed;
    }
  }
  writeModel(modelPath, model);
}

await finalizeConvert({
  root,
  operationNaming: "as-is",
});
