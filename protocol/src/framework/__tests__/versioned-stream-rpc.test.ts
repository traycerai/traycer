import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  defineStreamRpcContract,
  defineVersionedStreamRpcRegistry,
  validateVersionedStreamRpcRegistry,
  type UncheckedVersionedStreamRpcRegistry,
} from "@traycer/protocol/framework/versioned-stream-rpc";
import {
  buildStreamManifest,
  checkStreamCompatibility,
  checkStreamMethodCompatibility,
} from "@traycer/protocol/framework/stream-compat";
import {
  SERVES_EVERY_INSTALLED_MAJOR,
  selectConnectionManifestForPeer,
} from "@traycer/protocol/framework/capability-manifest";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";

const handshakeV10 = defineStreamRpcContract({
  method: "handshake.subscribe",
  schemaVersion: { major: 1, minor: 0 } as const,
  openRequestSchema: z.object({ id: z.string() }),
  serverFrameSchema: z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("snapshot"),
      hasBinaryPayload: z.literal(true),
    }),
    z.object({
      kind: z.literal("legacy"),
      hasBinaryPayload: z.literal(false),
    }),
  ]),
  clientFrameSchema: z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("ping"),
      hasBinaryPayload: z.literal(false),
    }),
  ]),
});

const handshakeV20 = defineStreamRpcContract({
  method: "handshake.subscribe",
  schemaVersion: { major: 2, minor: 0 } as const,
  openRequestSchema: z.object({ id: z.string(), generation: z.number() }),
  serverFrameSchema: z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("snapshot"),
      hasBinaryPayload: z.literal(true),
    }),
  ]),
  clientFrameSchema: z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("ping"),
      hasBinaryPayload: z.literal(false),
    }),
  ]),
});

/** Additive minor on major 1: one optional open-request field, same frames. */
const handshakeV11 = defineStreamRpcContract({
  method: "handshake.subscribe",
  schemaVersion: { major: 1, minor: 1 } as const,
  openRequestSchema: z.object({
    id: z.string(),
    // `.default(null)` is what makes this ADDITIVE, as the fixture's name
    // and comment claim: a v1.0 peer never sends the key, so a v1.1 schema
    // that required it would reject every v1.0 open request.
    resumeToken: z.string().nullable().default(null),
  }),
  serverFrameSchema: z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("snapshot"),
      hasBinaryPayload: z.literal(true),
    }),
    z.object({
      kind: z.literal("legacy"),
      hasBinaryPayload: z.literal(false),
    }),
  ]),
  clientFrameSchema: z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("ping"),
      hasBinaryPayload: z.literal(false),
    }),
  ]),
});

const MULTI_MAJOR_STREAM_REGISTRY = defineVersionedStreamRpcRegistry({
  "handshake.subscribe": {
    1: {
      latestMinor: 0,
      versions: { 0: { contract: handshakeV10 } },
    },
    2: {
      latestMinor: 0,
      versions: { 0: { contract: handshakeV20 } },
    },
  },
});

/**
 * Structural and schema-compatibility tests for the versioned streaming-RPC
 * framework. The real combined registry shipped from
 * `@traycer/protocol/host/registry` is validated in
 * `scripts/compat/__tests__/static-registries.test.ts`.
 */

