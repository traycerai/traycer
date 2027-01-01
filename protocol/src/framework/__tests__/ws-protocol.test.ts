import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  clientCancelFrameSchema,
  clientFrameSchema,
  clientOpenFrameSchema,
  clientRequestFrameSchema,
  clientFatalErrorFrameSchema,
  hostFrameSchema,
  hostOpenAckFrameSchema,
  hostResponseFrameSchema,
  hostResponseErrorSchema,
  hostFatalErrorFrameSchema,
  fatalErrorDetailsSchema,
  hostRestartIntentSchema,
  HOST_RESTARTING_FATAL_CODE,
  UNARY_CAPABILITY_PERSISTENT_SESSION,
} from "@traycer/protocol/framework/ws-protocol";

/**
 * Canonical-schema coverage for every WS frame kind.
 *
 * The per-request WebSocket session has a short, fixed frame vocabulary: the
 * client sends `open`, `request`, and `fatalError`. A persistent session also
 * sends `cancel`. The host replies with `openAck` and `response`, plus an
 * optional `fatalError` at any point. These tests assert that the Zod schemas
 * exported from `@traycer/protocol/framework/ws-protocol` accept a minimal
 * representative of each frame shape, so the authoritative wire contract is
 * exercised from one place regardless of which consumer (host-side dispatcher,
 * client-side transport) is parsing.
 */

