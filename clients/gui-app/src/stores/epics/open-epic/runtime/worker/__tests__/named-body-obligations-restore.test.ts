/**
 * Edits restored from the device into a room: `placed` settles true once an
 * install has staged every one of them, and false when the room ends or an edit
 * is retired first. The worker is the boundary: its answers (`materialize`) are
 * held and released by the test.
 */
import { describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import type { RuntimeWorkerCallResponse } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import { createNamedBodyObligations } from "../named-body-obligations";
import type { RestoredRendererEdit } from "../named-body-obligations";

const KEY = "artifact-1";
interface Proof {
  readonly attachment: string;
  readonly docGuid: string;
  readonly hold: string;
}

const PROOF: Proof = {
  attachment: "attachment-1",
  docGuid: "guid-1",
  hold: "hold-1",
};

type Materialized = RuntimeWorkerCallResponse<"body/materialize">;
type Options = Parameters<typeof createNamedBodyObligations>[0];
type InstallInput = Parameters<Options["install"]>[0];

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
  const { promise, resolve } = Promise.withResolvers<T>();
  return { promise, resolve };
}

function typedUpdate(text: string): Uint8Array {
  const doc = new Y.Doc();
  doc.getText("t").insert(0, text);
  return Y.encodeStateAsUpdate(doc);
}

function seed(proof: Proof): Materialized {
  return {
    docKey: KEY,
    update: typedUpdate("seed"),
    docGuid: proof.docGuid,
    seedMode: "full",
    hostStateVector: null,
    awarenessFrames: [],
    hold: proof.hold,
    attachment: proof.attachment,
  };
}

const restoredEdit: RestoredRendererEdit = {
  source: PROOF,
  basis: { update: typedUpdate("basis"), previous: null },
  update: typedUpdate("restored"),
};

function ownsRestoredEdit(input: InstallInput | undefined): boolean {
  return (
    input?.edits.some((edit) => edit.update === restoredEdit.update) ?? false
  );
}

/** A room; its worker's answers to `materialize` are held. */
function room() {
  const materializations: Deferred<Materialized>[] = [];
  const installs: InstallInput[] = [];
  let sequence = 0;
  const obligations = createNamedBodyObligations({
    docs: {
      install: vi.fn(),
      encode: vi.fn(() => new Uint8Array()),
      drop: vi.fn(),
      has: vi.fn(() => true),
      awareness: vi.fn(() => null),
      applyRemote: vi.fn(),
      applyRemoteAwareness: vi.fn(),
      settleCutBasis: vi.fn(),
    },
    budget: { chargeHot: vi.fn(), settleCold: vi.fn() },
    scheduler: {
      schedule: () => ({ cancel: () => undefined }),
      scheduleMicrotask: (callback) => queueMicrotask(callback),
    },
    lingerMs: 60_000,
    maxHotDocs: 100,
    readCarryWork: () => ({ incomingCarry: false, outgoingCarry: false }),
    isSendingStopped: () => false,
    positionsCoverEarlierAcks: true,
    readProof: () => ({
      attachment: PROOF.attachment,
      docGuid: PROOF.docGuid,
    }),
    isRoomUnavailable: () => false,
    materialize: () => {
      const next = deferred<Materialized>();
      materializations.push(next);
      return next.promise;
    },
    endGrant: () => Promise.resolve("ended"),
    send: () => new Promise(() => undefined),
    install: (input) => {
      installs.push(input);
      return null;
    },
    nextSequence: () => {
      sequence += 1;
      return sequence;
    },
    onDirtyChange: () => undefined,
    reportEditFailure: (_key, error) => {
      throw error instanceof Error ? error : new Error("edit failure");
    },
    reportFailure: (_key, error) => {
      throw error instanceof Error ? error : new Error("failure");
    },
  });
  return { obligations, materializations, installs };
}

/** A room whose body is installed and shown. */
async function shownRoom() {
  const rooms = room();
  const acquiring = rooms.obligations.acquire(KEY, "linger", () => undefined);
  await vi.waitFor(() => expect(rooms.materializations).toHaveLength(1));
  rooms.materializations[0]?.resolve(seed(PROOF));
  expect((await acquiring).kind).toBe("granted");
  expect(rooms.installs).toHaveLength(1);
  return rooms;
}