describe("validateVersionedStreamRpcRegistry", () => {
  it("pins the latest minor of every line in hostStreamRpcRegistry", () => {
    // This branch's three status minors re-minted ABOVE the mainline's
    // delta-seed minor (@1.3): durability @1.4, promotion @1.5, s5 pass @1.6.
    // Mainline's own `epic.subscribe` work landed as a new MAJOR (@2.0), so it
    // does not move this number.
    expect(hostStreamRpcRegistry["epic.subscribe"][1].latestMinor).toBe(6);
    // The same re-mint rule on the chat line: mainline's @1.9 (Antigravity
    // anchors and delivery placement) stays frozen as staging shipped it,
    // provider fallback took @1.10 above it, the shell host on a resume
    // trigger and the queued managed-command item took @1.11 above that,
    // draft-image bridging took @1.12, and this branch's auto-mode line
    // re-minted above THAT at @1.13 - its fourth renumber. The port-forward
    // surface (the agent's forwards on the snapshot, `portForwardsChanged`,
    // and the queue item that reports one going `interrupted`) took @1.14.
    // Host-owned accepted-message delivery took @1.15. The approval card's
    // judge-reason tier took @1.16. The sender host on `send` /
    // `editUserMessage` and on the queued prompt item took @1.17. The model-routing
    // receipt (`providerNotice.receipt`) and the queue's `pausedReason` took @1.18;
    // the skeleton-resume open claim and retained-prefix count took @1.19.
    // The Claude-parity surfaces took @1.20. The Command Code harness id took
    // @1.21 (the released minors froze the row context without it). The
    // open-harness-id line, which reopens every heard-from harness leaf to a
    // string, took @1.22. A tool call's `mcpApp` stamp (an MCP App a tool
    // rendered) took @1.23. The queued prompt's `signInParked` mark took
    // @1.28. The html / canvas / file artifact operation kinds re-minted
    // above it at @1.30. A tool call's `artifact` stamp (an inline
    // `traycer_render_inline` artifact's manifest) took @1.31, canvas
    // annotations @1.32, and every artifact kind on an accumulated-change
    // tag @1.33.
    //
    // RESTATED rather than derived, deliberately: this file is the
    // change-detector for the line set, so deriving it from the registry would
    // assert the registry against itself.
    // @1.3 adds the optional `readOnly` mark for a body served from a
    // root-inline fragment; @1.2 remains frozen for older peers. @1.4 adds
    // the seed coverage receipt, @1.5 the optional chain position, @1.6
    // the client's minimum published-position request, @1.7 its question for
    // the records of earlier documents, @1.8 what it placed again of them,
    // @1.9 the export identity guard and @1.10 records that could not be read.
    expect(hostStreamRpcRegistry["artifact.subscribe"][1].latestMinor).toBe(10);
    expect(hostStreamRpcRegistry["canvas.subscribe"][1].latestMinor).toBe(1);
    // @1.50 carries the sandbox a tool call created; @1.51 shells on another
    // host; @1.52 a send's quoted person message; @1.53 a bot's reaction stamp;
    // @1.54 the requests an agent raises; @1.55 the previous-run retirement hold;
    // @1.56 the host half of reactions, with no schema of its own; @1.57
    // external messages and replies; @1.58 connector proposals; @1.59 a send's
    // next steps; @1.60 held records; @1.61 skill changes; @1.62 trigger proposals;
    // @1.63 access and publication; @1.64 the revisioned chat history fact;
    // @1.65 a steer with other settings ends the turn; the active turn names `midTurnSettings`;
    // @1.66 forwards on any port from 1; @1.67 a Codex chat's goal; @1.68 a waiting trigger card;
    // @1.69 the delivery's sender, @1.70 a secret request answered by the app's save;
    // @1.71 a send's `spoken`, and the same mark on a queued prompt;
    // @1.72 Focused view's own index.
    // @1.73 a bounded index suffix on the snapshot.
    // @1.74 a tool call's post, quiet line, answered message and webhook card.
    // @1.75 the text before the first snapshot.
    // @1.76 outside activity in the index and reading on replies.
    // @1.77 opening rows from the owner’s other computers.
    // @1.78 worker answers on the original arrival.
    // @1.79 confirms unchanged ranges of a running turn.
    // @1.80 reads the outcome of an earlier send.
    // @1.81 carries provider usage.
    // @1.82 carries relayed permissions.
    // @1.83 adds ordered record updates.
    expect(hostStreamRpcRegistry["chat.subscribe"][1].latestMinor).toBe(83);
    // @1.6 added the `viewer` intent on the open request; @1.7 added the
    // `viewer` client frame; @1.8 added the `viewers` server frame.
    expect(hostStreamRpcRegistry["terminal.subscribe"][1].latestMinor).toBe(8);
    expect(hostStreamRpcRegistry["browser.screencast"][2].latestMinor).toBe(17);
    // @1.1 carries the resume cursor that lets a reconnect skip the catch-up.
    expect(hostStreamRpcRegistry["worktree.changed"][1].latestMinor).toBe(1);
    // @1.10 adds the bot's description and @1.11 the external conversation
    // of a thread to chat-record rows; @1.12 states each row's transfer
    // watermark and has every `remove` name the whole chat identity; @1.13
    // states when each chat's first message was accepted; @1.14 adds positive
    // evidence of writing without a known time; @1.15 adds the required parent
    // kind; @1.16 adds `evicted` and the stamp of the list without agents.
    expect(
      hostStreamRpcRegistry["host.chatRecords.subscribe"][1].latestMinor,
    ).toBe(16);
    // @1.1 adds optional creator attribution to environment-owned chat rows,
    // @1.2 each row's `publicId`.
    expect(
      hostStreamRpcRegistry["environment.chats.subscribe"][1].latestMinor,
    ).toBe(2);
    // @1.3 carries `chatTier` on failed-frame chat-turn holders.
    expect(hostStreamRpcRegistry["worktree.deleteByPath"][1].latestMinor).toBe(
      3,
    );
    expect(
      hostStreamRpcRegistry["notifications.subscribe"][1].latestMinor,
    ).toBe(2);
    // The host feed's @1.9 carries copy deltas, @1.10 per-severity summaries,
    // @1.11 `request.opened` and @1.12 `bot.service` and `bot.told`; cloudFeed @1.17 adds `team.computer.claimed`, @1.16 adds `connector.request.ended`, @1.15 adds those two and `connector.approved`, @1.14 adds `setup.image.failed` and `setup.proposal.sent`, @1.13 adds the two task move kinds, @1.12 `a2a.review.pending`, @1.11 `a2a.review.decided`, @1.10 `request.opened`, @1.9
    // collaboration notices, @1.8 its read-only retirement widening and @1.7
    // its feedback-only widening.
    expect(
      hostStreamRpcRegistry["host.notifications.feed.subscribe"][1].latestMinor,
    ).toBe(12);
    expect(
      hostStreamRpcRegistry["host.notifications.cloudFeed.subscribe"][1]
        .latestMinor,
    ).toBe(17);
    // @1.1 carries the in-flight `opening` list and the session identity;
    // `simulator.stream` is still on the @1.0 it opened with.
    expect(hostStreamRpcRegistry["simulator.sessions"][1].latestMinor).toBe(1);
    expect(hostStreamRpcRegistry["simulator.stream"][1].latestMinor).toBe(0);
  });

  it("rejects a minor that drops a server-frame field from an earlier minor", () => {
    const snapshotV10 = defineStreamRpcContract({
      method: "stream.test",
      schemaVersion: { major: 1, minor: 0 } as const,
      openRequestSchema: z.object({ id: z.string() }),
      serverFrameSchema: z.discriminatedUnion("kind", [
        z.object({
          kind: z.literal("snapshot"),
          id: z.string(),
          hasBinaryPayload: z.literal(true),
        }),
        z.object({
          kind: z.literal("pong"),
          hasBinaryPayload: z.literal(false),
        }),
      ]),
      clientFrameSchema: z.discriminatedUnion("kind", [
        z.object({
          kind: z.literal("ping"),
          hasBinaryPayload: z.literal(false),
        }),
      ]),
    });

    const snapshotV11DropsField = defineStreamRpcContract({
      method: "stream.test",
      schemaVersion: { major: 1, minor: 1 } as const,
      openRequestSchema: z.object({ id: z.string() }),
      serverFrameSchema: z.discriminatedUnion("kind", [
        z.object({
          kind: z.literal("snapshot"),
          // `id` dropped across minors of the same major - not additive.
          hasBinaryPayload: z.literal(true),
        }),
        z.object({
          kind: z.literal("pong"),
          hasBinaryPayload: z.literal(false),
        }),
      ]),
      clientFrameSchema: z.discriminatedUnion("kind", [
        z.object({
          kind: z.literal("ping"),
          hasBinaryPayload: z.literal(false),
        }),
      ]),
    });

    const invalidRegistry: UncheckedVersionedStreamRpcRegistry = {
      "stream.test": {
        1: {
          latestMinor: 1,
          versions: {
            0: { contract: snapshotV10 },
            1: { contract: snapshotV11DropsField },
          },
        },
      },
    };

    expect(() => validateVersionedStreamRpcRegistry(invalidRegistry)).toThrow(
      "Minor 1.1 for method 'stream.test' drops serverFrame field 'snapshot.id' from 1.0",
    );
  });

  it("rejects a major bump whose sub-schemas are all purely additive", () => {
    const additiveV10 = defineStreamRpcContract({
      method: "stream.additive",
      schemaVersion: { major: 1, minor: 0 } as const,
      openRequestSchema: z.object({ id: z.string() }),
      serverFrameSchema: z.discriminatedUnion("kind", [
        z.object({
          kind: z.literal("snapshot"),
          hasBinaryPayload: z.literal(true),
        }),
      ]),
      clientFrameSchema: z.discriminatedUnion("kind", [
        z.object({
          kind: z.literal("ping"),
          hasBinaryPayload: z.literal(false),
        }),
      ]),
    });

    const additiveV20 = defineStreamRpcContract({
      method: "stream.additive",
      schemaVersion: { major: 2, minor: 0 } as const,
      // Every sub-schema strictly adds fields - no drop, no change - so this
      // should have shipped as 1.1 rather than 2.0.
      openRequestSchema: z.object({
        id: z.string(),
        extra: z.string(),
      }),
      serverFrameSchema: z.discriminatedUnion("kind", [
        z.object({
          kind: z.literal("snapshot"),
          hasBinaryPayload: z.literal(true),
          newField: z.string(),
        }),
      ]),
      clientFrameSchema: z.discriminatedUnion("kind", [
        z.object({
          kind: z.literal("ping"),
          hasBinaryPayload: z.literal(false),
          correlationId: z.string(),
        }),
      ]),
    });

    const invalidRegistry: UncheckedVersionedStreamRpcRegistry = {
      "stream.additive": {
        1: {
          latestMinor: 0,
          versions: {
            0: { contract: additiveV10 },
          },
        },
        2: {
          latestMinor: 0,
          versions: {
            0: { contract: additiveV20 },
          },
        },
      },
    };

    expect(() => validateVersionedStreamRpcRegistry(invalidRegistry)).toThrow(
      "Major bump 1 -> 2 for method 'stream.additive' is not a breaking change (could have shipped as a minor)",
    );
  });

  it("accepts a major bump that drops a server-frame variant", () => {
    const breakingV10 = defineStreamRpcContract({
      method: "stream.breaking",
      schemaVersion: { major: 1, minor: 0 } as const,
      openRequestSchema: z.object({ id: z.string() }),
      serverFrameSchema: z.discriminatedUnion("kind", [
        z.object({
          kind: z.literal("snapshot"),
          hasBinaryPayload: z.literal(true),
        }),
        z.object({
          kind: z.literal("legacy"),
          hasBinaryPayload: z.literal(false),
        }),
      ]),
      clientFrameSchema: z.discriminatedUnion("kind", [
        z.object({
          kind: z.literal("ping"),
          hasBinaryPayload: z.literal(false),
        }),
      ]),
    });

    const breakingV20 = defineStreamRpcContract({
      method: "stream.breaking",
      schemaVersion: { major: 2, minor: 0 } as const,
      openRequestSchema: z.object({ id: z.string() }),
      serverFrameSchema: z.discriminatedUnion("kind", [
        z.object({
          kind: z.literal("snapshot"),
          hasBinaryPayload: z.literal(true),
        }),
      ]),
      clientFrameSchema: z.discriminatedUnion("kind", [
        z.object({
          kind: z.literal("ping"),
          hasBinaryPayload: z.literal(false),
        }),
      ]),
    });

    expect(() =>
      defineVersionedStreamRpcRegistry({
        "stream.breaking": {
          1: {
            latestMinor: 0,
            versions: {
              0: { contract: breakingV10 },
            },
          },
          2: {
            latestMinor: 0,
            versions: {
              0: { contract: breakingV20 },
            },
          },
        },
      }),
    ).not.toThrow();
  });

  it("rejects a contract whose method does not match the registry key", () => {
    const misnamedV10 = defineStreamRpcContract({
      method: "stream.other",
      schemaVersion: { major: 1, minor: 0 } as const,
      openRequestSchema: z.object({}),
      serverFrameSchema: z.discriminatedUnion("kind", [
        z.object({
          kind: z.literal("pong"),
          hasBinaryPayload: z.literal(false),
        }),
      ]),
      clientFrameSchema: z.discriminatedUnion("kind", [
        z.object({
          kind: z.literal("ping"),
          hasBinaryPayload: z.literal(false),
        }),
      ]),
    });

    const invalidRegistry: UncheckedVersionedStreamRpcRegistry = {
      "stream.expected": {
        1: {
          latestMinor: 0,
          versions: {
            0: { contract: misnamedV10 },
          },
        },
      },
    };

    expect(() => validateVersionedStreamRpcRegistry(invalidRegistry)).toThrow(
      "Contract method 'stream.other' does not match registry method 'stream.expected'",
    );
  });
});

