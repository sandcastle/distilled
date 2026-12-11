/**
 * Buildkite-specific error types.
 *
 * Re-exports the common HTTP errors from core and adds the Buildkite fallback,
 * parse, and webhook signature error classes.
 */
export {
  BadGateway,
  BadRequest,
  Conflict,
  ConfigError,
  Forbidden,
  GatewayTimeout,
  InternalServerError,
  InvalidInput,
  Locked,
  NotFound,
  ServiceUnavailable,
  TooManyRequests,
  Unauthorized,
  UnprocessableEntity,
  HTTP_STATUS_MAP,
  DEFAULT_ERRORS,
  API_ERRORS,
} from "@distilled.cloud/core/errors";
export type { DefaultErrors } from "@distilled.cloud/core/errors";

import * as Category from "@distilled.cloud/core/category";
import { API_ERRORS, UnknownErrorFields } from "@distilled.cloud/core/errors";
import * as Schema from "@distilled.cloud/core/schema-lite-typed";

/**
 * Unknown Buildkite error -- returned when a non-5xx failed response has no
 * mapped error class. Carries no retry category so the default retry policy
 * does not retry unexpected 4xx responses.
 */
export class UnknownBuildkiteError
  extends /*@__PURE__*/ Schema.TaggedError<UnknownBuildkiteError>()(
    "UnknownBuildkiteError",
    UnknownErrorFields,
  ) {}

/** Schema parse error wrapper raised under validating `ResponseValidation` modes. */
export class BuildkiteParseError
  extends /*@__PURE__*/ Schema.TaggedError<BuildkiteParseError>()("BuildkiteParseError", {
    body: Schema.Unknown,
    cause: Schema.Unknown,
  }).pipe(Category.withParseError) {}

/** A Buildkite webhook delivery whose signature or token failed verification, or is outside the replay window. */
export class BuildkiteWebhookSignatureError
  extends /*@__PURE__*/ Schema.TaggedError<BuildkiteWebhookSignatureError>()(
    "BuildkiteWebhookSignatureError",
    {
      message: Schema.String,
      cause: /*@__PURE__*/ Schema.optional(Schema.Unknown),
    },
  ).pipe(Category.withAuthError) {}

/**
 * The errors declared on the Buildkite service: any operation can return them,
 * and every generated operation lists them as its `serviceErrors`.
 */
export const BuildkiteServiceErrors = API_ERRORS;
export type BuildkiteServiceError = InstanceType<(typeof BuildkiteServiceErrors)[number]>;