describe("edits restored into a room", () => {
  it("a body not shown yet stages them in its first install, which places them", async () => {
    const rooms = room();
    const { cuts, placed } = rooms.obligations.restore(KEY, [restoredEdit]);
    expect(cuts[0]).not.toBeNull();

    const acquiring = rooms.obligations.acquire(KEY, "linger", () => undefined);
    await vi.waitFor(() => expect(rooms.materializations).toHaveLength(1));
    rooms.materializations[0]?.resolve(seed(PROOF));
    await acquiring;

    expect(rooms.installs).toHaveLength(1);
    expect(ownsRestoredEdit(rooms.installs[0])).toBe(true);
    await expect(placed).resolves.toBe(true);
  });

  it("a body already shown installs again for them, and that install places them", async () => {
    const rooms = await shownRoom();
    expect(ownsRestoredEdit(rooms.installs[0])).toBe(false);

    const { placed } = rooms.obligations.restore(KEY, [restoredEdit]);
    await vi.waitFor(() => expect(rooms.materializations).toHaveLength(2));
    let settled = false;
    void placed.then(() => {
      settled = true;
    });
    // No install has staged them yet.
    await Promise.resolve();
    expect(settled).toBe(false);

    rooms.materializations[1]?.resolve(seed(PROOF));
    await vi.waitFor(() => expect(rooms.installs).toHaveLength(2));
    expect(ownsRestoredEdit(rooms.installs[1])).toBe(true);
    await expect(placed).resolves.toBe(true);
  });

  it.each([
    ["the binding is fenced", "discard"],
    ["the worker is lost", "workerLost"],
    ["the binding detaches", "detach"],
  ] as const)(
    "are not placed when %s before an install stages them",
    async (_title, ending) => {
      const rooms = await shownRoom();
      const { placed } = rooms.obligations.restore(KEY, [restoredEdit]);
      await vi.waitFor(() => expect(rooms.materializations).toHaveLength(2));

      if (ending === "discard") rooms.obligations.discard("dispose", undefined);
      else if (ending === "workerLost") rooms.obligations.workerLost();
      else rooms.obligations.detach();

      await expect(placed).resolves.toBe(false);
    },
  );

  it("are not placed when an edit is retired before any install stages it", async () => {
    const rooms = await shownRoom();
    const { cuts, placed } = rooms.obligations.restore(KEY, [restoredEdit]);
    await vi.waitFor(() => expect(rooms.materializations).toHaveLength(2));

    cuts[0]?.retire();

    await expect(placed).resolves.toBe(false);
  });

  it("are not placed by a binding that cannot owe them", async () => {
    const rooms = room();
    rooms.obligations.detach();

    const { cuts, placed } = rooms.obligations.restore(KEY, [restoredEdit]);

    expect(cuts).toEqual([null]);
    await expect(placed).resolves.toBe(false);
  });
});

describe("edits acknowledged without a position", () => {
  it("all take the position of a coverage that names only some of them as saved", () => {
    const { obligations } = room();
    const { cuts } = obligations.restore(KEY, [restoredEdit, restoredEdit]);
    const [first, second] = cuts;
    if (!first || !second) throw new Error("Expected two owed edits");
    const { docGuid, attachment } = PROOF;
    const positions = () =>
      obligations
        .readAcknowledgedCarry(() => true)
        .map(({ publishedSeq }) => publishedSeq);

    obligations.noteBodyCutCoverage({
      docKey: KEY,
      binding: first.binding,
      sequences: [first.sequence, second.sequence],
      acknowledgement: { docGuid, attachment },
    });
    expect(positions()).toEqual([null, null]);

    obligations.noteBodyCutCoverage({
      docKey: KEY,
      binding: first.binding,
      sequences: [],
      savedSequences: [first.sequence],
      acknowledgement: { docGuid, attachment, publishedSeq: 7 },
    });
    expect(positions()).toEqual([7, 7]);
  });
});