describe("stream compatibility", () => {
  it("allows a compatible subscribed method when another stream method has major skew", () => {
    const currentManifest = buildStreamManifest(
      hostStreamRpcRegistry,
      SERVES_EVERY_INSTALLED_MAJOR,
    );
    // A hypothetical peer on some future, unbridgeable chat.subscribe major -
    // exercises the method-isolation property below, independent of
    // chat.subscribe's real, currently-bridgeable version history.
    const skewedManifest = {
      ...currentManifest,
      "chat.subscribe": { major: 2, minor: 0 },
    };

    const fullConnection = checkStreamCompatibility(
      hostStreamRpcRegistry,
      currentManifest,
      skewedManifest,
      "host",
    );
    expect(fullConnection.ok).toBe(false);

    const epicSubscribe = checkStreamMethodCompatibility(
      hostStreamRpcRegistry,
      currentManifest,
      skewedManifest,
      "host",
      "epic.subscribe",
    );
    expect(epicSubscribe.ok).toBe(true);

    const chatSubscribe = checkStreamMethodCompatibility(
      hostStreamRpcRegistry,
      currentManifest,
      skewedManifest,
      "host",
      "chat.subscribe",
    );
    expect(chatSubscribe.ok).toBe(false);
  });

  it("bridges a new multi-major peer to a frozen legacy peer through major 1", () => {
    const currentManifest = buildStreamManifest(
      MULTI_MAJOR_STREAM_REGISTRY,
      SERVES_EVERY_INSTALLED_MAJOR,
    );
    const legacyManifest = {
      ...currentManifest,
      "handshake.subscribe": { major: 1, minor: 0 },
    };

    const fromNewSide = checkStreamMethodCompatibility(
      MULTI_MAJOR_STREAM_REGISTRY,
      currentManifest,
      legacyManifest,
      "host",
      "handshake.subscribe",
    );
    const fromLegacySide = checkStreamMethodCompatibility(
      MULTI_MAJOR_STREAM_REGISTRY,
      legacyManifest,
      currentManifest,
      "client",
      "handshake.subscribe",
    );

    expect(fromNewSide).toEqual({ ok: true });
    expect(fromLegacySide).toEqual({ ok: true });
  });

  /**
   * A retained MAJOR is not a retained released contract.
   *
   * This is the negative twin of the test above. Same shape - a multi-major
   * side meeting a frozen peer pinned at `1.0` - except the retained major-1
   * line has DELETED its `v1.0` registration while keeping the line alive at
   * `1.1`. `highestSharedMajor` still answers 1, so before this guard both
   * release oracles went green while the runtime rejected that peer at
   * subscribe time: the handshake selects a concrete `{major, minor}`, and
   * `1.0` was no longer installed to select.
   *
   * That gap is the whole reason the oracles exist, so it has to fail HERE,
   * loudly, at the layer that is supposed to catch it before release.
   */
  it("refuses a peer pinned to a released minor the retained major line no longer installs", () => {
    const registryMissingV10 = defineVersionedStreamRpcRegistry({
      "handshake.subscribe": {
        1: {
          latestMinor: 1,
          versions: { 1: { contract: handshakeV11 } },
        },
        2: {
          latestMinor: 0,
          versions: { 0: { contract: handshakeV20 } },
        },
      },
    });
    const currentManifest = buildStreamManifest(
      registryMissingV10,
      SERVES_EVERY_INSTALLED_MAJOR,
    );
    // Exactly what a frozen host-v1.0.0 fixture advertises.
    const legacyManifest = {
      ...currentManifest,
      "handshake.subscribe": { major: 1, minor: 0 },
    };

    const fromNewSide = checkStreamMethodCompatibility(
      registryMissingV10,
      currentManifest,
      legacyManifest,
      "host",
      "handshake.subscribe",
    );

    expect(fromNewSide.ok).toBe(false);
    if (fromNewSide.ok) {
      throw new Error("expected the deleted released minor to be refused");
    }
    expect(fromNewSide.details.code).toBe("INCOMPATIBLE");

    // Control: restoring v1.0 to the same line makes it bridge again, so the
    // refusal above is attributable to the missing minor and nothing else.
    const registryWithV10 = defineVersionedStreamRpcRegistry({
      "handshake.subscribe": {
        1: {
          latestMinor: 1,
          versions: {
            0: { contract: handshakeV10 },
            1: { contract: handshakeV11 },
          },
        },
        2: {
          latestMinor: 0,
          versions: { 0: { contract: handshakeV20 } },
        },
      },
    });
    const restoredManifest = buildStreamManifest(
      registryWithV10,
      SERVES_EVERY_INSTALLED_MAJOR,
    );
    expect(
      checkStreamMethodCompatibility(
        registryWithV10,
        restoredManifest,
        { ...restoredManifest, "handshake.subscribe": { major: 1, minor: 0 } },
        "host",
        "handshake.subscribe",
      ),
    ).toEqual({ ok: true });
  });

  it("keeps a method incompatible when the advertised majors do not intersect", () => {
    const currentManifest = buildStreamManifest(
      MULTI_MAJOR_STREAM_REGISTRY,
      SERVES_EVERY_INSTALLED_MAJOR,
    );
    const peerManifest = {
      ...currentManifest,
      "handshake.subscribe": {
        major: 3,
        minor: 0,
        supportedMajors: [3],
      },
    };

    const result = checkStreamMethodCompatibility(
      MULTI_MAJOR_STREAM_REGISTRY,
      currentManifest,
      peerManifest,
      "host",
      "handshake.subscribe",
    );

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error("expected incompatible stream method");
    }
    expect(result.details.code).toBe("INCOMPATIBLE");
    expect(result.details.incompatibleMethods).toEqual([
      {
        method: "handshake.subscribe",
        clientCanonical: { major: 3, minor: 0, supportedMajors: [3] },
        hostCanonical: currentManifest["handshake.subscribe"],
        blocking: "no-bridge",
      },
    ]);
  });

  // Regression guard for the release-v1.1.0 RC incident: chat.subscribe
  // bumped to a new major (dropping the v1.0 registration entirely) and broke
  // every host still running host-v1.0.0. Fixed by keeping chat.subscribe on
  // major 1 and shipping the background-items controls as additive minors, so a
  // current app must still bridge to a host that only advertises 1.0.
  it("bridges chat.subscribe@1.3 to a host still on chat.subscribe@1.0 (host-v1.0.0)", () => {
    const currentManifest = buildStreamManifest(
      hostStreamRpcRegistry,
      SERVES_EVERY_INSTALLED_MAJOR,
    );
    const hostV100Manifest = {
      ...currentManifest,
      "chat.subscribe": { major: 1, minor: 0 },
    };

    const fullConnection = checkStreamCompatibility(
      hostStreamRpcRegistry,
      currentManifest,
      hostV100Manifest,
      "client",
    );
    expect(fullConnection.ok).toBe(true);

    // Mirrored host-role check: host-v1.0.0 itself, running this same check
    // from its own (older) side against a 1.2 client's manifest, must reach the
    // same verdict - the host's own subscribe-time compatibility gate runs with
    // `selfRole: "host"`, not "client".
    const fullConnectionAsHost = checkStreamCompatibility(
      hostStreamRpcRegistry,
      hostV100Manifest,
      currentManifest,
      "host",
    );
    expect(fullConnectionAsHost.ok).toBe(true);

    const chatSubscribeAsHost = checkStreamMethodCompatibility(
      hostStreamRpcRegistry,
      hostV100Manifest,
      currentManifest,
      "host",
      "chat.subscribe",
    );
    expect(chatSubscribeAsHost.ok).toBe(true);

    const chatSubscribe = checkStreamMethodCompatibility(
      hostStreamRpcRegistry,
      currentManifest,
      hostV100Manifest,
      "client",
      "chat.subscribe",
    );
    expect(chatSubscribe.ok).toBe(true);
  });

  it("builds an old-host openAck without browser methods while existing streams remain compatible", () => {
    const {
      "browser.sessions": browserSessionsRegistry,
      "browser.screencast": browserScreencastRegistry,
      ...oldHostStreamRpcRegistry
    } = hostStreamRpcRegistry;
    void browserSessionsRegistry;
    void browserScreencastRegistry;

    const newGuiManifest = buildStreamManifest(
      hostStreamRpcRegistry,
      SERVES_EVERY_INSTALLED_MAJOR,
    );
    const oldHostManifest = buildStreamManifest(
      oldHostStreamRpcRegistry,
      SERVES_EVERY_INSTALLED_MAJOR,
    );
    // The host's openAck advertises its own manifest intersected with the
    // peer's. `deriveOpenAckManifest` itself lives in the host and is not
    // importable here, but both of its steps are protocol primitives, so the
    // intersection is reproduced rather than assumed: drop the methods the
    // peer never named, then select the shared major/minor per method.
    const peerNamedHostManifest = Object.fromEntries(
      Object.entries(oldHostManifest).filter(([method]) =>
        Object.prototype.hasOwnProperty.call(newGuiManifest, method),
      ),
    );
    const openAckManifest = selectConnectionManifestForPeer(
      oldHostStreamRpcRegistry,
      peerNamedHostManifest,
      newGuiManifest,
    );

    // The new GUI names every method this old host serves, so the
    // intersection is the old host's own manifest verbatim.
    expect(openAckManifest).toEqual(oldHostManifest);
    expect(openAckManifest["browser.sessions"]).toBeUndefined();
    expect(openAckManifest["browser.screencast"]).toBeUndefined();
    expect(openAckManifest["terminal.subscribe"]).toEqual({
      major: 1,
      minor: 8,
    });

    const terminalAsHost = checkStreamMethodCompatibility(
      oldHostStreamRpcRegistry,
      oldHostManifest,
      newGuiManifest,
      "host",
      "terminal.subscribe",
    );
    expect(terminalAsHost.ok).toBe(true);

    const browserSessionsAsClient = checkStreamMethodCompatibility(
      hostStreamRpcRegistry,
      newGuiManifest,
      openAckManifest,
      "client",
      "browser.sessions",
    );
    expect(browserSessionsAsClient.ok).toBe(false);

    const browserScreencastAsClient = checkStreamMethodCompatibility(
      hostStreamRpcRegistry,
      newGuiManifest,
      openAckManifest,
      "client",
      "browser.screencast",
    );
    expect(browserScreencastAsClient.ok).toBe(false);

    const terminalAsClient = checkStreamMethodCompatibility(
      hostStreamRpcRegistry,
      newGuiManifest,
      openAckManifest,
      "client",
      "terminal.subscribe",
    );
    expect(terminalAsClient.ok).toBe(true);
  });
});

