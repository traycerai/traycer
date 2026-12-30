/**
 * `createEpicArtifactBodyLanes` - the demand tracker that turns "which bodies
 * is someone looking at" into `artifact.subscribe@1.0` adapters, matched to
 * the epoch the records lane is currently serving.
 *
 * Every test here drives the real function through a COUNTING artifact stream
 * factory - copied from `open-epic/__tests__/lane-adapter-probe.test.ts` - that
 * records what each constructed client was built with and captures its
 * `ArtifactStreamCallbacks` so a test can deliver real `doc` / `unavailable`
 * frames, built through the wire's own zod schema rather than hand-rolled.
 * Nothing here mocks `createArtifactLaneAdapter` itself: the adapter, the
 * `lane-body-translation` seam, and the body-lanes module all run for real, so
 * what is pinned is the composed behaviour, not a stubbed contract.
 *
 * The eight pins below are, in order: demand held before an epoch exists
 * (the cold-open shape); idempotence under one epoch; an epoch change
 * rebuilding rather than reusing an adapter; the `release`-forgets /
 * `detachAll`-remembers asymmetry; `sendUpdate` queuing (never dropping) a
 * user's edit before the body is seeded; `sendUpdate` stamping the guid
 * learned from the seed; `sendAwareness` dropping (never queuing) presence
 * with nowhere to go; and a `stale-authority-epoch` frame requesting a replica
 * replacement rather than reading as an availability change.
 */
import { describe, expect, it } from "vitest";
import type {
  ArtifactLaneStreamClient,
  ArtifactStreamClientFactory,
} from "@traycer-clients/shared/epic-lanes";
import type {
  ArtifactDocFrame,
  ArtifactStreamCallbacks,
  ArtifactUnavailableFrame,
} from "@traycer-clients/shared/host-transport/artifact-stream-client";
import type { ReplicaReplacementReason } from "@traycer-clients/shared/replica-runtime";
import {
  artifactSubscribeServerFrameSchemaV10,
  artifactSubscribeServerFrameSchemaV12,
  MAX_ARTIFACT_SESSION_RECORDS,
  type ArtifactSubscribeUnavailableCodeV12,
} from "@traycer/protocol/host/epic/artifact-subscribe";
import {
  createEpicArtifactBodyLanes,
  type EpicArtifactBodyLanes,
} from "../epic-artifact-body-lanes";
import type { EpicRoomEvent } from "../epic-runtime-events";
import { createRendererRuntimeEnvironment } from "../runtime-environment";

// ── Narrowing helper - throw rather than a non-null assertion, so a wrong
//    count reports WHERE it went wrong instead of a bare "possibly undefined"
//    type error. Same shape as the probe test's `requireSupport`. ──────────

function requireAt<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) {
    throw new Error(
      `expected an item at index ${index}, but only ${items.length} were recorded`,
    );
  }
  return item;
}

// ── Real wire frames, built through the schema's own `.parse` and narrowed -
//    never hand-rolled, per the module's own "epoch changes meaning" and
//    "delta vs full seed" warnings about drifting from the contract. ───────

function buildDocFrame(fields: {
  readonly authorityEpoch: string;
  readonly artifactId: string;
  readonly docGuid: string;
}): ArtifactDocFrame {
  const parsed = artifactSubscribeServerFrameSchemaV10.parse({
    kind: "doc",
    authorityEpoch: fields.authorityEpoch,
    artifactId: fields.artifactId,
    docGuid: fields.docGuid,
    stateVectorBase64: "AA==",
    hasBinaryPayload: true,
  });
  if (parsed.kind !== "doc") {
    throw new Error(`expected a doc frame, got ${parsed.kind}`);
  }
  return parsed;
}

