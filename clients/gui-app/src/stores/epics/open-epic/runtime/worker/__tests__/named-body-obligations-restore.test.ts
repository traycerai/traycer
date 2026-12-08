/**
 * Edits restored from the device into a room whose body is already installed
 * hold the body's editors until the install that places them has finished,
 * even while an earlier settlement of the room waits on the worker's answer.
 * The worker is the boundary: its answers (`materialize`, `send`) are held and
 * released by the test.
 */
import { describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import type {
  Admission,
  ReplayCompletion,
  RuntimeWorkerCallResponse,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import { createNamedBodyObligations } from "../named-body-obligations";
import type {
  OwedRendererEdit,
  RestoredRendererEdit,
  StagedBodySettlement,
} from "../named-body-obligations";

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
/** The proof a new connection to the same body names. */
const NEXT_PROOF: Proof = {
  attachment: "attachment-2",
  docGuid: "guid-2",
  hold: "hold-2",
};

type Materialized = RuntimeWorkerCallResponse<"body/materialize">;
type Options = Parameters<typeof createNamedBodyObligations>[0];
type SendInput = Parameters<Options["send"]>[0];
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

/** The worker has no bytes for the body yet. */
function awaitingSeed(): Materialized {
  return {
    docKey: KEY,
    update: null,
    docGuid: null,
    seedMode: "full",
    hostStateVector: null,
    awarenessFrames: [],
  };
}

function stagedSettlement(): StagedBodySettlement {
  const completion: ReplayCompletion = {
    id: "completion-1",
    target: { ...PROOF },
    sources: [],
    rendererSequences: [],
    placement: { kind: "write" },
  };
  return { update: typedUpdate("staged"), completion };
}

interface RoomOptions {
  /** The first install stages a settlement, whose submission stays unanswered. */
  readonly stagesFirstInstall: boolean;
}

/**
 * A room whose body is installed. The worker's answers are held; input settles
 * when the test says (`settleInput`).
 */
async function installedRoom({ stagesFirstInstall }: RoomOptions) {
  const proof: { current: Proof | null } = { current: PROOF };
  const inputWaits: (() => void)[] = [];
  const materializations: Deferred<Materialized>[] = [];
  const sends: {
    readonly input: SendInput;
    readonly answer: (receipt: Admission) => void;
  }[] = [];
  const installs: InstallInput[] = [];
  const writers: string[] = [];
  let sequence = 0;
  const obligations = createNamedBodyObligations({
    docs: {
      install: vi.fn(),
      encode: vi.fn(() => new Uint8Array()),
      drop: vi.fn(),
      has: vi.fn(() => true),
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
    readProof: () =>
      proof.current === null
        ? null
        : {
            attachment: proof.current.attachment,
            docGuid: proof.current.docGuid,
          },
    isRoomUnavailable: () => false,
    materialize: () => {
      const next = deferred<Materialized>();
      materializations.push(next);
      return next.promise;
    },
    endGrant: () => Promise.resolve("ended"),
    send: (input) => {
      const answered = deferred<Admission>();
      sends.push({ input, answer: answered.resolve });
      return answered.promise;
    },
    suspendWriters: () => {
      writers.push("suspended");
      return () => writers.push("resumed");
    },
    whenInputSettles: (_key, settled) => {
      inputWaits.push(settled);
      return () => {
        inputWaits.splice(inputWaits.indexOf(settled), 1);
      };
    },
    install: (input) => {
      installs.push(input);
      return stagesFirstInstall && installs.length === 1
        ? stagedSettlement()
        : null;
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
  const acquiring = obligations.acquire(KEY, "linger", () => undefined);
  await vi.waitFor(() => expect(materializations).toHaveLength(1));
  materializations[0]?.resolve(seed(PROOF));
  expect((await acquiring).kind).toBe("granted");
  if (stagesFirstInstall) await vi.waitFor(() => expect(sends).toHaveLength(1));
  expect(installs).toHaveLength(1);
  const settleInput = (): void => {
    // A wait that settled is over.
    for (const settled of inputWaits.splice(0)) settled();
  };
  return {
    obligations,
    materializations,
    sends,
    installs,
    writers,
    proof,
    settleInput,
    waitingForInput: () => inputWaits.length,
  };
}

const restoredEdit: RestoredRendererEdit = {
  source: PROOF,
  basis: { update: typedUpdate("basis"), previous: null },
  update: typedUpdate("restored"),
};

function ownsRestoredEdit(edits: readonly OwedRendererEdit[]): boolean {
  return edits.some((edit) => edit.update === restoredEdit.update);
}

/** Typed in the body the window shows. */
const typedEdit: OwedRendererEdit = {
  source: PROOF,
  sequence: 1_000,
  update: typedUpdate("typed"),
};

describe("edits restored into an installed body", () => {
  it("hold the editors until the install that places them finishes, not until the pending settlement is answered", async () => {
    const room = await installedRoom({ stagesFirstInstall: true });

    room.obligations.restore(KEY, [restoredEdit]);
    room.settleInput();
    expect(room.writers).toEqual(["suspended"]);
    // The settlement is not answered, so no install has started for them.
    expect(room.materializations).toHaveLength(1);

    room.sends[0]?.answer({ kind: "authority-covered" });
    await vi.waitFor(() => expect(room.materializations).toHaveLength(2));
    expect(room.writers).toEqual(["suspended"]);

    room.materializations[1]?.resolve(seed(PROOF));
    await vi.waitFor(() => expect(room.installs).toHaveLength(2));
    expect(ownsRestoredEdit(room.installs[1]?.edits ?? [])).toBe(true);
    await vi.waitFor(() =>
      expect(room.writers).toEqual(["suspended", "resumed"]),
    );
  });

  it.each([
    ["the binding is fenced", "discard"],
    ["the worker is lost", "workerLost"],
  ] as const)(
    "are released when %s before the install",
    async (_title, ending) => {
      const room = await installedRoom({ stagesFirstInstall: true });
      room.obligations.restore(KEY, [restoredEdit]);
      room.settleInput();
      expect(room.writers).toEqual(["suspended"]);

      if (ending === "discard") room.obligations.discard("dispose", undefined);
      else room.obligations.workerLost();

      expect(room.writers).toEqual(["suspended", "resumed"]);
    },
  );

  it("are not held while the proof is lost, and wait for input again when it returns", async () => {
    const room = await installedRoom({ stagesFirstInstall: false });
    room.obligations.restore(KEY, [restoredEdit]);
    room.settleInput();
    expect(room.writers).toEqual(["suspended"]);
    await vi.waitFor(() => expect(room.materializations).toHaveLength(2));

    // The connection is lost: typing is allowed during the outage.
    room.proof.current = null;
    room.obligations.updateProofs();
    expect(room.writers).toEqual(["suspended", "resumed"]);

    // The proof returns on a body the window still shows: the restored edit
    // waits for input again, with nothing suspended and no install taking it.
    room.proof.current = PROOF;
    room.obligations.updateProofs();
    expect(room.waitingForInput()).toBe(1);
    expect(room.writers).toEqual(["suspended", "resumed"]);
    expect(room.materializations).toHaveLength(2);

    room.settleInput();
    expect(room.writers).toEqual(["suspended", "resumed", "suspended"]);
    await vi.waitFor(() => expect(room.materializations).toHaveLength(3));
    room.materializations[2]?.resolve(seed(PROOF));
    await vi.waitFor(() => expect(room.installs).toHaveLength(2));
    expect(ownsRestoredEdit(room.installs[1]?.edits ?? [])).toBe(true);
    expect(room.installs[1]?.restored).toEqual([restoredEdit.update]);
    await vi.waitFor(() =>
      expect(room.writers).toEqual([
        "suspended",
        "resumed",
        "suspended",
        "resumed",
      ]),
    );
  });

  it("are kept, and held again for the next install that can stage them, when an attempt installs nothing", async () => {
    const room = await installedRoom({ stagesFirstInstall: false });
    const [cut] = room.obligations.restore(KEY, [restoredEdit]);
    room.settleInput();
    expect(room.writers).toEqual(["suspended"]);
    await vi.waitFor(() => expect(room.materializations).toHaveLength(2));

    // The worker has no bytes yet: nothing is installed.
    room.materializations[1]?.resolve(awaitingSeed());
    await vi.waitFor(() =>
      expect(room.writers).toEqual(["suspended", "resumed"]),
    );
    expect(room.installs).toHaveLength(1);
    expect(cut?.state()).not.toBe("retired");
    expect(cut?.isOwed()).toBe(true);
    // An attempt that installed nothing does not wait for input again.
    expect(room.waitingForInput()).toBe(0);

    // Typing, then the next install: it does not take the restored edit. It
    // waits for input again once that install is done.
    room.obligations.sendEdit(KEY, typedEdit, undefined);
    room.proof.current = NEXT_PROOF;
    room.obligations.updateProofs();
    await vi.waitFor(() => expect(room.materializations).toHaveLength(3));
    room.materializations[2]?.resolve(seed(NEXT_PROOF));
    await vi.waitFor(() => expect(room.installs).toHaveLength(2));
    const second = room.installs[1];
    expect(ownsRestoredEdit(second.edits)).toBe(false);
    expect(second.edits.some((edit) => edit.update === typedEdit.update)).toBe(
      true,
    );
    expect(second.restored).toEqual([]);
    expect(room.writers).toEqual(["suspended", "resumed"]);
    expect(room.waitingForInput()).toBe(1);

    // Input settles: the install after that holds them, with the writers held
    // until it finishes.
    room.settleInput();
    expect(room.writers).toEqual(["suspended", "resumed", "suspended"]);
    await vi.waitFor(() => expect(room.materializations).toHaveLength(4));
    room.materializations[3]?.resolve(seed(NEXT_PROOF));
    await vi.waitFor(() => expect(room.installs).toHaveLength(3));
    const third = room.installs[2];
    expect(ownsRestoredEdit(third.edits)).toBe(true);
    expect(third.restored).toEqual([restoredEdit.update]);
    await vi.waitFor(() =>
      expect(room.writers).toEqual([
        "suspended",
        "resumed",
        "suspended",
        "resumed",
      ]),
    );
  });
});
