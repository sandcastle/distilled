import {
  GqlTransport,
  GraphQLTransportError,
  type CompiledOperation,
  type RawGraphQLError,
} from "@distilled.cloud/core/graphql";
import * as Send from "@distilled.cloud/core/send";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { Credentials } from "./credentials.ts";
import { TELEMETRY } from "./graphql-telemetry.ts";

/**
 * Buildkite {@link GqlTransport}: POST to `credentials.graphqlUrl`
 * (default `https://graphql.buildkite.com/v1`) with the REST SDK's Bearer token.
 */
export type GraphQLRequirements = Credentials | HttpClient.HttpClient;

const retryAfterSeconds = (header: string | undefined): number | undefined =>
  header && /^\d+(\.\d+)?$/.test(header) ? Number(header) : undefined;

const normalizeError = (error: RawGraphQLError): RawGraphQLError =>
  typeof error.type === "string" &&
  (error.extensions === undefined || typeof error.extensions.code !== "string")
    ? { ...error, extensions: { ...error.extensions, code: error.type } }
    : error;

export const GraphQLLive = /*@__PURE__*/ Layer.succeed(GqlTransport, {
  execute: (request: CompiledOperation) =>
    Effect.gen(function* () {
      const resolve = yield* Credentials;
      const credentials = yield* resolve;
      const http = yield* HttpClient.HttpClient;
      const context = yield* Effect.withFiber((fiber) =>
        Effect.succeed(fiber.context as Context.Context<any>),
      );
      const response = yield* Send.send(
        context,
        http,
        HttpClientRequest.post(credentials.graphqlUrl).pipe(
          HttpClientRequest.setHeaders({
            Authorization: `Bearer ${Redacted.value(credentials.token)}`,
            Accept: "application/json",
          }),
          HttpClientRequest.bodyJsonUnsafe({
            query: request.document,
            variables: request.variables,
            operationName: request.operationName,
          }),
        ),
      ).pipe(
        Effect.mapError(
          (cause) =>
            new GraphQLTransportError({
              message: "Buildkite GraphQL HTTP request failed",
              cause,
            }),
        ),
      );
      const status = response.status;
      const retryAfter =
        retryAfterSeconds(response.headers["retry-after"]) ??
        retryAfterSeconds(response.headers["ratelimit-user-reset"]) ??
        retryAfterSeconds(response.headers["ratelimit-reset"]);
      const text = yield* response.text.pipe(
        Effect.mapError(
          (cause) =>
            new GraphQLTransportError({
              message: "Could not read Buildkite GraphQL response",
              status,
              retryAfter,
              cause,
            }),
        ),
      );
      const body = yield* Effect.try({
        try: () => JSON.parse(text) as unknown,
        catch: (cause) =>
          new GraphQLTransportError({
            message:
              status >= 400
                ? `Buildkite HTTP ${status} returned a non-GraphQL response`
                : "Buildkite GraphQL response is not JSON",
            status,
            retryAfter,
            cause,
          }),
      });
      const envelope =
        typeof body === "object" && body !== null
          ? (body as { data?: unknown; errors?: unknown; message?: unknown })
          : {};
      const errors = Array.isArray(envelope.errors)
        ? (envelope.errors as RawGraphQLError[]).map(normalizeError)
        : [];
      if (status >= 400 && errors.length === 0) {
        return yield* new GraphQLTransportError({
          message:
            typeof envelope.message === "string"
              ? `Buildkite HTTP ${status}: ${envelope.message}`
              : `Buildkite HTTP ${status} returned no GraphQL errors`,
          status,
          retryAfter,
        });
      }
      return {
        data: envelope.data,
        errors,
        status,
        headers: response.headers,
      };
    }),
  telemetry: TELEMETRY,
});
