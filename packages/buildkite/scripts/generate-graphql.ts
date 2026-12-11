#!/usr/bin/env -S node --conditions=bun
/**
 * Generate the Buildkite GraphQL Query SDK from the converted GraphQL model.
 *
 * Output: src/graphql.ts + src/graphql-telemetry.ts
 */
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { stampGeneratedAt } from "../../dev/src/codegen/generated-at.ts";
import { generateGraphQLClient, type GraphQLModel } from "../../dev/src/codegen/graphql-client.ts";
import { toLatin1 } from "../../dev/src/codegen/latin1.ts";
import { collectModels } from "../../dev/src/codegen/models.ts";
import { generateGraphQLTelemetry } from "../../dev/src/codegen/telemetry.ts";

export const generateGraphQL = async (): Promise<void> => {
  const root = path.resolve(import.meta.dirname, "..");
  const models = await collectModels(() => import("./convert-graphql.ts"));
  const modelText = models.get(path.join(root, ".generated-graphql/buildkite.json"));
  if (modelText === undefined) {
    throw new Error("convert-graphql.ts wrote no .generated-graphql/buildkite.json");
  }
  const model: GraphQLModel = JSON.parse(modelText);
  const code = generateGraphQLClient(model, {
    transportImport: "./graphql-transport.ts",
    requirementsImport: "./graphql-transport.ts",
    requirementsType: "GraphQLRequirements",
    sdkName: "Buildkite",
  });
  await fs.writeFile(path.join(root, "src/graphql.ts"), toLatin1(code, "graphql.ts"));
  await fs.writeFile(path.join(root, "src/graphql-telemetry.ts"), generateGraphQLTelemetry(model));
  stampGeneratedAt(root);
  console.log(
    `GraphQL: generated Query SDK (${Object.keys(model.types).length} types) → src/graphql.ts`,
  );
};

if (import.meta.main) await generateGraphQL();