function buildUnavailableFrame(fields: {
  readonly authorityEpoch: string;
  readonly artifactId: string;
  readonly code: ArtifactSubscribeUnavailableCodeV12;
  readonly terminal: boolean;
}): ArtifactUnavailableFrame {
  const parsed = artifactSubscribeServerFrameSchemaV12.parse({
    kind: "unavailable",
    authorityEpoch: fields.authorityEpoch,
    artifactId: fields.artifactId,
    code: fields.code,
    reason: "test reason",
    terminal: fields.terminal,
    hasBinaryPayload: false,
  });
  if (parsed.kind !== "unavailable") {
    throw new Error(`expected an unavailable frame, got ${parsed.kind}`);
  }
  return parsed;
}

// ── The counting artifact factory - the harness style
//    `lane-adapter-probe.test.ts` uses, extended to capture each client's
//    callbacks (so a test can deliver frames) and its outbound calls (so a
//    test can assert on what the adapter sent down the wire). ─────────────

interface ApplyUpdateCall {
  readonly docGuid: string;
  readonly update: Uint8Array;
}

interface ConstructedArtifactClient {
  readonly artifactId: string;
  readonly authorityEpoch: string;
  readonly callbacks: ArtifactStreamCallbacks;
  readonly applyUpdateCalls: readonly ApplyUpdateCall[];
  readonly awarenessCalls: readonly Uint8Array[];
  /** The earlier documents each question about saved edits named. */
  readonly recordQuestions: readonly (readonly string[])[];
  closeCount(): number;
}

interface CountingArtifactFactory {
  readonly factory: ArtifactStreamClientFactory;
  readonly clients: readonly ConstructedArtifactClient[];
}

function createCountingArtifactFactory(
  answerNothing: boolean,
): CountingArtifactFactory {
  const clients: ConstructedArtifactClient[] = [];
  const factory: ArtifactStreamClientFactory = ({
    artifactId,
    authorityEpoch,
    callbacks,
  }): ArtifactLaneStreamClient => {
    const applyUpdateCalls: ApplyUpdateCall[] = [];
    const awarenessCalls: Uint8Array[] = [];
    const recordQuestions: (readonly string[])[] = [];
    let closes = 0;
    clients.push({
      artifactId,
      authorityEpoch,
      callbacks,
      applyUpdateCalls,
      awarenessCalls,
      recordQuestions,
      closeCount: () => closes,
    });
    return {
      applyUpdate: (docGuid, update) => {
        applyUpdateCalls.push({ docGuid, update });
      },
      awareness: (frame) => {
        awarenessCalls.push(frame);
      },
      needSessionRecords: (_docGuid, _requestId, sessions) => {
        recordQuestions.push(sessions);
        if (!answerNothing) return false;
        queueMicrotask(() =>
          callbacks.onSessionRecords({
            kind: "sessionRecords",
            hasBinaryPayload: false,
            artifactId,
            authorityEpoch,
            docGuid: _docGuid,
            requestId: _requestId,
            records: sessions.map((docGuid) => ({
              docGuid,
              result: "nothing" as const,
            })),
          }),
        );
        return true;
      },
      close: () => {
        closes += 1;
      },
    };
  };
  return { factory, clients };
}

// ── Runtime construction - a real `createEpicArtifactBodyLanes` wired to the
//    counting factory, with a controllable authority-epoch source. Every
//    other source is a plain recording fake: this module's only real
//    collaborators are the epoch reader and the factory it is asked to
//    open lanes through. ─────────────────────────────────────────────────

interface LanesRig {
  readonly lanes: EpicArtifactBodyLanes;
  readonly artifacts: CountingArtifactFactory;
  readonly roomEvents: readonly EpicRoomEvent[];
  readonly replacementReasons: readonly ReplicaReplacementReason[];
  /**
   * How many times this module reported the host refusing
   * `artifact.subscribe`. Exposed so a pin can assert the count rather than
   * merely that it happened - the arm above coalesces across tiles, and a
   * per-tile fan-out is only visible as a number.
   */
  laneUnsupportedCount(): number;
  setAuthorityEpoch(epoch: string | null): void;
  /**
   * Runs inside every room event delivery, after it is recorded: the seam a
   * consumer reacts to an availability change through, synchronously.
   */
  setRoomEventReaction(reaction: (() => void) | null): void;
  /**
   * What the runtime does inside a replacement request. It answers one by
   * tearing the lanes down, and one already answered by doing nothing.
   */
  setReplacementReaction(reaction: (() => void) | null): void;
}

