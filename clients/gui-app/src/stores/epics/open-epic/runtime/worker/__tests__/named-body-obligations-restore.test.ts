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
type MaterializeCall = Parameters<Options["materialize"]>[0];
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
function roomWithProof(
  initialProof: Pick<Proof, "attachment" | "docGuid"> | null,
) {
  let currentProof = initialProof;
  const materializations: (Deferred<Materialized> & {
    readonly accept: MaterializeCall["accept"];
  })[] = [];
  const installs: InstallInput[] = [];
  const endedHolds: string[] = [];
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
    readProof: () => currentProof,
    isRoomUnavailable: () => false,
    materialize: ({ accept }) => {
      const next = { ...deferred<Materialized>(), accept };
      materializations.push(next);
      return next.promise;
    },
    endGrant: (_key, _binding, hold) => {
      endedHolds.push(hold);
      return Promise.resolve("ended");
    },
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
  const setProof = (next: Pick<Proof, "attachment" | "docGuid"> | null) => {
    currentProof = next;
    obligations.updateProofs();
  };
  return { obligations, materializations, installs, endedHolds, setProof };
}

function room() {
  return roomWithProof({
    attachment: PROOF.attachment,
    docGuid: PROOF.docGuid,
  });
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

describe("accepting a materialized document", () => {
  const NEXT_PROOF: Proof = {
    attachment: "attachment-2",
    docGuid: "guid-2",
    hold: "hold-2",
  };

  it("refuses an answer from a withdrawn proof without releasing the room's hold", async () => {
    const rooms = room();
    void rooms.obligations.acquire(KEY, "linger", () => undefined);
    await vi.waitFor(() => expect(rooms.materializations).toHaveLength(1));

    rooms.setProof(null);
    const stale = seed(PROOF);
    expect(rooms.materializations[0]?.accept(stale)).toBeNull();
    rooms.materializations[0]?.resolve(stale);
    await Promise.resolve();
    await Promise.resolve();

    expect(rooms.installs).toEqual([]);
    expect(rooms.endedHolds).toEqual([]);
  });

  it("refuses an answer from a superseded attempt and does not install it", async () => {
    const rooms = room();
    void rooms.obligations.acquire(KEY, "linger", () => undefined);
    await vi.waitFor(() => expect(rooms.materializations).toHaveLength(1));

    rooms.setProof({
      attachment: NEXT_PROOF.attachment,
      docGuid: NEXT_PROOF.docGuid,
    });
    const stale = seed(PROOF);
    expect(rooms.materializations[0]?.accept(stale)).toBeNull();
    rooms.materializations[0]?.resolve(stale);
    await Promise.resolve();
    await Promise.resolve();

    expect(rooms.installs).toEqual([]);
  });

  it("refuses a mismatched answer and does not install it", async () => {
    const rooms = room();
    void rooms.obligations.acquire(KEY, "linger", () => undefined);
    await vi.waitFor(() => expect(rooms.materializations).toHaveLength(1));

    const wrong = seed(NEXT_PROOF);
    expect(rooms.materializations[0]?.accept(wrong)).toBeNull();
    rooms.materializations[0]?.resolve(wrong);
    await Promise.resolve();
    await Promise.resolve();

    expect(rooms.installs).toEqual([]);
  });

  it("refuses an answer when no one follows the proof, and stays refused if a holder arrives before settlement", async () => {
    const rooms = room();
    let release: () => void = () => undefined;
    void rooms.obligations.acquire(KEY, "linger", (stop) => {
      release = stop;
    });
    await vi.waitFor(() => expect(rooms.materializations).toHaveLength(1));

    release();
    const answer = seed(PROOF);
    expect(rooms.materializations[0]?.accept(answer)).toBeNull();
    void rooms.obligations.acquire(KEY, "linger", () => undefined);
    rooms.materializations[0]?.resolve(answer);
    await Promise.resolve();
    await Promise.resolve();

    expect(rooms.installs).toEqual([]);
  });

  it("reports whether an accepted answer is still on its way to install or has reached install", async () => {
    const rooms = roomWithProof(null);
    void rooms.obligations.acquire(KEY, "linger", () => undefined);
    await vi.waitFor(() => expect(rooms.materializations).toHaveLength(1));

    const first = seed(PROOF);
    const firstOpening = rooms.materializations[0]?.accept(first);
    expect(firstOpening?.stillOpening()).toBe(true);
    expect(firstOpening?.installed()).toBe(false);

    // Another proof replaces what this unproofed attempt would have installed.
    rooms.setProof({
      attachment: NEXT_PROOF.attachment,
      docGuid: NEXT_PROOF.docGuid,
    });
    expect(firstOpening?.stillOpening()).toBe(false);

    rooms.materializations[0]?.resolve(first);
    await vi.waitFor(() => expect(rooms.materializations).toHaveLength(2));
    expect(rooms.installs).toEqual([]);
    expect(firstOpening?.installed()).toBe(false);

    const second = seed(NEXT_PROOF);
    const secondOpening = rooms.materializations[1]?.accept(second);
    expect(secondOpening?.stillOpening()).toBe(true);
    expect(secondOpening?.installed()).toBe(false);
    rooms.materializations[1]?.resolve(second);
    await vi.waitFor(() => expect(rooms.installs).toHaveLength(1));
    expect(secondOpening?.stillOpening()).toBe(false);
    expect(secondOpening?.installed()).toBe(true);
  });
});
