/**
 * A lane write through the whole seam: the store's overlay, the real runtime
 * worker's queue and outcomes, and the store's checks in front of the host.
 * The host is the test: it receives each request and answers it.
 *
 * Out of reach here: the worker's 30 s bound (its timers are real and the
 * worker publishes behind them), which `lane-write-outcomes.test.ts` runs on a
 * virtual clock.
 */
import "@vitest/web-worker";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ROOT_LEVEL,
  entryOf,
  markerOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import type { FakeIndexEntry } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import type { EpicWriteCommandIntent } from "../runtime/epic-write-command";
import {
  COMMITTED_AT_SEAM,
  SEAM_HOST,
  openLaneSeam,
  type LaneSeam,
} from "./lane-seam-rig";

const opened: LaneSeam[] = [];

/** The ticket `t`, renamed and with a status, as the lane lists it. */
function ticketWith(title: string, status: 0 | 1 | 2 | 3): FakeIndexEntry {
  const entry = entryOf("t", { kind: "ticket", title });
  if (entry.artifact.kind !== "ticket") throw new Error("expected a ticket");
  return { ...entry, artifact: { ...entry.artifact, status } };
}

afterEach(() => {
  for (const seam of opened.splice(0)) seam.dispose();
});

/** `a` and `b` and two shown holders, with the pins a tile would hold. */
async function open(): Promise<LaneSeam> {
  const seam = await openLaneSeam([
    entryOf("a", { title: "base" }),
    entryOf("b", { title: "other" }),
    entryOf("p", {}),
    entryOf("q", {}),
    ticketWith("t", 0),
  ]);
  opened.push(seam);
  for (const id of ["a", "b", "p", "q", "t"]) seam.records.pin(id);
  return seam;
}

async function enqueue(
  seam: LaneSeam,
  intent: EpicWriteCommandIntent,
): Promise<string> {
  const id = await seam.handle.store.getState().enqueueWriteCommand(intent);
  if (id === null) throw new Error("the write was refused");
  return id;
}

const MOVE_A_UNDER_P: EpicWriteCommandIntent = {
  kind: "reparent-artifact",
  artifactId: "a",
  parentId: "p",
};

function renameOf(artifactId: string, title: string): EpicWriteCommandIntent {
  return { kind: "rename-artifact", artifactId, title };
}

async function sentCount(seam: LaneSeam, count: number): Promise<void> {
  await vi.waitFor(() => {
    expect(seam.requests).toHaveLength(count);
  });
}

async function reached(
  seam: LaneSeam,
  commandId: string,
  expected: { readonly state: string },
): Promise<void> {
  await vi.waitFor(() => {
    expect(seam.commandOf(commandId)).toMatchObject(expected);
  });
}

function dropReply(seam: LaneSeam, index: number): string {
  const request = seam.requests.at(index);
  if (request === undefined) throw new Error("no such request");
  request.answer({
    ok: false,
    failure: { kind: "unknown-outcome", reason: "dropped" },
  });
  return request.commandId;
}

async function lostReply(seam: LaneSeam, index: number): Promise<void> {
  const commandId = dropReply(seam, index);
  await vi.waitFor(() => {
    expect(seam.commandOf(commandId).delivery).toBe("unknown-outcome");
  });
}

/** The next independent write goes to the host once, and only once. */
async function expectNextWriteSentOnce(
  seam: LaneSeam,
  sentBefore: number,
): Promise<void> {
  const next = await enqueue(seam, renameOf("q", "next"));
  await sentCount(seam, sentBefore + 1);
  expect(seam.requests.at(-1)).toMatchObject({ commandId: next, attempt: 1 });
  seam.requests.at(-1)?.answer(COMMITTED_AT_SEAM);
  await reached(seam, next, { state: "committed" });
  await seam.worker.settle();
  expect(seam.requests).toHaveLength(sentBefore + 1);
}

describe("a retried attempt main refuses", () => {
  it("stays pending with its outcome unknown and sends no second request, and a late attempt-1 mark and target-equal answer confirm nothing", async () => {
    const seam = await open();
    const move = await enqueue(seam, MOVE_A_UNDER_P);
    await sentCount(seam, 1);
    await lostReply(seam, 0);
    // The ancestor goes while the worker has heard nothing of it.
    seam.holdEvidence();
    seam.records.lane.remove([markerOf("p")]);
    seam.records.settle();

    seam.handle.store.getState().retryWriteCommand(move);
    await vi.waitFor(() => {
      expect(seam.commandOf(move)).toMatchObject({
        state: "pending",
        delivery: "unknown-outcome",
        attempts: 2,
      });
    });

    expect(seam.requests).toHaveLength(1);
    expect(seam.refused).toEqual([{ commandId: move, attempt: 2 }]);
    seam.releaseEvidence();
    await seam.redeclare();
    seam.records.lane.upsert([entryOf("a", { title: "base", parentId: "p" })]);
    seam.records.settle();
    await seam.worker.settle();
    expect(seam.commandOf(move)).toMatchObject({
      state: "pending",
      delivery: "unknown-outcome",
    });
    expect(seam.requests).toHaveLength(1);
  });
});

