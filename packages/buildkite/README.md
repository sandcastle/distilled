# @distilled.cloud/buildkite

Effect-native Buildkite REST API v2, Test Engine, GraphQL, and Webhooks SDK, generated from [buildkite/docs](https://github.com/buildkite/docs) and `https://api.buildkite.com/v2/analytics/openapi.yaml`.

## Installation

```bash
npm install @distilled.cloud/buildkite effect
```

## Quick start

```ts
import { Effect, Layer } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Buildkite from "@distilled.cloud/buildkite";
import * as Pipelines from "@distilled.cloud/buildkite/pipelines";

const program = Effect.gen(function* () {
  const pipeline = yield* Pipelines.createPipeline({
    org_slug: "my-org",
    name: "My Pipeline",
    repository: "git@github.com:my-org/my-repo.git",
    configuration: "steps:\n  - command: \"buildkite-agent pipeline upload\"",
  });
  return pipeline;
});

const Live = Layer.mergeAll(
  FetchHttpClient.layer,
  Buildkite.CredentialsFromEnv,
);

program.pipe(Effect.provide(Live), Effect.runPromise);
```

## Auth

`BUILDKITE_API_TOKEN` as `Authorization: Bearer`. Optional `BUILDKITE_API_BASE_URL` (defaults to `https://api.buildkite.com`) and `BUILDKITE_GRAPHQL_URL` (defaults to `https://graphql.buildkite.com/v1`).
