/**
 * @distilled.cloud/buildkite/GraphQL -- Buildkite GraphQL SDK for Effect.
 *
 * Roots (`organization`, `pipeline`, `viewer`, `teamRegistryCreate`, ...) are
 * lazy {@link Query} lenses generated from Buildkite's public GraphQL schema.
 * Combinators (`Query.fn`, `Query.map`, ...) live in `@distilled.cloud/core/query`.
 * Requests use the REST SDK's {@link Credentials}.
 */
export { Buildkite } from "./graphql.ts";
export type * from "./graphql.ts";
export { GraphQLLive, type GraphQLRequirements } from "./graphql-transport.ts";
export {
  GqlError,
  GqlTransport,
  GraphQLFailure,
  GraphQLPaginationError,
  GraphQLTransportError,
  UnknownGraphQLError,
  type GraphQLIssue,
  type QueryError,
} from "@distilled.cloud/core/graphql";
