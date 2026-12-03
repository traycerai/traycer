/**
 * What counts as a remote peer's presence in an artifact room.
 *
 * A room pins another window's replica only while somebody is actually
 * editing it: an editor's presence carries a user (text) or a canvas cursor.
 * A replica nobody edits announces an empty state, and an empty state is not
 * somebody's presence. Without that, two windows that both hold the same body
 * with no editor keep each other hot for as long as both stay open.
 *
 * Real `Y.Doc` and `Awareness` throughout; the tier's cooldown runs on the
 * injected scheduler. y-protocols renews a live local state every
 * `outdatedTimeout / 2` (15 s) from a `setInterval` that reads `Date.now`
 * captured when lib0 loads, so no fake clock can move it. The test performs
 * the renewal itself, as that interval does: `setLocalState` with the state
 * the replica already holds.
 */
import { Editor } from "@tiptap/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { Awareness, encodeAwarenessUpdate } from "y-protocols/awareness";
import type {
  RuntimeEnvironment,
  RuntimeTimer,
} from "@traycer-clients/shared/replica-runtime";
import type { EpicOutboundRequest } from "../epic-runtime-events";
import type { EpicSessionFacts } from "../session-facts";
import {
  createArtifactRoomTier,
  type ArtifactRoomTier,
} from "../artifact-room-tier";
import { encodeDocStateVectorBase64 } from "../dirty-watermark";
import { buildArtifactExtensions } from "@/editor-core/extensions/build-artifact-extensions";

const ROOM = "room-presence";
/** y-protocols renews a live local state after `outdatedTimeout / 2`. */
const RENEWAL_MS = 15_000;
/** Three renewals: past the 30 s outdated timeout, short of the 60 s cooldown. */
const RENEWALS = 3;

interface FakeEnvironment extends RuntimeEnvironment {
  advanceClock(ms: number): void;
}

