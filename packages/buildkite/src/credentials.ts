/**
 * Buildkite credentials -- hand-written.
 *
 * The `Credentials` service resolves `{ token, apiBaseUrl, graphqlUrl }` per
 * request; the REST and GraphQL protocols format the
 * `Authorization: Bearer <token>` header from it.
 *
 * A layer here reads and checks its configuration once when it is built: a
 * missing `BUILDKITE_API_TOKEN` or malformed URL fails the layer with
 * `ConfigError`, and no API call fails for configuration.
 */
import * as EffectConfig from "@distilled.cloud/core/config";
import type { Checked } from "@distilled.cloud/core/config";
import { ConfigError } from "@distilled.cloud/core/errors";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Redacted from "effect/Redacted";

/** Buildkite's REST API root (operations carry `/v2/...` paths). */
export const DEFAULT_API_BASE_URL = "https://api.buildkite.com";

/** Buildkite's GraphQL API endpoint. */
export const DEFAULT_GRAPHQL_URL = "https://graphql.buildkite.com/v1";

export interface Config {
  readonly token: Redacted.Redacted<string>;
  readonly apiBaseUrl: string;
  readonly graphqlUrl: string;
}

export class Credentials
  extends /*@__PURE__*/ Context.Service<Credentials, Effect.Effect<Checked<Config>>>()(
    "BuildkiteCredentials",
  ) {}

const checkUrl = (label: string, value: string): ConfigError | undefined => {
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return new ConfigError({ message: `${label} must use http or https: ${value}` });
    }
    return undefined;
  } catch {
    return new ConfigError({ message: `${label} is not a valid URL: ${value}` });
  }
};

/**
 * Validate `config` before providing it through a custom {@link Credentials}
 * layer. Fails with `ConfigError` when either endpoint URL is malformed.
 */
export const check = (config: Config): Effect.Effect<Checked<Config>, ConfigError> => {
  const invalid =
    checkUrl("Buildkite API base URL", config.apiBaseUrl) ??
    checkUrl("Buildkite GraphQL URL", config.graphqlUrl);
  return invalid === undefined ? Effect.succeed(config as Checked<Config>) : Effect.fail(invalid);
};

const layer = (config: Effect.Effect<Config, ConfigError>): Layer.Layer<Credentials, ConfigError> =>
  Layer.effect(
    Credentials,
    Effect.map(Effect.flatMap(config, check), (checked) => Effect.succeed(checked)),
  );

const envConfig = /*@__PURE__*/ EffectConfig.all({
  token: /*@__PURE__*/ EffectConfig.Redacted("BUILDKITE_API_TOKEN"),
  apiBaseUrl: /*@__PURE__*/ EffectConfig.String("BUILDKITE_API_BASE_URL").pipe(
    /*@__PURE__*/ EffectConfig.withDefault(DEFAULT_API_BASE_URL),
  ),
  graphqlUrl: /*@__PURE__*/ EffectConfig.String("BUILDKITE_GRAPHQL_URL").pipe(
    /*@__PURE__*/ EffectConfig.withDefault(DEFAULT_GRAPHQL_URL),
  ),
});

/**
 * Reads `BUILDKITE_API_TOKEN` (required), `BUILDKITE_API_BASE_URL` (optional),
 * and `BUILDKITE_GRAPHQL_URL` (optional) once when the layer is built.
 */
export const CredentialsFromEnv: Layer.Layer<Credentials, ConfigError> = /*@__PURE__*/ layer(
  /*@__PURE__*/ envConfig.pipe(
    /*@__PURE__*/ Effect.mapError(
      () =>
        new ConfigError({
          message: "BUILDKITE_API_TOKEN environment variable is required",
        }),
    ),
  ),
);

/** Convenience layer from a redacted API access token and optional endpoint overrides. */
export const credentials = (config: {
  readonly token: Redacted.Redacted<string>;
  readonly apiBaseUrl?: string;
  readonly graphqlUrl?: string;
}): Layer.Layer<Credentials, ConfigError> =>
  layer(
    Effect.succeed({
      token: config.token,
      apiBaseUrl: config.apiBaseUrl ?? DEFAULT_API_BASE_URL,
      graphqlUrl: config.graphqlUrl ?? DEFAULT_GRAPHQL_URL,
    }),
  );