/**
 * `initialAuthorityEpoch` is required, not optional, so every call site
 * states up front whether it is exercising the cold-open (`null`) shape or
 * the already-known-epoch shape.
 */
function createLanesRig(
  initialAuthorityEpoch: string | null,
  position: number | null,
): LanesRig {
  const artifacts = createCountingArtifactFactory(position !== null);
  const roomEvents: EpicRoomEvent[] = [];
  const replacementReasons: ReplicaReplacementReason[] = [];
  /**
   * How many times the host has been observed refusing `artifact.subscribe`.
   * Counted rather than flagged: the arm above coalesces across tiles, and a
   * per-tile fan-out would show up here as a number greater than one.
   */
  let laneUnsupportedCount = 0;
  let authorityEpoch = initialAuthorityEpoch;
  let roomEventReaction: (() => void) | null = null;
  let replacementReaction: (() => void) | null = null;
  const lanes = createEpicArtifactBodyLanes({
    epicId: "epic-1",
    environment: createRendererRuntimeEnvironment(),
    streamClientFactory: artifacts.factory,
    readAuthorityEpoch: () => authorityEpoch,
    readBodyPosition: () => position,
    readDocSeed: () => null,
    isDisposed: () => false,
    onRoomEvent: (event) => {
      roomEvents.push(event);
      roomEventReaction?.();
    },
    onReplacementRequested: (reason) => {
      replacementReasons.push(reason);
      replacementReaction?.();
    },
    onLaneUnsupported: () => {
      laneUnsupportedCount += 1;
    },
  });
  return {
    lanes,
    artifacts,
    roomEvents,
    replacementReasons,
    laneUnsupportedCount: () => laneUnsupportedCount,
    setAuthorityEpoch: (epoch) => {
      authorityEpoch = epoch;
    },
    setRoomEventReaction: (reaction) => {
      roomEventReaction = reaction;
    },
    setReplacementReaction: (reaction) => {
      replacementReaction = reaction;
    },
  };
}