function createFakeEnvironment(): FakeEnvironment {
  let nowMs = 0;
  const timers: { fireAt: number; callback: () => void; cancelled: boolean }[] =
    [];
  return {
    clock: {
      now: () => nowMs,
    },
    scheduler: {
      schedule(delayMs: number, callback: () => void): RuntimeTimer {
        const entry = { fireAt: nowMs + delayMs, callback, cancelled: false };
        timers.push(entry);
        return {
          cancel(): void {
            entry.cancelled = true;
          },
        };
      },
      scheduleMicrotask(callback: () => void): void {
        callback();
      },
    },
    logger: { debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
    advanceClock(ms: number): void {
      nowMs += ms;
      const due = timers.filter(
        (entry) => !entry.cancelled && entry.fireAt <= nowMs,
      );
      for (const entry of due) {
        if (entry.cancelled) continue;
        entry.cancelled = true;
        entry.callback();
      }
    },
  };
}

function createSession(): EpicSessionFacts {
  return {
    transportStatus: () => "open",
    permissionRole: () => "owner",
    writeGateRole: () => "owner",
    isWritableRole: () => true,
    hasFreshRootSnapshotForOpenCycle: () => true,
    canSendBodyWrites: () => true,
    degradedReason: () => null,
  };
}

interface IdleWindow {
  readonly tier: ArtifactRoomTier;
  readonly environment: FakeEnvironment;
  /** Awareness frames this window sent to the computer. */
  readonly outbound: Uint8Array[];
}

const disposers: (() => void)[] = [];

/** One window's tier holding the shared body with no lease and no editor. */
function openIdleWindow(): IdleWindow {
  const environment = createFakeEnvironment();
  const outbound: Uint8Array[] = [];
  const tier = createArtifactRoomTier({
    environment,
    session: createSession(),
    send: (request: EpicOutboundRequest) => {
      if (request.kind === "room-awareness") outbound.push(request.frame);
      return { kind: "sent" };
    },
    onDivergenceChanged: () => undefined,
    isDisposed: () => false,
    budget: null,
  });
  disposers.push(() => {
    tier.dispose();
  });

  const body = new Y.Doc();
  body.getText("body").insert(0, "hello");
  const snapshotBytes = Y.encodeStateAsUpdate(body);
  const hostStateVectorBase64 = encodeDocStateVectorBase64(body);
  body.destroy();
  tier.applySnapshot({
    artifactRoomId: ROOM,
    snapshotBytes,
    hostStateVectorBase64,
    seed: "full",
    docGuid: null,
  });
  const grant = tier.acquireSync(ROOM);
  if (grant.kind === "unavailable") {
    throw new Error(`expected a lease-bearing grant: ${grant.reason}`);
  }
  grant.lease.release();
  if (tier.peek(ROOM) === null) throw new Error("expected the room to be hot");
  return { tier, environment, outbound };
}

/** The frame a remote client sends when its local awareness state is `state`. */
function remoteFrame(
  clientId: number,
  state: Record<string, unknown>,
): Uint8Array {
  const doc = new Y.Doc();
  doc.clientID = clientId;
  const awareness = new Awareness(doc);
  awareness.setLocalState(state);
  const frame = encodeAwarenessUpdate(awareness, [clientId]);
  awareness.destroy();
  doc.destroy();
  return frame;
}

/**
 * What y-protocols' check interval does once a local state is `RENEWAL_MS`
 * old: it renews a state that is not null, and does nothing otherwise.
 */
function renewPresence(window: IdleWindow): void {
  const entry = window.tier.peek(ROOM);
  if (entry === null) throw new Error("expected the room to be hot");
  const state = entry.awareness.getLocalState();
  if (state !== null) entry.awareness.setLocalState(state);
}

/**
 * A window's main-thread body: the `Awareness` its editors bind to, relayed
 * into its tier as the app relays it (`relayLocalAwareness`, under the
 * body's own client id). It stays alive after its last editor closes.
 */
function residentBody(window: IdleWindow): {
  readonly doc: Y.Doc;
  readonly awareness: Awareness;
} {
  const doc = new Y.Doc();
  const awareness = new Awareness(doc);
  awareness.on(
    "update",
    (changes: { added: number[]; updated: number[]; removed: number[] }) => {
      const touched = changes.added.concat(changes.updated, changes.removed);
      window.tier.relayLocalAwareness(
        ROOM,
        encodeAwarenessUpdate(awareness, touched),
        awareness.clientID,
      );
    },
  );
  disposers.push(() => {
    awareness.destroy();
    doc.destroy();
  });
  return { doc, awareness };
}

function openTextEditor(body: {
  readonly doc: Y.Doc;
  readonly awareness: Awareness;
}): Editor {
  return new Editor({
    extensions: buildArtifactExtensions({
      doc: body.doc,
      fragment: body.doc.getXmlFragment("default"),
      awareness: body.awareness,
      user: { name: "Ada", color: "#3366ff" },
      onCommentShortcut: null,
      placeholderText: "Start writing…",
      titlePlaceholderText: "Untitled",
    }),
  });
}

/** The computer fanning each window's presence out to the other. */
function fanOut(
  pairs: { from: IdleWindow; to: IdleWindow; delivered: number }[],
): void {
  for (const pair of pairs) {
    for (const frame of pair.from.outbound.slice(pair.delivered)) {
      pair.to.tier.applyAwareness(ROOM, frame);
    }
    pair.delivered = pair.from.outbound.length;
  }
}

describe("artifact room presence pin", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  });

  afterEach(() => {
    for (const dispose of disposers.splice(0)) dispose();
    vi.useRealTimers();
  });

  it("two windows holding a body with no editor do not pin each other", () => {
    const first = openIdleWindow();
    const second = openIdleWindow();
    const pairs = [
      { from: first, to: second, delivered: 0 },
      { from: second, to: first, delivered: 0 },
    ];

    for (let renewal = 0; renewal < RENEWALS; renewal += 1) {
      first.environment.advanceClock(RENEWAL_MS);
      second.environment.advanceClock(RENEWAL_MS);
      renewPresence(first);
      renewPresence(second);
      for (const pair of pairs) {
        for (const frame of pair.from.outbound.slice(pair.delivered)) {
          pair.to.tier.applyAwareness(ROOM, frame);
        }
        pair.delivered = pair.from.outbound.length;
      }
    }

    expect(
      first.tier.isRoomPinnedByTierState(ROOM),
      "the first window's room is held only by the other window's empty replica",
    ).toBe(false);
    expect(
      second.tier.isRoomPinnedByTierState(ROOM),
      "the second window's room is held only by the other window's empty replica",
    ).toBe(false);

    first.tier.demoteIdle();
    second.tier.demoteIdle();
    expect(
      first.tier.peek(ROOM),
      "the first window's room cools once nothing edits it",
    ).toBeNull();
    expect(
      second.tier.peek(ROOM),
      "the second window's room cools once nothing edits it",
    ).toBeNull();
  });

  it("two windows whose text editors closed, with both bodies still loaded, do not pin each other", () => {
    const first = openIdleWindow();
    const second = openIdleWindow();
    const pairs = [
      { from: first, to: second, delivered: 0 },
      { from: second, to: first, delivered: 0 },
    ];
    const firstEditor = openTextEditor(residentBody(first));
    const secondEditor = openTextEditor(residentBody(second));
    fanOut(pairs);

    expect(first.tier.isRoomPinnedByTierState(ROOM)).toBe(true);
    expect(second.tier.isRoomPinnedByTierState(ROOM)).toBe(true);

    firstEditor.destroy();
    secondEditor.destroy();
    fanOut(pairs);

    expect(
      first.tier.isRoomPinnedByTierState(ROOM),
      "the other window's closed editor still pins the first window",
    ).toBe(false);
    expect(
      second.tier.isRoomPinnedByTierState(ROOM),
      "the other window's closed editor still pins the second window",
    ).toBe(false);
  });

  it("a replica with no editor announces nothing", () => {
    const window = openIdleWindow();

    for (let renewal = 0; renewal < RENEWALS; renewal += 1) {
      window.environment.advanceClock(RENEWAL_MS);
      renewPresence(window);
    }

    expect(window.outbound).toEqual([]);
  });

  it("a remote replica announcing an empty state does not pin the room", () => {
    const window = openIdleWindow();

    window.tier.applyAwareness(ROOM, remoteFrame(7001, {}));

    expect(
      window.tier.isRoomPinnedByTierState(ROOM),
      "an empty awareness state is not somebody editing the room",
    ).toBe(false);
    window.tier.demoteIdle();
    expect(window.tier.peek(ROOM), "the room cools").toBeNull();
  });

  it("a remote canvas that closed does not pin the room", () => {
    const window = openIdleWindow();

    window.tier.applyAwareness(
      ROOM,
      remoteFrame(7003, { user: null, canvasCursor: null }),
    );

    expect(window.tier.isRoomPinnedByTierState(ROOM)).toBe(false);
    window.tier.demoteIdle();
    expect(window.tier.peek(ROOM), "the room cools").toBeNull();
  });

  describe("a remote editor's presence keeps the room pinned", () => {
    const user = { name: "Ada", color: "#3366ff" };
    const cases: readonly {
      readonly name: string;
      readonly state: Record<string, unknown>;
    }[] = [
      { name: "a text editor", state: { user } },
      {
        name: "a text editor with a cursor",
        state: {
          user,
          cursor: {
            anchor: { type: null, tname: "body", item: null },
            head: null,
          },
        },
      },
      {
        name: "an open canvas with its pointer away",
        state: { user, canvasCursor: null },
      },
      {
        name: "a canvas pointer",
        state: {
          canvasCursor: {
            artifactId: "art-1",
            page: "page-1",
            x: 12,
            y: 34,
            user,
          },
        },
      },
    ];

    it.each(cases)("$name", ({ state }) => {
      const window = openIdleWindow();

      window.tier.applyAwareness(ROOM, remoteFrame(7002, state));

      expect(window.tier.isRoomPinnedByTierState(ROOM)).toBe(true);
      window.tier.demoteIdle();
      expect(
        window.tier.peek(ROOM),
        "the room stays hot while a collaborator is present",
      ).not.toBeNull();
    });
  });
});
