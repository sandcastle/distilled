import { TooManyRequests } from "@distilled.cloud/core/errors";
import type { ErrorOf } from "@distilled.cloud/core/protocol";
import {
  restProtocol,
  type RestErrorEnvelope,
  type RestErrorInfo,
  unknownErrorProps,
} from "@distilled.cloud/core/protocol-rest";
import { parseRetryAfter } from "@distilled.cloud/core/retry-after";
/**
 * BuildkiteProtocol -- hand-written.
 *
 * Buildkite speaks bearer-authenticated JSON REST with no response envelope:
 * list endpoints return a bare array with RFC 5988 `Link` pagination headers,
 * and single resources return the object directly.
 *
 * Failed responses carry `{ message, errors? }`. Rate-limited 429 responses
 * include `RateLimit-Reset` or `RateLimit-User-Reset` (seconds until reset),
 * which `classifyError` translates into `TooManyRequests.retryAfter`.
 */
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import * as Redacted from "effect/Redacted";
import { Credentials } from "./credentials.ts";
import {
  BuildkiteParseError,
  UnknownBuildkiteError,
  type BuildkiteServiceError,
} from "./errors.ts";

/**
 * What every generated Buildkite operation fails with besides its own errors:
 * the service's errors and the protocol's errors.
 */
export type BuildkiteOpError = BuildkiteServiceError | ErrorOf<typeof BuildkiteProtocol>;

/** Context (requirements) shared by every generated Buildkite operation. */
export type BuildkiteOpContext = Credentials | HttpClient.HttpClient;

const errorEnvelope = (body: unknown): RestErrorEnvelope | undefined => {
  if (body === null || typeof body !== "object") return undefined;
  const b = body as Record<string, unknown>;
  const message = typeof b.message === "string" ? b.message : undefined;
  const first = Array.isArray(b.errors) ? b.errors[0] : undefined;
  const code =
    first !== null && typeof first === "object"
      ? typeof (first as Record<string, unknown>).code === "string"
        ? ((first as Record<string, unknown>).code as string)
        : undefined
      : undefined;
  return { code, message };
};

const parseResetSeconds = (value: string | undefined): Duration.Duration | undefined => {
  if (value === undefined) return undefined;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Duration.seconds(n) : undefined;
};

/**
 * Turn Buildkite 429 responses into `TooManyRequests`, preferring `Retry-After`,
 * then `RateLimit-User-Reset` / `RateLimit-Reset` (seconds until window reset).
 */
export const rateLimited = (info: RestErrorInfo): TooManyRequests | undefined => {
  if (info.status !== 429) return undefined;
  const retryAfter =
    parseRetryAfter(info.headers) ??
    parseResetSeconds(info.headers["ratelimit-user-reset"]) ??
    parseResetSeconds(info.headers["ratelimit-reset"]);
  return new TooManyRequests({
    message: info.message,
    retryAfter,
  });
};

export const BuildkiteProtocol = /*@__PURE__*/ restProtocol({
  credentials: /*@__PURE__*/ Effect.flatten(Credentials),
  baseUrl: (creds) => creds.apiBaseUrl,
  headers: (creds) => ({
    Authorization: `Bearer ${Redacted.value(creds.token)}`,
  }),
  errorEnvelope,
  classifyError: rateLimited,
  unknownError: (info) => new UnknownBuildkiteError(unknownErrorProps(info)),
  parseError: ({ body, cause }) => new BuildkiteParseError({ body, cause }),
});
