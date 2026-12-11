#!/usr/bin/env -S node --conditions=bun
/** Compile Buildkite's public GraphQL schema into a GraphQL client model. */
import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  convertGraphQLClient,
  validateGraphQLModel,
} from "../../dev/src/codegen/graphql-client.ts";
import { writeModel } from "../../dev/src/codegen/models.ts";
import { applyRfc6902Files, listRfc6902PatchFiles } from "../../dev/src/codegen/patches.ts";
import { resolveSpecPath } from "../../dev/src/codegen/spec-path.ts";
import { applyGraphQLTelemetry, providerDefaults } from "../../dev/src/codegen/telemetry.ts";

const root = path.resolve(import.meta.dirname, "..");
const source = resolveSpecPath(root, "specs/spec-mirror-buildkite/specs/graphql.json");
const introspection = JSON.parse(await fs.readFile(source, "utf8"));
// Buildkite's SDL defines `type Subscription implements Node` (a billing
// subscription object, not GraphQL subscriptions), which `buildSchema` auto-
// binds as `subscriptionType`. Clear it so `Subscription` is emitted normally.
if (introspection?.__schema?.subscriptionType?.name === "Subscription") {
  introspection.__schema.subscriptionType = null;
}
const model = convertGraphQLClient(introspection, {
  scalars: {
    DateTime: "string",
    JSInt: "number",
    JSON: "unknown",
    PipelineSelector: "string",
    TeamSelector: "string",
    UserSelector: "string",
    XML: "string",
    YAML: "string",
  },
});
const patches = await applyRfc6902Files(
  model,
  await listRfc6902PatchFiles(path.join(root, "patches/graphql")),
);
if (patches.errors.length) throw new Error(patches.errors.join("\n"));
applyGraphQLTelemetry(model, providerDefaults(root));
validateGraphQLModel(model);
const output = path.join(root, ".generated-graphql/buildkite.json");
writeModel(output, model);
console.log(
  `GraphQL: ${Object.keys(model.types).length} complete types; ${patches.applied} patches → ${output}`,
);
