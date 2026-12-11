import { Crypto, hex, timingSafeEqual } from "@distilled.cloud/core/crypto";
import { reveal } from "@distilled.cloud/core/redacted";
/**
 * Buildkite webhook verification and typed event payloads -- hand-written.
 *
 * Buildkite authenticates webhook deliveries with either:
 * - `X-Buildkite-Signature`: `timestamp=<unix>,signature=<hex>` where the
 *   signature is `HMAC-SHA256(secret, "<timestamp>.<rawBody>")` (recommended).
 * - `X-Buildkite-Token`: the plain webhook token compared in constant time.
 *
 * @see https://buildkite.com/docs/apis/webhooks
 */
import {
  payloadBytes,
  type WebhookPayload,
  type WebhookSecret,
} from "@distilled.cloud/core/webhooks";
import * as Effect from "effect/Effect";
import { BuildkiteWebhookSignatureError } from "./errors.ts";

export type { WebhookPayload, WebhookSecret } from "@distilled.cloud/core/webhooks";

export interface VerifySignatureOptions {
  /** The raw request body, exactly as Buildkite sent it. */
  readonly payload: WebhookPayload;
  /** The `X-Buildkite-Signature` header (`timestamp=<unix>,signature=<hex>`). */
  readonly signature: string | null | undefined;
  /** The webhook's signing token. */
  readonly secret: WebhookSecret;
  /**
   * Maximum allowed age (in seconds) between the header's `timestamp` and `now`.
   * Set `0` to skip timestamp replay checking.
   * @default 300
   */
  readonly toleranceSeconds?: number;
  /** Current Unix time in seconds (defaults to `Math.floor(Date.now() / 1000)`). */
  readonly nowSeconds?: number;
}

export interface VerifyTokenOptions {
  /** The `X-Buildkite-Token` header value. */
  readonly token: string | null | undefined;
  /** The configured webhook token. */
  readonly secret: WebhookSecret;
}

export interface WebhookSender {
  readonly id?: string;
  readonly name?: string;
  readonly [key: string]: unknown;
}

export interface PingWebhookPayload {
  readonly event: "ping";
  readonly service?: Record<string, unknown>;
  readonly organization?: Record<string, unknown>;
  readonly sender?: WebhookSender;
}

export interface BuildWebhookPayload {
  readonly event:
    | "build.scheduled"
    | "build.running"
    | "build.failing"
    | "build.finished"
    | "build.skipped";
  readonly build: Record<string, unknown>;
  readonly pipeline: Record<string, unknown>;
  readonly sender?: WebhookSender;
}

export interface JobWebhookPayload {
  readonly event:
    | "job.scheduled"
    | "job.started"
    | "job.finished"
    | "job.activated"
    | "job.promised_exit_status";
  readonly job: Record<string, unknown>;
  readonly build: Record<string, unknown>;
  readonly pipeline: Record<string, unknown>;
  readonly sender?: WebhookSender;
}

export interface AgentWebhookPayload {
  readonly event:
    | "agent.connected"
    | "agent.lost"
    | "agent.disconnected"
    | "agent.stopping"
    | "agent.stopped"
    | "agent.blocked";
  readonly agent: Record<string, unknown>;
  readonly blocked_ip?: string;
  readonly cluster_token?: Record<string, unknown>;
  readonly sender?: WebhookSender;
}

export interface AgentTokenWebhookPayload {
  readonly event: "agent_token.blocked";
  readonly blocked_ip?: string;
  readonly cluster_token?: Record<string, unknown>;
  readonly sender?: WebhookSender;
}

/** Every webhook payload Buildkite delivers, keyed by the `X-Buildkite-Event` header. */
export interface WebhookEvents {
  readonly ping: PingWebhookPayload;
  readonly "build.scheduled": BuildWebhookPayload & { readonly event: "build.scheduled" };
  readonly "build.running": BuildWebhookPayload & { readonly event: "build.running" };
  readonly "build.failing": BuildWebhookPayload & { readonly event: "build.failing" };
  readonly "build.finished": BuildWebhookPayload & { readonly event: "build.finished" };
  readonly "build.skipped": BuildWebhookPayload & { readonly event: "build.skipped" };
  readonly "job.scheduled": JobWebhookPayload & { readonly event: "job.scheduled" };
  readonly "job.started": JobWebhookPayload & { readonly event: "job.started" };
  readonly "job.finished": JobWebhookPayload & { readonly event: "job.finished" };
  readonly "job.activated": JobWebhookPayload & { readonly event: "job.activated" };
  readonly "job.promised_exit_status": JobWebhookPayload & {
    readonly event: "job.promised_exit_status";
  };
  readonly "agent.connected": AgentWebhookPayload & { readonly event: "agent.connected" };
  readonly "agent.lost": AgentWebhookPayload & { readonly event: "agent.lost" };
  readonly "agent.disconnected": AgentWebhookPayload & { readonly event: "agent.disconnected" };
  readonly "agent.stopping": AgentWebhookPayload & { readonly event: "agent.stopping" };
  readonly "agent.stopped": AgentWebhookPayload & { readonly event: "agent.stopped" };
  readonly "agent.blocked": AgentWebhookPayload & { readonly event: "agent.blocked" };
  readonly "agent_token.blocked": AgentTokenWebhookPayload;
}

