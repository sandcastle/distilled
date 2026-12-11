# spec-mirror-buildkite

A git mirror of Buildkite's first-party API descriptions, reduced to the files `@distilled.cloud/buildkite` generates from:

- `specs/rest_api/**/*.md`, `specs/descriptions/*.md`, `specs/webhooks/**/*.md` — Markdown reference source from [buildkite/docs](https://github.com/buildkite/docs) (`pages/apis/`).
- `specs/analytics-openapi.yaml` — Buildkite Test Engine OpenAPI 3.1 specification from `https://api.buildkite.com/v2/analytics/openapi.yaml`.
- `specs/graphql.json` — GraphQL introspection JSON built from `buildkite/docs` `data/graphql/schema.graphql`.
- `specs/_manifest.json` — sorted index of mirrored documentation pages.

Nothing else from `buildkite/docs` is mirrored so this repository stays small as a git submodule.