describe("ws-protocol canonical Zod schemas", () => {
  describe("client frames", () => {
    it("accepts an `open` frame with token and manifest", () => {
      const frame = {
        kind: "open" as const,
        token: "t-0",
        manifest: {
          "host.status": { major: 1, minor: 0 },
          "host.echo": { major: 2, minor: 3 },
        },
      };

      expect(clientOpenFrameSchema.safeParse(frame).success).toBe(true);

      const unionParse = clientFrameSchema.safeParse(frame);
      expect(unionParse.success).toBe(true);
      if (unionParse.success) {
        expect(unionParse.data.kind).toBe("open");
      }
    });

    it("accepts supportedMajors on manifest entries and strips unrelated future keys", () => {
      const parsed = clientOpenFrameSchema.safeParse({
        kind: "open",
        token: "t-0",
        manifest: {
          "host.echo": {
            major: 2,
            minor: 3,
            supportedMajors: [1, 2],
            futureKey: true,
          },
        },
      });

      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.manifest["host.echo"]).toEqual({
          major: 2,
          minor: 3,
          supportedMajors: [1, 2],
        });
      }
    });

    it.each([
      { supportedMajors: [] },
      { supportedMajors: [-1] },
      { supportedMajors: [1.5] },
      { supportedMajors: ["1"] },
    ])("rejects malformed supportedMajors: %j", ({ supportedMajors }) => {
      expect(
        clientOpenFrameSchema.safeParse({
          kind: "open",
          token: "t-0",
          manifest: {
            "host.echo": {
              major: 2,
              minor: 3,
              supportedMajors,
            },
          },
        }).success,
      ).toBe(false);
    });

    it("pins current `open` frame wire bytes", () => {
      const frame = {
        kind: "open" as const,
        token: "t-0",
        manifest: {
          "host.status": { major: 1, minor: 0 },
          "worktree.listAllForHost": { major: 1, minor: 1 },
        },
      };

      const parsed = clientOpenFrameSchema.parse(frame);

      expect(JSON.stringify(parsed)).toBe(
        '{"kind":"open","token":"t-0","manifest":{"host.status":{"major":1,"minor":0},"worktree.listAllForHost":{"major":1,"minor":1}}}',
      );
    });

    it("accepts an `open` frame with an optional manifest channel", () => {
      const frame = {
        kind: "open" as const,
        token: "t-0",
        manifest: {
          "host.status": { major: 1, minor: 0 },
        },
        optionalManifest: {
          "future.method": { major: 1, minor: 0 },
        },
      };

      expect(clientOpenFrameSchema.parse(frame)).toEqual(frame);
      expect(clientFrameSchema.safeParse(frame).success).toBe(true);
    });

    it("models a shipped client `open` parser stripping future additive keys", () => {
      const legacyClientOpenFrameSchema = z.object({
        kind: z.literal("open"),
        token: z.string(),
        manifest: z.record(
          z.string(),
          z.object({
            major: z.number().int().nonnegative(),
            minor: z.number().int().nonnegative(),
          }),
        ),
      });

      const parsed = legacyClientOpenFrameSchema.parse({
        kind: "open",
        token: "t-0",
        manifest: { "host.status": { major: 1, minor: 0 } },
        optionalManifest: { "future.method": { major: 1, minor: 0 } },
      });

      expect(parsed).toEqual({
        kind: "open",
        token: "t-0",
        manifest: { "host.status": { major: 1, minor: 0 } },
      });
    });

    it("accepts a `request` frame carrying the dispatch envelope", () => {
      const frame = {
        kind: "request" as const,
        requestId: "req-1",
        method: "host.status",
        schemaVersion: { major: 1, minor: 0 },
        params: { hello: "world" },
      };

      expect(clientRequestFrameSchema.safeParse(frame).success).toBe(true);

      const unionParse = clientFrameSchema.safeParse(frame);
      expect(unionParse.success).toBe(true);
      if (unionParse.success && unionParse.data.kind === "request") {
        expect(unionParse.data.requestId).toBe("req-1");
        expect(unionParse.data.method).toBe("host.status");
        expect(unionParse.data.schemaVersion).toEqual({ major: 1, minor: 0 });
      }
    });

    it("accepts a persistent-session request with its own bearer and a request that omits one", () => {
      const withBearer = {
        kind: "request" as const,
        requestId: "req-bearer",
        method: "host.echo",
        schemaVersion: { major: 1, minor: 0 },
        params: { message: "hi" },
        token: "rotated-token",
        cloudAuthorized: false,
      };

      expect(clientRequestFrameSchema.parse(withBearer)).toEqual(withBearer);
      expect(clientFrameSchema.parse(withBearer)).toMatchObject({
        kind: "request",
        token: "rotated-token",
        cloudAuthorized: false,
      });

      const withoutBearer = {
        kind: "request" as const,
        requestId: "req-oneshot",
        method: "host.echo",
        schemaVersion: { major: 1, minor: 0 },
        params: { message: "hi" },
      };
      expect(clientRequestFrameSchema.parse(withoutBearer)).toEqual(
        withoutBearer,
      );
      expect(clientFrameSchema.safeParse(withoutBearer).success).toBe(true);
    });

    it("accepts a cancel frame on the client vocabulary", () => {
      const frame = { kind: "cancel" as const, requestId: "req-1" };

      expect(clientCancelFrameSchema.parse(frame)).toEqual(frame);
      const parsed = clientFrameSchema.parse(frame);
      expect(parsed).toEqual(frame);
    });

    it("keeps an unknown capability string on an open frame", () => {
      const frame = {
        kind: "open" as const,
        token: "t-0",
        manifest: { "host.status": { major: 1, minor: 0 } },
        capabilities: [
          UNARY_CAPABILITY_PERSISTENT_SESSION,
          "future.capability",
        ],
      };

      expect(clientOpenFrameSchema.parse(frame).capabilities).toEqual([
        "unary.persistentSession",
        "future.capability",
      ]);
    });

    it("accepts a client `fatalError` frame with full details", () => {
      const frame = {
        kind: "fatalError" as const,
        details: {
          code: "INCOMPATIBLE" as const,
          reason: "Incompatible methods: echo",
          incompatibleMethods: [
            {
              method: "echo",
              clientCanonical: { major: 2, minor: 0 },
              hostCanonical: { major: 1, minor: 1 },
              blocking: "no-bridge" as const,
            },
          ],
          upgradeGuidance: {
            clientShouldUpgrade: false,
            hostShouldUpgrade: true,
          },
        },
      };

      expect(clientFatalErrorFrameSchema.safeParse(frame).success).toBe(true);
      expect(clientFrameSchema.safeParse(frame).success).toBe(true);
    });

    it("rejects an `open` frame missing the manifest", () => {
      const frame = { kind: "open", token: "t-0" };
      expect(clientFrameSchema.safeParse(frame).success).toBe(false);
    });

    it("rejects a `request` frame with an empty requestId", () => {
      const frame = {
        kind: "request",
        requestId: "",
        method: "host.status",
        schemaVersion: { major: 1, minor: 0 },
        params: {},
      };
      expect(clientFrameSchema.safeParse(frame).success).toBe(false);
    });

    it("accepts a `fatalError` frame with a domain code", () => {
      const frame = {
        kind: "fatalError",
        details: {
          code: "CHAT_INVALID",
          reason: "Chat could not be read from persisted state",
          incompatibleMethods: null,
          upgradeGuidance: null,
        },
      };
      expect(clientFrameSchema.safeParse(frame).success).toBe(true);
    });

    it("rejects a `fatalError` frame with an empty code", () => {
      const frame = {
        kind: "fatalError",
        details: {
          code: "",
          reason: "bogus",
          incompatibleMethods: null,
          upgradeGuidance: null,
        },
      };
      expect(clientFrameSchema.safeParse(frame).success).toBe(false);
    });

    it("rejects a frame with an unknown kind", () => {
      const frame = { kind: "bogus" };
      expect(clientFrameSchema.safeParse(frame).success).toBe(false);
    });
  });

  describe("host frames", () => {
    it("accepts an `openAck` frame with the host manifest", () => {
      const frame = {
        kind: "openAck" as const,
        manifest: { "host.status": { major: 1, minor: 0 } },
      };

      expect(hostOpenAckFrameSchema.safeParse(frame).success).toBe(true);

      const unionParse = hostFrameSchema.safeParse(frame);
      expect(unionParse.success).toBe(true);
      if (unionParse.success) {
        expect(unionParse.data.kind).toBe("openAck");
      }
    });

    it("pins current `openAck` frame wire bytes", () => {
      const frame = {
        kind: "openAck" as const,
        manifest: {
          "host.status": { major: 1, minor: 0 },
          "worktree.listAllForHost": { major: 1, minor: 1 },
        },
      };

      const parsed = hostOpenAckFrameSchema.parse(frame);

      expect(JSON.stringify(parsed)).toBe(
        '{"kind":"openAck","manifest":{"host.status":{"major":1,"minor":0},"worktree.listAllForHost":{"major":1,"minor":1}}}',
      );
    });

    it("accepts an `openAck` frame with an optional manifest channel", () => {
      const frame = {
        kind: "openAck" as const,
        manifest: {
          "host.status": { major: 1, minor: 0 },
        },
        optionalManifest: {
          "future.method": { major: 1, minor: 0 },
        },
      };

      expect(hostOpenAckFrameSchema.parse(frame)).toEqual(frame);
      expect(hostFrameSchema.safeParse(frame).success).toBe(true);
    });

    it("models a shipped client `openAck` parser stripping future additive keys", () => {
      const legacyHostOpenAckFrameSchema = z.object({
        kind: z.literal("openAck"),
        manifest: z.record(
          z.string(),
          z.object({
            major: z.number().int().nonnegative(),
            minor: z.number().int().nonnegative(),
          }),
        ),
      });

      const parsed = legacyHostOpenAckFrameSchema.parse({
        kind: "openAck",
        manifest: { "host.status": { major: 1, minor: 0 } },
        optionalManifest: { "future.method": { major: 1, minor: 0 } },
      });

      expect(parsed).toEqual({
        kind: "openAck",
        manifest: { "host.status": { major: 1, minor: 0 } },
      });
    });

    it("accepts a `response` frame carrying a successful result", () => {
      const frame = {
        kind: "response" as const,
        requestId: "req-1",
        method: "host.status",
        schemaVersion: { major: 1, minor: 0 },
        result: { ready: true },
        error: null,
      };

      expect(hostResponseFrameSchema.safeParse(frame).success).toBe(true);

      const unionParse = hostFrameSchema.safeParse(frame);
      expect(unionParse.success).toBe(true);
      if (unionParse.success && unionParse.data.kind === "response") {
        expect(unionParse.data.requestId).toBe("req-1");
        expect(unionParse.data.error).toBeNull();
      }
    });

    it("accepts a `response` frame carrying an error envelope", () => {
      const frame = {
        kind: "response" as const,
        requestId: "req-1",
        method: "host.status",
        schemaVersion: { major: 1, minor: 0 },
        result: null,
        error: { code: "RPC_ERROR", message: "resolver failed" },
      };

      expect(hostResponseFrameSchema.safeParse(frame).success).toBe(true);
      expect(hostFrameSchema.safeParse(frame).success).toBe(true);
    });

    it("keeps WORKTREE_BUSY holders on a `response` error envelope", () => {
      const frame = {
        kind: "response" as const,
        requestId: "req-1",
        method: "worktree.delete",
        schemaVersion: { major: 1, minor: 1 },
        result: null,
        error: {
          code: "WORKTREE_BUSY",
          message: "in use",
          holders: [
            {
              ownerRef: {
                epicId: "e1",
                ownerKind: "terminal-agent",
                ownerId: "a1",
              },
              holdKind: "terminal-agent-pty",
              activity: "idle",
              label: "Claude Code",
            },
          ],
        },
      };

      const parsed = hostResponseFrameSchema.parse(frame);
      expect(parsed.error?.holders).toHaveLength(1);
      expect(parsed.error?.holders?.[0]?.holdKind).toBe("terminal-agent-pty");
    });

    it("keeps holdersRevision on a `response` error envelope", () => {
      const parsed = hostResponseFrameSchema.parse({
        kind: "response",
        requestId: "req-1",
        method: "worktree.delete",
        schemaVersion: { major: 1, minor: 2 },
        result: null,
        error: {
          code: "WORKTREE_HOLDERS_CHANGED",
          message: "holders changed",
          holdersRevision: "a".repeat(64),
        },
      });
      expect(parsed.error?.holdersRevision).toBe("a".repeat(64));
    });

    it("sanitizes a non-digest holdersRevision to absent rather than passing it through", () => {
      const parsed = hostResponseFrameSchema.parse({
        kind: "response",
        requestId: "req-1",
        method: "worktree.delete",
        schemaVersion: { major: 1, minor: 2 },
        result: null,
        error: {
          code: "WORKTREE_HOLDERS_CHANGED",
          message: "holders changed",
          holdersRevision: "rev-abc",
        },
      });
      expect(parsed.error?.holdersRevision).toBeUndefined();
    });

    it("sanitizes a malformed holdersRevision instead of rejecting the envelope", () => {
      const parsed = hostResponseFrameSchema.safeParse({
        kind: "response",
        requestId: "req-1",
        method: "worktree.delete",
        schemaVersion: { major: 1, minor: 2 },
        result: null,
        error: {
          code: "WORKTREE_BUSY",
          message: "in use",
          holdersRevision: 12,
        },
      });
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.error?.code).toBe("WORKTREE_BUSY");
        expect(parsed.data.error?.holdersRevision).toBeUndefined();
      }
    });

    it("sanitizes malformed holders instead of rejecting the error envelope", () => {
      const busy = hostResponseFrameSchema.safeParse({
        kind: "response",
        requestId: "req-1",
        method: "worktree.delete",
        schemaVersion: { major: 1, minor: 1 },
        result: null,
        error: {
          code: "WORKTREE_BUSY",
          message: "in use",
          holders: [{ not: "a holder" }],
        },
      });
      expect(busy.success).toBe(true);
      if (busy.success) {
        expect(busy.data.error?.code).toBe("WORKTREE_BUSY");
        expect(busy.data.error?.message).toBe("in use");
        expect(busy.data.error?.holders).toBeUndefined();
      }

      const other = hostResponseFrameSchema.safeParse({
        kind: "response",
        requestId: "req-2",
        method: "host.status",
        schemaVersion: { major: 1, minor: 0 },
        result: null,
        error: {
          code: "SOME_OTHER_ERROR",
          message: "resolver failed",
          holders: [{ not: "a holder" }],
        },
      });
      expect(other.success).toBe(true);
      if (other.success) {
        expect(other.data.error?.code).toBe("SOME_OTHER_ERROR");
        expect(other.data.error?.message).toBe("resolver failed");
        expect(other.data.error?.holders).toBeUndefined();
      }
    });

    it("accepts a host `fatalError` frame with UNAUTHORIZED code", () => {
      const frame = {
        kind: "fatalError" as const,
        details: {
          code: "UNAUTHORIZED" as const,
          reason: "Invalid token",
          incompatibleMethods: null,
          upgradeGuidance: null,
        },
      };

      expect(hostFatalErrorFrameSchema.safeParse(frame).success).toBe(true);
      expect(hostFrameSchema.safeParse(frame).success).toBe(true);
    });

    it("rejects an `openAck` with a malformed manifest entry", () => {
      const frame = {
        kind: "openAck",
        manifest: { "host.status": { major: -1, minor: 0 } },
      };
      expect(hostFrameSchema.safeParse(frame).success).toBe(false);
    });

    it("rejects a `response` frame missing the method", () => {
      const frame = {
        kind: "response",
        requestId: "req-1",
        schemaVersion: { major: 1, minor: 0 },
        result: null,
        error: null,
      };
      expect(hostFrameSchema.safeParse(frame).success).toBe(false);
    });

    it("accepts `retryable` on a response error and reads an omission as undefined", () => {
      const present = hostResponseErrorSchema.safeParse({
        code: "UNAUTHORIZED",
        message: "verifier unreachable",
        retryable: true,
      });
      expect(present.success).toBe(true);
      if (present.success) {
        expect(present.data.retryable).toBe(true);
      }
      const omitted = hostResponseErrorSchema.safeParse({
        code: "UNAUTHORIZED",
        message: "Invalid or expired token",
      });
      expect(omitted.success).toBe(true);
      if (omitted.success) {
        expect(omitted.data.retryable).toBeUndefined();
      }
      const framed = hostResponseFrameSchema.safeParse({
        kind: "response",
        requestId: "req-1",
        method: "host.echo",
        schemaVersion: { major: 1, minor: 0 },
        result: null,
        error: {
          code: "UNAUTHORIZED",
          message: "verifier unreachable",
          retryable: true,
        },
      });
      expect(framed.success).toBe(true);
      if (framed.success) {
        expect(framed.data.error?.retryable).toBe(true);
      }
    });

    it("rejects a non-boolean `retryable` on a response error", () => {
      const parsed = hostResponseErrorSchema.safeParse({
        code: "UNAUTHORIZED",
        message: "verifier unreachable",
        retryable: "yes",
      });
      expect(parsed.success).toBe(false);
    });

    it("preserves a valid update cause and sanitizes a malformed optional intent", () => {
      const update = hostResponseErrorSchema.safeParse({
        code: "HOST_RESTARTING",
        message: "Host is restarting for an update",
        retryable: true,
        restartIntent: {
          tombstoneId: "response-update-tombstone",
          expiresAt: null,
          cause: "update",
        },
      });
      expect(update.success).toBe(true);
      if (update.success) {
        expect(update.data.restartIntent).toEqual({
          tombstoneId: "response-update-tombstone",
          expiresAt: null,
          cause: "update",
        });
      }

      const absent = hostResponseErrorSchema.safeParse({
        code: "HOST_RESTARTING",
        message: "Host is restarting",
        retryable: true,
      });
      expect(absent.success).toBe(true);
      if (absent.success) {
        expect(absent.data.restartIntent).toBeUndefined();
      }

      const malformed = hostResponseErrorSchema.safeParse({
        code: "HOST_RESTARTING",
        message: "Host is restarting",
        retryable: true,
        restartIntent: {
          tombstoneId: "unknown-cause-tombstone",
          expiresAt: null,
          cause: "maintenance",
        },
      });
      expect(malformed.success).toBe(true);
      if (malformed.success) {
        expect(malformed.data.restartIntent).toBeUndefined();
      }
    });
  });

  describe("fatalErrorDetailsSchema", () => {
    it("keeps storage exhaustion optional across chat open peers", () => {
      const legacy = {
        code: "CHAT_OPEN_FAILED",
        reason: "Try again.",
        retryable: true,
        incompatibleMethods: null,
        upgradeGuidance: null,
      };
      const full = { ...legacy, storageFull: true };
      expect(fatalErrorDetailsSchema.parse(legacy)).toEqual(legacy);
      expect(fatalErrorDetailsSchema.parse(full)).toEqual(full);
      expect(
        fatalErrorDetailsSchema.omit({ storageFull: true }).parse(full),
      ).toEqual(legacy);
      expect(
        fatalErrorDetailsSchema.safeParse({ ...legacy, storageFull: false })
          .success,
      ).toBe(false);
    });

    it("accepts an INCOMPATIBLE detail with null incompatibleMethods", () => {
      const details = {
        code: "INCOMPATIBLE" as const,
        reason: "mirror compat failure",
        incompatibleMethods: null,
        upgradeGuidance: null,
      };
      expect(fatalErrorDetailsSchema.safeParse(details).success).toBe(true);
    });

    it("rejects an unknown blocking reason on an incompatible method", () => {
      const details = {
        code: "INCOMPATIBLE",
        reason: "bad",
        incompatibleMethods: [
          {
            method: "echo",
            clientCanonical: null,
            hostCanonical: null,
            blocking: "not-a-real-blocking",
          },
        ],
        upgradeGuidance: null,
      };
      expect(fatalErrorDetailsSchema.safeParse(details).success).toBe(false);
    });

    it("accepts a `retryable` transient-rejection flag", () => {
      const details = {
        code: "UNAUTHORIZED" as const,
        reason: "Signing key unavailable: request timed out",
        incompatibleMethods: null,
        upgradeGuidance: null,
        retryable: true,
      };
      const parsed = fatalErrorDetailsSchema.safeParse(details);
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.retryable).toBe(true);
      }
    });

    it("reads `retryable` as undefined when an older host omits it", () => {
      const details = {
        code: "UNAUTHORIZED" as const,
        reason: "Invalid token",
        incompatibleMethods: null,
        upgradeGuidance: null,
      };
      const parsed = fatalErrorDetailsSchema.safeParse(details);
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.retryable).toBeUndefined();
      }
    });

    it("rejects a non-boolean `retryable`", () => {
      const details = {
        code: "UNAUTHORIZED",
        reason: "bad",
        incompatibleMethods: null,
        upgradeGuidance: null,
        retryable: "yes",
      };
      expect(fatalErrorDetailsSchema.safeParse(details).success).toBe(false);
    });

    it("parses a restart tombstone and returns it intact (P1.4 / D5 / M1)", () => {
      const details = {
        code: HOST_RESTARTING_FATAL_CODE,
        reason: "The host is restarting and expects to be back shortly",
        incompatibleMethods: null,
        upgradeGuidance: null,
        retryable: true,
        restartIntent: {
          tombstoneId: "tombstone-1",
          expiresAt: 1_700_000_000_000,
        },
      };
      const parsed = fatalErrorDetailsSchema.safeParse(details);
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.restartIntent).toEqual({
          tombstoneId: "tombstone-1",
          expiresAt: 1_700_000_000_000,
        });
      }
    });

    it("preserves the typed update cause on a restart tombstone", () => {
      const details = {
        code: HOST_RESTARTING_FATAL_CODE,
        reason: "The host is restarting for an update",
        incompatibleMethods: null,
        upgradeGuidance: null,
        retryable: true,
        restartIntent: {
          tombstoneId: "update-tombstone-1",
          expiresAt: null,
          cause: "update",
        },
      };

      expect(fatalErrorDetailsSchema.parse(details).restartIntent).toEqual(
        details.restartIntent,
      );
    });

    it("rejects an unrecognised restart cause", () => {
      const details = {
        code: HOST_RESTARTING_FATAL_CODE,
        reason: "The host is restarting",
        incompatibleMethods: null,
        upgradeGuidance: null,
        retryable: true,
        restartIntent: {
          tombstoneId: "unknown-cause-tombstone",
          expiresAt: null,
          cause: "maintenance",
        },
      };

      expect(fatalErrorDetailsSchema.safeParse(details).success).toBe(false);
    });

    it("reads `restartIntent` as undefined on a frame from a host that predates the tombstone", () => {
      const details = {
        code: "UNAUTHORIZED" as const,
        reason: "Invalid token",
        incompatibleMethods: null,
        upgradeGuidance: null,
      };
      const parsed = fatalErrorDetailsSchema.safeParse(details);
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.restartIntent).toBeUndefined();
      }
    });

    it("keeps `taskUnavailable` on the details of a fatal frame", () => {
      const parsed = hostFatalErrorFrameSchema.parse({
        kind: "fatalError",
        details: {
          code: "EPIC_NOT_FOUND",
          reason: "The task could not be opened in the cloud",
          incompatibleMethods: null,
          upgradeGuidance: null,
          retryable: false,
          taskUnavailable: "not-in-cloud",
        },
      });
      expect(parsed.details.taskUnavailable).toBe("not-in-cloud");
    });

    it("is not `.strict()`: an unknown extra key is stripped rather than rejected - the exact mechanism that lets every shipped client tolerate a new additive field", () => {
      const details = {
        code: "UNAUTHORIZED",
        reason: "Invalid token",
        incompatibleMethods: null,
        upgradeGuidance: null,
        someFutureFieldThisSchemaHasNeverHeardOf: { nested: "value" },
      };
      const parsed = fatalErrorDetailsSchema.safeParse(details);
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect("someFutureFieldThisSchemaHasNeverHeardOf" in parsed.data).toBe(
          false,
        );
        expect(parsed.data).toEqual({
          code: "UNAUTHORIZED",
          reason: "Invalid token",
          incompatibleMethods: null,
          upgradeGuidance: null,
        });
      }
    });
  });

  describe("hostRestartIntentSchema", () => {
    it("accepts a tombstone with a numeric `expiresAt`", () => {
      const intent = {
        tombstoneId: "tombstone-1",
        expiresAt: 1_700_000_000_000,
      };
      const parsed = hostRestartIntentSchema.safeParse(intent);
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data).toEqual(intent);
      }
    });

    it("accepts `expiresAt: null` as a real answer, not a missing field", () => {
      const intent = { tombstoneId: "tombstone-1", expiresAt: null };
      const parsed = hostRestartIntentSchema.safeParse(intent);
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.expiresAt).toBeNull();
      }
    });

    it("rejects an empty `tombstoneId`", () => {
      const intent = { tombstoneId: "", expiresAt: null };
      expect(hostRestartIntentSchema.safeParse(intent).success).toBe(false);
    });
  });
});