/** A Buildkite webhook event name (the `X-Buildkite-Event` header). */
export type WebhookEventName = keyof WebhookEvents;

const encoder = /*@__PURE__*/ new TextEncoder();

const fail = (message: string, cause?: unknown) =>
  Effect.fail(new BuildkiteWebhookSignatureError({ message, cause }));

const parseSignatureHeader = (
  header: string,
): { readonly timestamp: string; readonly signature: string } | undefined => {
  let timestamp: string | undefined;
  let signature: string | undefined;
  for (const part of header.split(",")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key === "timestamp") timestamp = val;
    else if (key === "signature") signature = val;
  }
  return timestamp && signature ? { timestamp, signature } : undefined;
};

/**
 * Fails with `BuildkiteWebhookSignatureError` unless `signature` is a valid
 * `timestamp=<unix>,signature=<hex>` HMAC-SHA256 over `<timestamp>.<payload>`
 * within the configured replay tolerance.
 */
export const verifySignature = /*@__PURE__*/ Effect.fn("Buildkite.Webhooks.verifySignature")(
  function* (options: VerifySignatureOptions) {
    const secret = reveal(options.secret);
    if (secret === "") return yield* fail("The webhook secret is empty");
    if (!options.signature) {
      return yield* fail("The X-Buildkite-Signature header is missing");
    }
    const parsed = parseSignatureHeader(options.signature);
    if (!parsed) {
      return yield* fail(
        "The X-Buildkite-Signature header must have timestamp=<unix>,signature=<hex>",
      );
    }
    const timestampSeconds = Number(parsed.timestamp);
    if (!Number.isInteger(timestampSeconds) || timestampSeconds <= 0) {
      return yield* fail("The X-Buildkite-Signature timestamp is not a valid Unix timestamp");
    }
    const tolerance = options.toleranceSeconds ?? 300;
    if (tolerance > 0) {
      const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
      if (Math.abs(now - timestampSeconds) > tolerance) {
        return yield* fail(
          `The webhook timestamp (${timestampSeconds}) is outside the ${tolerance}s tolerance window`,
        );
      }
    }
    const body = payloadBytes(options.payload);
    const prefix = encoder.encode(`${parsed.timestamp}.`);
    const signedPayload = new Uint8Array(prefix.length + body.length);
    signedPayload.set(prefix, 0);
    signedPayload.set(body, prefix.length);

    const crypto = yield* Crypto;
    const digest = yield* crypto.importHmacKey(secret).pipe(
      Effect.flatMap((key) => crypto.hmacSha256(key, signedPayload)),
      Effect.mapError(
        (cause) =>
          new BuildkiteWebhookSignatureError({
            message: "Unable to compute the webhook signature",
            cause,
          }),
      ),
    );
    const expected = encoder.encode(hex(digest));
    if (!timingSafeEqual(expected, encoder.encode(parsed.signature.toLowerCase()))) {
      return yield* fail("The signature doesn't match the webhook secret");
    }
  },
);

/**
 * Constant-time check for Buildkite's `X-Buildkite-Token` header mode.
 * Fails with `BuildkiteWebhookSignatureError` on mismatch.
 */
export const verifyToken = /*@__PURE__*/ Effect.fn("Buildkite.Webhooks.verifyToken")(function* (
  options: VerifyTokenOptions,
) {
  const secret = reveal(options.secret);
  if (secret === "") return yield* fail("The webhook secret is empty");
  if (!options.token) return yield* fail("The X-Buildkite-Token header is missing");
  if (!timingSafeEqual(encoder.encode(secret), encoder.encode(options.token))) {
    return yield* fail("The X-Buildkite-Token header doesn't match the webhook secret");
  }
});
