import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Redacted from "effect/Redacted";
import { describe, expect, it } from "vitest";
import {
  Credentials,
  DEFAULT_API_BASE_URL,
  DEFAULT_GRAPHQL_URL,
  check,
  credentials,
} from "../src/credentials.ts";

describe("Buildkite credentials", () => {
  it("resolves defaults and keeps token redacted", async () => {
    const resolved = await Effect.gen(function* () {
      const resolve = yield* Credentials;
      return yield* resolve;
    }).pipe(
      Effect.provide(credentials({ token: Redacted.make("bkua_test_token") })),
      Effect.runPromise,
    );

    expect(resolved.apiBaseUrl).toBe(DEFAULT_API_BASE_URL);
    expect(resolved.graphqlUrl).toBe(DEFAULT_GRAPHQL_URL);
    expect(Redacted.value(resolved.token)).toBe("bkua_test_token");
  });

  it("rejects malformed endpoint URLs at check time", async () => {
    const exit = await check({
      token: Redacted.make("bkua_test_token"),
      apiBaseUrl: "not-a-url",
      graphqlUrl: DEFAULT_GRAPHQL_URL,
    }).pipe(Effect.exit, Effect.runPromise);

    expect(Exit.isFailure(exit)).toBe(true);
  });
});
