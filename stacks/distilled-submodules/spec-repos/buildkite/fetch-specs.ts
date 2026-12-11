#!/usr/bin/env node
/**
 * Mirrors the Buildkite API specs into ../specs/.
 *
 * Only the files the distilled buildkite generator actually reads are
 * downloaded — the upstream repository is never cloned, so the mirror stays
 * small and deterministic.
 *
 * - REST API v2 reference Markdown pages and shared descriptions from
 *   `buildkite/docs` (`pages/apis/rest_api/**`, `pages/apis/descriptions/**`,
 *   `pages/apis/webhooks/**`), written verbatim with a sorted `_manifest.json`.
 * - Test Engine (Analytics) official OpenAPI 3.1 document from
 *   `https://api.buildkite.com/v2/analytics/openapi.yaml`.
 * - GraphQL public SDL from `buildkite/docs` (`data/graphql/schema.graphql`),
 *   converted to introspection JSON (`../specs/graphql.json`).
 *
 * Usage:
 *   node fetch-specs.ts
 */
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { buildSchema, introspectionFromSchema } from "graphql";

const REPO = "buildkite/docs";
const BRANCH = "main";
const ANALYTICS_OPENAPI_URL = "https://api.buildkite.com/v2/analytics/openapi.yaml";
const GRAPHQL_SCHEMA_PATH = "data/graphql/schema.graphql";
const SPECS_DIR = resolve(import.meta.dirname, "..", "specs");
const CONCURRENCY = 8;

const MIN_REST_PAGES = 30;
const MIN_WEBHOOK_PAGES = 4;

const GITHUB_TOKEN = process.env.GITHUB_TOKEN;

const get = async (url: string): Promise<Response> => {
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(url, {
      headers: {
        "user-agent": "spec-mirror-buildkite",
        ...(GITHUB_TOKEN && url.startsWith("https://api.github.com/")
          ? { authorization: `Bearer ${GITHUB_TOKEN}` }
          : {}),
      },
    });
    if (response.ok) return response;
    if (attempt >= 3) throw new Error(`${url}: ${response.status} ${response.statusText}`);
    await new Promise((done) => setTimeout(done, 1000 * attempt));
  }
};

interface Tree {
  readonly sha: string;
  readonly truncated: boolean;
  readonly tree: ReadonlyArray<{ readonly path: string; readonly type: string }>;
}

const main = async () => {
  const tree = (await (
    await get(`https://api.github.com/repos/${REPO}/git/trees/${BRANCH}?recursive=1`)
  ).json()) as Tree;
  if (tree.truncated) throw new Error(`${REPO}: the tree listing was truncated`);

  const blobs = tree.tree.filter((entry) => entry.type === "blob").map((entry) => entry.path);

  const restPages = blobs
    .filter((p) => p.startsWith("pages/apis/rest_api/") && p.endsWith(".md"))
    .sort();
  const descriptions = blobs
    .filter((p) => p.startsWith("pages/apis/descriptions/") && p.endsWith(".md"))
    .sort();
  const webhookPages = blobs
    .filter((p) => p.startsWith("pages/apis/webhooks/") && p.endsWith(".md"))
    .sort();

  if (restPages.length < MIN_REST_PAGES) {
    throw new Error(`found ${restPages.length} REST pages; expected at least ${MIN_REST_PAGES}`);
  }
  if (webhookPages.length < MIN_WEBHOOK_PAGES) {
    throw new Error(
      `found ${webhookPages.length} webhook pages; expected at least ${MIN_WEBHOOK_PAGES}`,
    );
  }
  if (!blobs.includes(GRAPHQL_SCHEMA_PATH)) {
    throw new Error(`${REPO}: missing ${GRAPHQL_SCHEMA_PATH}`);
  }

  const allDocPaths = [...restPages, ...descriptions, ...webhookPages];
  const downloaded = new Map<string, string>();
  const queue = [...allDocPaths];
  while (queue.length > 0) {
    const batch = queue.splice(0, CONCURRENCY);
    const results = await Promise.all(
      batch.map(async (repoPath) => {
        const text = await (
          await get(`https://raw.githubusercontent.com/${REPO}/${tree.sha}/${repoPath}`)
        ).text();
        if (text.trim().length === 0) {
          throw new Error(`${repoPath}: empty document`);
        }
        return [repoPath.slice("pages/apis/".length), text] as const;
      }),
    );
    for (const [rel, text] of results) downloaded.set(rel, text);
  }

  console.log(`Fetching ${GRAPHQL_SCHEMA_PATH}...`);
  const sdl = await (
    await get(`https://raw.githubusercontent.com/${REPO}/${tree.sha}/${GRAPHQL_SCHEMA_PATH}`)
  ).text();
  const introspection = introspectionFromSchema(buildSchema(sdl));
  if (!Array.isArray(introspection.__schema?.types) || introspection.__schema.types.length < 50) {
    throw new Error("GraphQL introspection produced too few types");
  }

  console.log(`Fetching ${ANALYTICS_OPENAPI_URL}...`);
  const analyticsYaml = await (await get(ANALYTICS_OPENAPI_URL)).text();
  if (!analyticsYaml.includes("openapi:") || !analyticsYaml.includes("paths:")) {
    throw new Error(`${ANALYTICS_OPENAPI_URL}: response does not look like an OpenAPI document`);
  }

  await mkdir(SPECS_DIR, { recursive: true });
  for (const dir of ["rest_api", "descriptions", "webhooks"]) {
    await rm(join(SPECS_DIR, dir), { recursive: true, force: true });
  }
  for (const [rel, text] of downloaded) {
    const dest = join(SPECS_DIR, rel);
    await mkdir(dirname(dest), { recursive: true });
    await writeFile(dest, text);
  }
  await writeFile(join(SPECS_DIR, "graphql.json"), `${JSON.stringify(introspection, null, 2)}\n`);
  await writeFile(join(SPECS_DIR, "analytics-openapi.yaml"), analyticsYaml);
  await writeFile(
    join(SPECS_DIR, "_manifest.json"),
    `${JSON.stringify(
      {
        source: `https://github.com/${REPO}/tree/${BRANCH}/pages/apis`,
        analyticsOpenApi: ANALYTICS_OPENAPI_URL,
        graphqlSchema: `https://github.com/${REPO}/blob/${BRANCH}/${GRAPHQL_SCHEMA_PATH}`,
        restPages: restPages.map((p) => p.slice("pages/apis/".length)),
        descriptions: descriptions.map((p) => p.slice("pages/apis/".length)),
        webhookPages: webhookPages.map((p) => p.slice("pages/apis/".length)),
      },
      null,
      2,
    )}\n`,
  );

  console.log(
    `wrote ${restPages.length} REST pages, ${descriptions.length} descriptions, ${webhookPages.length} webhook pages, analytics-openapi.yaml, and graphql.json to ${SPECS_DIR}`,
  );
};

await main();