describe("an answer the pin showed before an attempt was taken, and one that came after", () => {
  it("is not an echo when a cycle change resends the cached answer before a lost reply", async () => {
    const seam = await open();
    const first = await enqueue(seam, renameOf("a", "new"));
    await sentCount(seam, 1);
    seam.records.lane.upsert([entryOf("a", { title: "new" })]);
    seam.records.settle();
    await seam.worker.settle();
    seam.requests[0]?.answer(COMMITTED_AT_SEAM);
    await reached(seam, first, { state: "committed" });
    await enqueue(seam, renameOf("a", "mid"));
    await sentCount(seam, 2);
    // The pin still shows the target as the transport takes this write.
    const queued = await enqueue(seam, renameOf("a", "new"));
    seam.requests[1]?.answer(COMMITTED_AT_SEAM);
    await sentCount(seam, 3);
    await lostReply(seam, 2);

    await seam.redeclare();
    await seam.worker.settle();

    expect(seam.commandOf(queued)).toMatchObject({
      state: "pending",
      delivery: "unknown-outcome",
    });
  });

  it("commits to the attempted host when the pin shows the target once the transport took the attempt, before the reply is lost", async () => {
    const seam = await open();
    const sent = await enqueue(seam, renameOf("a", "new"));
    await sentCount(seam, 1);
    seam.records.lane.upsert([entryOf("a", { title: "new" })]);
    seam.records.settle();
    await seam.worker.settle();

    const completed = seam.handle.store.getState().waitForWriteCommand(sent);
    dropReply(seam, 0);
    await expect(completed).resolves.toMatchObject({ state: "committed" });
    expect(seam.commandOf(sent).resolution).toMatchObject({
      kind: "committed",
      hostId: SEAM_HOST,
    });
  });
});

describe("a move queued behind another write whose destination path changes before it sends", () => {
  it.each([
    [
      "is deleted",
      (seam: LaneSeam) => seam.records.lane.remove([markerOf("p")]),
    ],
    [
      "has another parent",
      (seam: LaneSeam) =>
        seam.records.lane.upsert([entryOf("p", { parentId: "q" })]),
    ],
  ])(
    "an ancestor that %s: abandons it with no host request, heard by the worker or only by main",
    async (_label, change) => {
      for (const workerHeardIt of [true, false]) {
        const seam = await open();
        const blocker = await enqueue(seam, renameOf("b", `blocker`));
        await sentCount(seam, 1);
        const move = await enqueue(seam, MOVE_A_UNDER_P);
        if (!workerHeardIt) seam.holdEvidence();
        change(seam);
        seam.records.settle();
        await seam.worker.settle();

        seam.requests[0]?.answer(COMMITTED_AT_SEAM);
        await reached(seam, blocker, { state: "committed" });
        await reached(seam, move, { state: "abandoned" });

        expect(seam.requests).toHaveLength(1);
        expect(seam.refused).toEqual([{ commandId: move, attempt: 1 }]);
        await expectNextWriteSentOnce(seam, 1);
        seam.dispose();
        opened.splice(opened.indexOf(seam), 1);
      }
    },
  );
});

describe("a move through a path an earlier move from this device changes", () => {
  it("is refused at enqueue, with no command and no host request, while the first move is queued behind another write and then succeeds before any echo", async () => {
    const seam = await open();
    const blocker = await enqueue(seam, renameOf("p", "blocker"));
    await sentCount(seam, 1);
    const first = await enqueue(seam, {
      kind: "reparent-artifact",
      artifactId: "b",
      parentId: "a",
    });
    const commandsBefore = seam.worker.view().writeCommands?.length;

    // The same path in the other direction, begun and admitted behind both.
    await expect(
      seam.handle.store.getState().enqueueWriteCommand({
        kind: "reparent-artifact",
        artifactId: "a",
        parentId: "b",
      }),
    ).resolves.toBeNull();
    seam.requests.at(0)?.answer(COMMITTED_AT_SEAM);
    await reached(seam, blocker, { state: "committed" });
    await sentCount(seam, 2);
    seam.requests.at(1)?.answer(COMMITTED_AT_SEAM);
    await reached(seam, first, { state: "committed" });

    expect(seam.worker.view().writeCommands).toHaveLength(commandsBefore ?? -1);
    expect(seam.requests).toHaveLength(2);
    expect(seam.refused).toEqual([]);
    await expectNextWriteSentOnce(seam, 2);
  });
});