describe("createEpicArtifactBodyLanes - demand-tracked artifact body lanes", () => {
  it("restarts only the discarded lane and preserves its shared demand", () => {
    const rig = createLanesRig("epoch-live", null);
    rig.lanes.ensureAttached("art-1");
    rig.lanes.ensureAttached("art-1");
    rig.lanes.ensureAttached("art-2");
    const discarded = rig.artifacts.clients.at(0);
    const other = rig.artifacts.clients.at(1);
    if (discarded === undefined || other === undefined) {
      throw new Error("expected both body lanes");
    }

    rig.lanes.restartAfterDiscard("art-1");
    expect(discarded.closeCount()).toBe(1);
    expect(other.closeCount()).toBe(0);
    expect(rig.artifacts.clients.map(({ artifactId }) => artifactId)).toEqual([
      "art-1",
      "art-2",
      "art-1",
    ]);
    rig.lanes.release("art-1", "superseded");
    expect(rig.lanes.attachedArtifactIds()).toContain("art-1");
    rig.lanes.release("art-1", "superseded");
    expect(rig.lanes.attachedArtifactIds()).toEqual(["art-2"]);
    rig.lanes.detachAll("superseded");
  });

  it("(a) demand held before an epoch exists: ensureAttached opens nothing and does not throw; syncToAuthorityEpoch opens it once the epoch lands", () => {
    const rig = createLanesRig(null, null);

    expect(() => rig.lanes.ensureAttached("art-1")).not.toThrow();
    expect(rig.artifacts.clients).toHaveLength(0);

    rig.setAuthorityEpoch("epoch-1");
    rig.lanes.syncToAuthorityEpoch();

    expect(rig.artifacts.clients).toHaveLength(1);
    const client = requireAt(rig.artifacts.clients, 0);
    expect(client.artifactId).toBe("art-1");
    expect(client.authorityEpoch).toBe("epoch-1");
  });

  it("(b) idempotent under one epoch: three ensureAttached calls construct exactly one client", () => {
    const rig = createLanesRig("epoch-1", null);

    rig.lanes.ensureAttached("art-1");
    rig.lanes.ensureAttached("art-1");
    rig.lanes.ensureAttached("art-1");

    expect(rig.artifacts.clients).toHaveLength(1);
    expect(rig.lanes.attachedArtifactIds()).toEqual(["art-1"]);
  });

  it("(c) an epoch change rebuilds rather than reuses the adapter: the old client is closed and the new one is built for the new epoch", () => {
    const rig = createLanesRig("epoch-1", null);
    rig.lanes.ensureAttached("art-1");

    const first = requireAt(rig.artifacts.clients, 0);
    expect(first.closeCount()).toBe(0);

    rig.setAuthorityEpoch("epoch-2");
    rig.lanes.syncToAuthorityEpoch();

    expect(first.closeCount()).toBe(1);
    expect(rig.artifacts.clients).toHaveLength(2);
    const second = requireAt(rig.artifacts.clients, 1);
    expect(second.artifactId).toBe("art-1");
    // Asserted explicitly: a reused adapter would keep a subscription open
    // against a generation the host has stopped serving.
    expect(second.authorityEpoch).toBe("epoch-2");
  });

  describe("(d) release forgets demand; detachAll does not - the asymmetry that makes a transport blip recoverable without un-closing a deliberately closed tile", () => {
    it("release closes the lane, and a later syncToAuthorityEpoch does not reopen it", () => {
      const rig = createLanesRig("epoch-1", null);
      rig.lanes.ensureAttached("art-1");
      rig.lanes.ensureAttached("art-2");
      expect(rig.artifacts.clients).toHaveLength(2);

      rig.lanes.release("art-1", "superseded");

      const releasedClient = requireAt(rig.artifacts.clients, 0);
      expect(releasedClient.artifactId).toBe("art-1");
      expect(releasedClient.closeCount()).toBe(1);
      expect(rig.lanes.attachedArtifactIds()).toEqual(["art-2"]);

      rig.lanes.syncToAuthorityEpoch();

      // No epoch change happened, so this call has nothing to rebuild for
      // art-2 - and, because release() forgot art-1's demand, nothing to
      // reopen for it either: still one closed client, ever, for art-1.
      expect(rig.artifacts.clients).toHaveLength(2);
      expect(rig.lanes.attachedArtifactIds()).toEqual(["art-2"]);
    });

    it("detachAll closes every lane but keeps demand, so a later syncToAuthorityEpoch reopens all of them", () => {
      const rig = createLanesRig("epoch-1", null);
      rig.lanes.ensureAttached("art-1");
      rig.lanes.ensureAttached("art-2");
      expect(rig.artifacts.clients).toHaveLength(2);

      rig.lanes.detachAll("transport-only");

      expect(requireAt(rig.artifacts.clients, 0).closeCount()).toBe(1);
      expect(requireAt(rig.artifacts.clients, 1).closeCount()).toBe(1);
      expect(rig.lanes.attachedArtifactIds()).toEqual([]);

      rig.lanes.syncToAuthorityEpoch();

      expect(rig.artifacts.clients).toHaveLength(4);
      expect([...rig.lanes.attachedArtifactIds()].sort()).toEqual([
        "art-1",
        "art-2",
      ]);
    });
  });

  it("(e) sendUpdate before the body is seeded is queued, not dropped, and never reaches the client", () => {
    const rig = createLanesRig("epoch-1", null);
    rig.lanes.ensureAttached("art-1");
    const client = requireAt(rig.artifacts.clients, 0);

    const outcome = rig.lanes.sendUpdate(
      "art-1",
      new Uint8Array([1, 2, 3]),
      null,
    );

    expect(outcome.kind).toBe("queued");
    // Stated as its own assertion, per the pin: `dropped` would tell the
    // caller to discard a user's edit, which is the one outcome that must
    // never happen here.
    expect(outcome.kind).not.toBe("dropped");
    expect(client.applyUpdateCalls).toHaveLength(0);
  });

  it("(f) sendUpdate after the seed stamps the exact guid the doc-snapshot frame carried", () => {
    const rig = createLanesRig("epoch-1", null);
    rig.lanes.ensureAttached("art-1");
    const client = requireAt(rig.artifacts.clients, 0);

    client.callbacks.onDoc(
      buildDocFrame({
        authorityEpoch: "epoch-1",
        artifactId: "art-1",
        docGuid: "guid-xyz",
      }),
      new Uint8Array([9, 9]),
    );

    const outcome = rig.lanes.sendUpdate(
      "art-1",
      new Uint8Array([1, 2, 3]),
      null,
    );

    expect(outcome.kind).toBe("sent");
    expect(client.applyUpdateCalls).toHaveLength(1);
    expect(requireAt(client.applyUpdateCalls, 0).docGuid).toBe("guid-xyz");
  });

  it("asks about the latest documents a question can name, and only of the document it is served", async () => {
    const rig = createLanesRig("epoch-1", null);
    rig.lanes.ensureAttached("art-1");
    const client = requireAt(rig.artifacts.clients, 0);
    client.callbacks.onDoc(
      buildDocFrame({
        authorityEpoch: "epoch-1",
        artifactId: "art-1",
        docGuid: "served",
      }),
      new Uint8Array([9, 9]),
    );
    const earlier = Array.from(
      { length: MAX_ARTIFACT_SESSION_RECORDS + 2 },
      (_, index) => `earlier-${index}`,
    );

    await rig.lanes.readSessionRecords("art-1", "replaced", earlier, undefined);
    await rig.lanes.readSessionRecords("art-1", "served", earlier, undefined);

    expect(client.recordQuestions).toEqual([earlier.slice(2)]);
  });

  it.each(["update", "reseed", "rebind", "unchanged"])(
    "checks the opening again at dispatch after %s",
    async (change) => {
      const rig = createLanesRig("epoch-1", 70);
      rig.lanes.ensureAttached("art-1");
      const client = requireAt(rig.artifacts.clients, 0);
      const seed = {
        ...buildDocFrame({
          authorityEpoch: "epoch-1",
          artifactId: "art-1",
          docGuid: "served",
        }),
        servedMinor: 8,
      };
      client.callbacks.onDoc(seed, new Uint8Array([0, 0]));
      const { opening } = await rig.lanes.readSessionRecords(
        "art-1",
        "served",
        ["typed"],
        70,
      );
      if (!opening) throw new Error("missing answer");
      const sessions = [{ docGuid: "typed", snapshotBase64: "AAA=" }];
      const placed = {
        placedId: "offered",
        onPublishedSeq: 70,
        sessions,
        required: { ...opening, sessions, publishedSeq: 70 },
      };
      if (change === "rebind") {
        rig.lanes.closeTransport();
        rig.lanes.openTransport();
        const rebound = requireAt(rig.artifacts.clients, 1);
        rebound.callbacks.onConnectionStatus("open", null, null, null);
        rebound.callbacks.onDoc(seed, new Uint8Array([0, 0]));
      }
      if (change === "reseed")
        client.callbacks.onDoc(seed, new Uint8Array([0, 0]));
      if (change === "update")
        client.callbacks.onDocUpdate(
          {
            kind: "docUpdate",
            artifactId: "art-1",
            authorityEpoch: "epoch-1",
            docGuid: "served",
            hasBinaryPayload: true,
          },
          new Uint8Array([0, 0]),
        );
      // A later question cannot make a queued statement current again.
      await rig.lanes.readSessionRecords("art-1", "served", ["typed"], 70);
      const outcome = rig.lanes.sendUpdate(
        "art-1",
        new Uint8Array([0, 0]),
        placed,
      );
      await Promise.resolve();
      const sent = rig.artifacts.clients.flatMap((c) => c.applyUpdateCalls);
      expect(sent).toHaveLength(change === "unchanged" ? 1 : 0);
      expect(outcome.kind).toBe(change === "unchanged" ? "sent" : "queued");
      expect(
        rig.roomEvents.filter((event) => event.kind === "room-placed-refused"),
      ).toHaveLength(change === "unchanged" ? 0 : 1);
    },
  );

  it("(g) sendAwareness with no lane is dropped, not queued - the opposite of sendUpdate, because presence is fire-and-forget", () => {
    const rig = createLanesRig("epoch-1", null);
    // Deliberately no ensureAttached - there is no lane for "art-none".

    const outcome = rig.lanes.sendAwareness("art-none", new Uint8Array([7]));

    expect(outcome.kind).toBe("dropped");
    expect(outcome.kind).not.toBe("queued");
  });

  function refuseAsStale(rig: LanesRig): void {
    requireAt(rig.artifacts.clients, 0).callbacks.onUnavailable(
      buildUnavailableFrame({
        authorityEpoch: "epoch-2",
        artifactId: "art-1",
        code: "staleAuthorityEpoch",
        terminal: true,
      }),
    );
  }

  function attachmentEvent(state: "reset" | "released"): EpicRoomEvent {
    return { kind: "room-body-attachment", artifactRoomId: "art-1", state };
  }

  it("(h) a stale-authority-epoch frame asks for one replacement, and says nothing of the body beyond its teardown", () => {
    const rig = createLanesRig("epoch-1", null);
    rig.lanes.ensureAttached("art-1");
    rig.setReplacementReaction(() => rig.lanes.detachAll("superseded"));
    const before = rig.roomEvents.length;

    refuseAsStale(rig);

    expect(rig.replacementReasons).toEqual(["authority-epoch-changed"]);
    expect(rig.roomEvents.slice(before)).toEqual([attachmentEvent("reset")]);
    // Not marked refused: the rebuilt replica's epoch dials it again.
    rig.lanes.syncToAuthorityEpoch();
    expect(rig.artifacts.clients).toHaveLength(2);
  });

  it("(h) a body still open after the replacement request ends as released until the status stream reconnects", () => {
    const rig = createLanesRig("epoch-1", null);
    rig.lanes.ensureAttached("art-1");
    // The runtime has synced this epoch and seen the stream open by now.
    rig.lanes.syncToAuthorityEpoch();
    rig.lanes.noteTransportStatus("open");
    const before = rig.roomEvents.length;

    refuseAsStale(rig);

    expect(rig.replacementReasons).toEqual(["authority-epoch-changed"]);
    expect(rig.roomEvents.slice(before)).toEqual([
      attachmentEvent("reset"),
      attachmentEvent("released"),
    ]);
    expect(requireAt(rig.artifacts.clients, 0).closeCount()).toBe(1);
    rig.lanes.syncToAuthorityEpoch();
    expect(rig.artifacts.clients).toHaveLength(1);

    rig.lanes.noteTransportStatus("reconnecting");
    rig.lanes.noteTransportStatus("open");
    expect(rig.artifacts.clients).toHaveLength(2);
  });

  it("(h) a bodyUnavailable frame is a room event and asks for no replacement", () => {
    const rig = createLanesRig("epoch-1", null);
    rig.lanes.ensureAttached("art-1");
    const before = rig.roomEvents.length;

    requireAt(rig.artifacts.clients, 0).callbacks.onUnavailable(
      buildUnavailableFrame({
        authorityEpoch: "epoch-1",
        artifactId: "art-1",
        code: "bodyUnavailable",
        terminal: false,
      }),
    );

    expect(rig.roomEvents.slice(before)).toEqual([
      {
        kind: "room-availability",
        artifactRoomId: "art-1",
        availability: "retrying",
        retryingNamedBody: true,
      },
      {
        kind: "room-body-attachment",
        artifactRoomId: "art-1",
        state: "pending",
      },
    ]);
    expect(rig.replacementReasons).toEqual([]);
  });

  it("(i) two demands, one release keeps the stream open; the second release closes it", () => {
    const rig = createLanesRig("epoch-1", null);
    rig.lanes.ensureAttached("art-1");
    rig.lanes.ensureAttached("art-1");
    expect(rig.artifacts.clients).toHaveLength(1);
    const client = requireAt(rig.artifacts.clients, 0);

    rig.lanes.release("art-1", "superseded");

    // One of two demands let go, not the last one - the client must still be
    // open. Asserted on the CLIENT'S close count, not on attachedArtifactIds()
    // alone: a demand-tracking bug that forgot to keep the lane open would
    // still report "art-1" as attached right up until the map entry it never
    // closed was deleted some other way.
    expect(client.closeCount()).toBe(0);
    expect(rig.lanes.attachedArtifactIds()).toEqual(["art-1"]);

    rig.lanes.release("art-1", "superseded");

    expect(client.closeCount()).toBe(1);
    expect(rig.lanes.attachedArtifactIds()).toEqual([]);
  });

  it("(j) a body with zero demand is not reopened by a later epoch change", () => {
    const rig = createLanesRig("epoch-1", null);
    rig.lanes.ensureAttached("art-1");
    expect(rig.artifacts.clients).toHaveLength(1);

    rig.lanes.release("art-1", "superseded");
    expect(requireAt(rig.artifacts.clients, 0).closeCount()).toBe(1);
    expect(rig.lanes.attachedArtifactIds()).toEqual([]);

    rig.setAuthorityEpoch("epoch-2");
    rig.lanes.syncToAuthorityEpoch();

    // This is the leak the ref-count exists to stop: before it, every tile
    // ever opened was rebuilt on every epoch change forever, including one
    // with no demand left at all. No new client for "art-1" - the demand set
    // to rebuild from no longer contains it.
    expect(rig.artifacts.clients).toHaveLength(1);
    expect(rig.lanes.attachedArtifactIds()).toEqual([]);
  });

  it("(k) a release with nothing held is a no-op: no throw, no client constructed, no close", () => {
    const rig = createLanesRig("epoch-1", null);

    // Never attached at all - the shape of a lease taken before an arm
    // replacement, released after every lane is already gone.
    expect(() => rig.lanes.release("art-none", "superseded")).not.toThrow();
    expect(rig.artifacts.clients).toHaveLength(0);

    rig.lanes.ensureAttached("art-1");
    rig.lanes.release("art-1", "superseded");
    const client = requireAt(rig.artifacts.clients, 0);
    expect(client.closeCount()).toBe(1);

    // Released again with nothing held this time.
    expect(() => rig.lanes.release("art-1", "superseded")).not.toThrow();
    // No new client was constructed, and the one already closed was not
    // closed a second time.
    expect(rig.artifacts.clients).toHaveLength(1);
    expect(client.closeCount()).toBe(1);
  });

  describe("a terminal frame that ends a lane while its body is still demanded", () => {
    it("(l) terminal bodyMoved keeps queued body bytes through the replacement seed", () => {
      const rig = createLanesRig("epoch-1", null);
      rig.lanes.ensureAttached("art-1");
      const first = requireAt(rig.artifacts.clients, 0);
      const roomEventStart = rig.roomEvents.length;
      const retainedBodyBytes = new Uint8Array([4, 5, 6]);
      expect(rig.lanes.sendUpdate("art-1", retainedBodyBytes, null)).toEqual({
        kind: "queued",
        reason: "body-not-seeded",
      });
      expect(first.applyUpdateCalls).toHaveLength(0);

      first.callbacks.onUnavailable(
        buildUnavailableFrame({
          authorityEpoch: "epoch-1",
          artifactId: "art-1",
          code: "bodyMoved",
          terminal: true,
        }),
      );

      expect(first.closeCount()).toBe(1);
      expect(rig.artifacts.clients).toHaveLength(2);
      const second = requireAt(rig.artifacts.clients, 1);
      expect(second.artifactId).toBe("art-1");
      expect(second.authorityEpoch).toBe("epoch-1");
      expect(second.closeCount()).toBe(0);
      expect(rig.lanes.attachedArtifactIds()).toEqual(["art-1"]);
      expect(second.applyUpdateCalls).toHaveLength(0);

      const unavailableEvents = rig.roomEvents.slice(roomEventStart);
      second.callbacks.onDoc(
        buildDocFrame({
          authorityEpoch: "epoch-1",
          artifactId: "art-1",
          docGuid: "guid-after-body-move",
        }),
        new Uint8Array([9]),
      );
      expect(rig.lanes.sendUpdate("art-1", retainedBodyBytes, null)).toEqual({
        kind: "sent",
      });
      expect(second.applyUpdateCalls).toEqual([
        { docGuid: "guid-after-body-move", update: retainedBodyBytes },
      ]);

      // The owner treats this terminal frame as retrying the named body, while
      // the lane closes and replaces only the current stream.
      expect(unavailableEvents).toEqual([
        {
          kind: "room-availability",
          artifactRoomId: "art-1",
          availability: "retrying",
          retryingNamedBody: true,
        },
        {
          kind: "room-body-attachment",
          artifactRoomId: "art-1",
          state: "reset",
        },
        {
          kind: "room-body-attachment",
          artifactRoomId: "art-1",
          state: "pending",
        },
      ]);
    });

    it("(m) bodyMoved with no epoch to reattach under opens nothing and does not refuse the body: the next reconcile at the same epoch opens it", () => {
      const rig = createLanesRig("epoch-1", null);
      rig.lanes.ensureAttached("art-1");
      // A reconcile at the epoch records it as the one already synced, so the
      // reconcile below cannot clear a refusal by seeing the epoch change.
      rig.lanes.syncToAuthorityEpoch();
      const first = requireAt(rig.artifacts.clients, 0);
      rig.setAuthorityEpoch(null);

      first.callbacks.onUnavailable(
        buildUnavailableFrame({
          authorityEpoch: "epoch-1",
          artifactId: "art-1",
          code: "bodyMoved",
          terminal: true,
        }),
      );

      expect(first.closeCount()).toBe(1);
      expect(rig.artifacts.clients).toHaveLength(1);
      expect(rig.lanes.attachedArtifactIds()).toEqual([]);

      rig.setAuthorityEpoch("epoch-1");
      rig.lanes.syncToAuthorityEpoch();

      expect(rig.artifacts.clients).toHaveLength(2);
      expect(rig.lanes.attachedArtifactIds()).toEqual(["art-1"]);
    });

    it("(n) bodyMoved delivered as the last demand is released leaves nothing to reattach", () => {
      const rig = createLanesRig("epoch-1", null);
      rig.lanes.ensureAttached("art-1");
      const first = requireAt(rig.artifacts.clients, 0);
      // The tile closes in response to the availability change it is told of.
      rig.setRoomEventReaction(() => {
        rig.lanes.release("art-1", "superseded");
      });

      first.callbacks.onUnavailable(
        buildUnavailableFrame({
          authorityEpoch: "epoch-1",
          artifactId: "art-1",
          code: "bodyMoved",
          terminal: true,
        }),
      );

      expect(first.closeCount()).toBe(1);
      expect(rig.artifacts.clients).toHaveLength(1);
      expect(rig.lanes.attachedArtifactIds()).toEqual([]);
    });

    it("(o) a terminal bodyUnavailable is a refusal: the lane closes and no reconcile at the same epoch reopens it", () => {
      const rig = createLanesRig("epoch-1", null);
      rig.lanes.ensureAttached("art-1");
      rig.lanes.syncToAuthorityEpoch();
      const first = requireAt(rig.artifacts.clients, 0);

      first.callbacks.onUnavailable(
        buildUnavailableFrame({
          authorityEpoch: "epoch-1",
          artifactId: "art-1",
          code: "bodyUnavailable",
          terminal: true,
        }),
      );
      rig.lanes.syncToAuthorityEpoch();

      expect(first.closeCount()).toBe(1);
      expect(rig.artifacts.clients).toHaveLength(1);
      expect(rig.lanes.attachedArtifactIds()).toEqual([]);
    });
  });
});
