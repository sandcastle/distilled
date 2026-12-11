import * as Crypto from "node:crypto";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Redacted from "effect/Redacted";
import { describe, expect, it } from "vitest";
import { verifySignature, verifyToken } from "../src/webhooks.ts";

const sign = (secret: string, timestamp: number, body: string) => {
  const sig = Crypto.createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
  return `timestamp=${timestamp},signature=${sig}`;
};

describe("Buildkite webhooks", () => {
  const secret = Redacted.make("whsec_test_secret");
  const body = JSON.stringify({ event: "build.finished" });

  it("accepts a valid HMAC-SHA256 signature within tolerance", async () => {
    const now = 1_700_000_000;
    const header = sign("whsec_test_secret", now - 10, body);
    const exit = await verifySignature({
      payload: body,
      signature: header,
      secret,
      nowSeconds: now,
    }).pipe(Effect.exit, Effect.runPromise);

    expect(Exit.isSuccess(exit)).toBe(true);
  });

  it("rejects a tampered body", async () => {
    const now = 1_700_000_000;
    const header = sign("whsec_test_secret", now, body);
    const exit = await verifySignature({
      payload: JSON.stringify({ event: "build.running" }),
      signature: header,
      secret,
      nowSeconds: now,
    }).pipe(Effect.exit, Effect.runPromise);

    expect(Exit.isFailure(exit)).toBe(true);
  });

  it("rejects an expired timestamp", async () => {
    const now = 1_700_000_000;
    const header = sign("whsec_test_secret", now - 600, body);
    const exit = await verifySignature({
      payload: body,
      signature: header,
      secret,
      toleranceSeconds: 300,
      nowSeconds: now,
    }).pipe(Effect.exit, Effect.runPromise);

    expect(Exit.isFailure(exit)).toBe(true);
  });

  it("verifies X-Buildkite-Token in constant time", async () => {
    const ok = await verifyToken({ token: "whsec_test_secret", secret }).pipe(
      Effect.exit,
      Effect.runPromise,
    );
    const bad = await verifyToken({ token: "wrong", secret }).pipe(Effect.exit, Effect.runPromise);
    expect(Exit.isSuccess(ok)).toBe(true);
    expect(Exit.isFailure(bad)).toBe(true);
  });
});
