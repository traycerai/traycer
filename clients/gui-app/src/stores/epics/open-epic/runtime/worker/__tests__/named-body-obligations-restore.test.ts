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
const PROOF = { attachment: "attachment-1", docGuid: "guid-1" } as const;
const HOLD = "hold-1";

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

function seed(): Materialized {
  return {
    docKey: KEY,
    update: typedUpdate("seed"),
    docGuid: PROOF.docGuid,
    seedMode: "full",
    hostStateVector: null,
    awarenessFrames: [],
    hold: HOLD,
    attachment: PROOF.attachment,
  };
}

function stagedSettlement(): StagedBodySettlement {
  const completion: ReplayCompletion = {
    id: "completion-1",
    target: { ...PROOF, hold: HOLD },
    sources: [],
    rendererSequences: [],
    placement: { kind: "write" },
  };
  return { update: typedUpdate("staged"), completion };
}

/**
 * A room whose body is installed and whose first install staged a settlement,
 * whose submission the worker has not answered.
 */
async function roomWithPendingSettlement() {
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
    readProof: () => PROOF,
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
      settled();
      return () => undefined;
    },
    install: (input) => {
      installs.push(input);
      return installs.length === 1 ? stagedSettlement() : null;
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
  materializations[0]?.resolve(seed());
  expect((await acquiring).kind).toBe("granted");
  await vi.waitFor(() => expect(sends).toHaveLength(1));
  expect(installs).toHaveLength(1);
  return { obligations, materializations, sends, installs, writers };
}

const restoredEdit: RestoredRendererEdit = {
  source: PROOF,
  basis: { update: typedUpdate("basis"), previous: null },
  update: typedUpdate("restored"),
};

function ownsRestoredEdit(edits: readonly OwedRendererEdit[]): boolean {
  return edits.some((edit) => edit.update === restoredEdit.update);
}

describe("edits restored into an installed body", () => {
  it("hold the editors until the install that places them finishes, not until the pending settlement is answered", async () => {
    const room = await roomWithPendingSettlement();

    room.obligations.restore(KEY, [restoredEdit]);
    expect(room.writers).toEqual(["suspended"]);
    // The settlement is not answered, so no install has started for them.
    expect(room.materializations).toHaveLength(1);

    room.sends[0]?.answer({ kind: "authority-covered" });
    await vi.waitFor(() => expect(room.materializations).toHaveLength(2));
    expect(room.writers).toEqual(["suspended"]);

    room.materializations[1]?.resolve(seed());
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
      const room = await roomWithPendingSettlement();
      room.obligations.restore(KEY, [restoredEdit]);
      expect(room.writers).toEqual(["suspended"]);

      if (ending === "discard") room.obligations.discard("dispose", undefined);
      else room.obligations.workerLost();

      expect(room.writers).toEqual(["suspended", "resumed"]);
    },
  );
});