describe("the echo that ends a committed write's evidence", () => {
  it("reaches the worker, so a later peer value does not supersede the echoed write", async () => {
    const seam = await open();
    const echoed = await enqueue(seam, renameOf("a", "new"));
    await sentCount(seam, 1);
    seam.requests.at(0)?.answer(COMMITTED_AT_SEAM);
    await reached(seam, echoed, { state: "committed" });

    seam.records.lane.upsert([entryOf("a", { title: "new" })]);
    seam.records.settle();
    await seam.worker.settle();
    const later = await enqueue(seam, renameOf("a", "newer"));
    await sentCount(seam, 2);
    seam.records.lane.upsert([entryOf("a", { title: "peer" })]);
    seam.records.settle();
    await seam.worker.settle();

    expect(seam.commandOf(echoed).state).toBe("committed");
    expect(seam.commandOf(later).delivery).toBe("sending");
  });
});

describe("an echo main sends again at a record-mode handoff", () => {
  it("ends only its own write's chain: a queued status change on the artifact is not superseded and goes out once", async () => {
    const seam = await open();
    const renamed = await enqueue(seam, renameOf("t", "new"));
    await sentCount(seam, 1);
    seam.requests.at(0)?.answer(COMMITTED_AT_SEAM);
    await reached(seam, renamed, { state: "committed" });

    // The echo (status A) and then a peer's status B reach main only; the
    // worker, which moved on, never hears them.
    seam.holdEvidence();
    seam.records.lane.upsert([ticketWith("new", 0)]);
    seam.records.settle();
    seam.records.lane.upsert([ticketWith("new", 1)]);
    seam.records.settle();
    seam.dropHeldEvidence();
    const blocker = await enqueue(seam, renameOf("b", "blocker"));
    await sentCount(seam, 2);
    const status = await enqueue(seam, {
      kind: "update-artifact-status",
      artifactId: "t",
      artifactType: "ticket",
      status: 2,
    });

    // Main sends under the new scope: the old echo, then the current answer.
    await seam.redeclare();
    await seam.worker.settle();
    seam.requests.at(1)?.answer(COMMITTED_AT_SEAM);
    await reached(seam, blocker, { state: "committed" });
    await sentCount(seam, 3);
    await seam.worker.settle();

    const statusRequests = seam.requests.filter(
      (request) => request.commandId === status,
    );
    expect(statusRequests).toHaveLength(1);
    expect(seam.commandOf(status).state).toBe("pending");
    expect(seam.commandOf(renamed).state).toBe("committed");
    expect(seam.refused).toEqual([]);
  });
});

describe("a replacement that overlaps the host applying a move", () => {
  const MOVE_B_UNDER_A: EpicWriteCommandIntent = {
    kind: "reparent-artifact",
    artifactId: "b",
    parentId: "a",
  };

  /** `a`→`p` is out; the pin of `a` goes pending and the root lists another `a`. */
  async function replacedAround(
    replaceBefore: boolean,
  ): Promise<string | null> {
    const seam = await open();
    seam.records.session.holdLevel(ROOT_LEVEL).setWindow({ start: 0, end: 10 });
    seam.records.settle();
    const move = await enqueue(seam, MOVE_A_UNDER_P);
    await sentCount(seam, 1);
    const replacement = [entryOf("a", { createdAt: 2 })];
    if (replaceBefore) seam.records.reopenHoldingPins(replacement);
    seam.requests.at(0)?.answer(COMMITTED_AT_SEAM);
    await reached(seam, move, { state: "committed" });
    if (!replaceBefore) seam.records.reopenHoldingPins(replacement);
    await seam.worker.settle();
    return seam.handle.store.getState().enqueueWriteCommand(MOVE_B_UNDER_A);
  }

  it("refuses a move through the replacement when the pin was pending as the host applied the first, and admits it when the pin went pending after the reply", async () => {
    expect(await replacedAround(true)).toBeNull();
    expect(await replacedAround(false)).not.toBeNull();
  });
});

describe("a move dismissed as soon as the host answered it", () => {
  it("still vetoes a path through its artifact on main, which took the veto from its hold as the commit arrived", async () => {
    const seam = await open();
    const enqueued = enqueue(seam, MOVE_A_UNDER_P);
    // The host answers as soon as the request reaches it, without waiting for main to hear the enqueue reply.
    await sentCount(seam, 1);
    seam.requests.at(0)?.answer(COMMITTED_AT_SEAM);
    const move = await enqueued;
    await reached(seam, move, { state: "committed" });

    seam.handle.store.getState().discardWriteCommand(move);
    await vi.waitFor(() => {
      expect(
        (seam.worker.view().writeCommands ?? []).some(
          (command) => command.commandId === move,
        ),
      ).toBe(false);
    });

    const enqueuedBefore = seam.enqueued.length;
    expect(
      await seam.handle.store.getState().enqueueWriteCommand({
        kind: "reparent-artifact",
        artifactId: "b",
        parentId: "a",
      }),
    ).toBeNull();
    // Refused on main, before it asked the worker, which would refuse it too.
    expect(seam.enqueued).toHaveLength(enqueuedBefore);
  });
});