describe("retired whole-document stream compatibility", () => {
  const liveHostManifest = buildStreamManifest(
    hostStreamRpcRegistry,
    SERVES_EVERY_INSTALLED_MAJOR,
  );
  const roomlessHostManifest = { ...liveHostManifest };
  delete roomlessHostManifest["epic.subscribe"];
  delete roomlessHostManifest["notifications.subscribe"];
  const retiredMethods = [
    ...Array.from({ length: 7 }, (_, minor) => ({
      method: "epic.subscribe",
      minor,
      reason: "Update Traycer to open this task.",
    })),
    ...Array.from({ length: 3 }, (_, minor) => ({
      method: "notifications.subscribe",
      minor,
      reason: "Update Traycer to open your inbox.",
    })),
  ];

  it.each(retiredMethods)(
    "$method@1.$minor directs the client to update on both sides of the handshake",
    ({ method, minor, reason }) => {
      const mixedClientManifest = {
        ...roomlessHostManifest,
        [method]: { major: 1, minor },
      };
      const hostRole = checkStreamMethodCompatibility(
        hostStreamRpcRegistry,
        roomlessHostManifest,
        mixedClientManifest,
        "host",
        method,
      );
      const clientRole = checkStreamMethodCompatibility(
        hostStreamRpcRegistry,
        mixedClientManifest,
        roomlessHostManifest,
        "client",
        method,
      );
      const expected = {
        ok: false,
        details: {
          code: "INCOMPATIBLE",
          reason,
          incompatibleMethods: null,
          upgradeGuidance: {
            clientShouldUpgrade: true,
            hostShouldUpgrade: false,
          },
        },
      };
      expect(hostRole).toEqual(expected);
      expect(clientRole).toEqual(expected);
    },
  );

  it.each([
    { method: "epic.subscribe", major: 1, minor: 7 },
    { method: "notifications.subscribe", major: 1, minor: 3 },
    { method: "epic.subscribe", major: 2, minor: 0 },
    { method: "notifications.subscribe", major: 2, minor: 0 },
    { method: "future.room.subscribe", major: 1, minor: 0 },
  ])(
    "does not apply room guidance to $method@$major.$minor",
    ({ method, major, minor }) => {
      const peerManifest = {
        ...roomlessHostManifest,
        [method]: { major, minor },
      };
      const result = checkStreamMethodCompatibility(
        hostStreamRpcRegistry,
        roomlessHostManifest,
        peerManifest,
        "host",
        method,
      );
      expect(result).toMatchObject({
        ok: false,
        details: {
          code: "INCOMPATIBLE",
          upgradeGuidance: {
            clientShouldUpgrade: false,
            hostShouldUpgrade: true,
          },
        },
      });
    },
  );

  it.each([
    "epic.state.subscribe",
    "epic.status.subscribe",
    "artifact.subscribe",
    "chat.subscribe",
    "terminal.subscribe",
  ])(
    "keeps available split/editor and non-room method %s compatible",
    (method) => {
      const mixedClientManifest = {
        ...roomlessHostManifest,
        "epic.subscribe": { major: 1, minor: 6 },
        "notifications.subscribe": { major: 1, minor: 2 },
      };
      expect(
        checkStreamMethodCompatibility(
          hostStreamRpcRegistry,
          roomlessHostManifest,
          mixedClientManifest,
          "host",
          method,
        ),
      ).toEqual({ ok: true });
    },
  );

  it.each([
    { missing: ["epic.subscribe"], newerChat: false },
    { missing: ["notifications.subscribe"], newerChat: false },
    {
      missing: ["epic.subscribe", "notifications.subscribe"],
      newerChat: false,
    },
    { missing: ["epic.subscribe", "notifications.subscribe"], newerChat: true },
  ])(
    "preserves full-manifest details for $missing and newer chat $newerChat",
    ({ missing, newerChat }) => {
      const host = { ...liveHostManifest };
      const client: typeof liveHostManifest = {
        ...liveHostManifest,
        "epic.subscribe": { major: 1, minor: 6 },
        "notifications.subscribe": { major: 1, minor: 1 },
        ...(newerChat ? { "chat.subscribe": { major: 2, minor: 0 } } : {}),
      };
      for (const method of missing) delete host[method];
      const incompatibleMethods = missing.map((method) => ({
        method,
        clientCanonical: client[method],
        hostCanonical: null,
        blocking: "host-missing-method",
      }));
      const expected = {
        ok: false,
        details: {
          code: "INCOMPATIBLE",
          reason: `Incompatible methods: ${[...(newerChat ? ["chat.subscribe"] : []), ...missing].join(", ")}`,
          incompatibleMethods: [
            ...(newerChat
              ? [
                  {
                    method: "chat.subscribe",
                    clientCanonical: client["chat.subscribe"],
                    hostCanonical: host["chat.subscribe"],
                    blocking: "no-bridge",
                  },
                ]
              : []),
            ...incompatibleMethods,
          ],
          upgradeGuidance: {
            clientShouldUpgrade: false,
            hostShouldUpgrade: true,
          },
        },
      };
      expect(
        checkStreamCompatibility(hostStreamRpcRegistry, host, client, "host"),
      ).toEqual(expected);
      expect(
        checkStreamCompatibility(hostStreamRpcRegistry, client, host, "client"),
      ).toEqual(expected);
    },
  );
});
