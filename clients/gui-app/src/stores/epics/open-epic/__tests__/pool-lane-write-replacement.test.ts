/**
 * A lane write the replaced pool session had not sent, carried through the
 * real replacement path: the registry's swap, the disposition, the successor
 * store's single wait and its worker queue, each on a real runtime worker with
 * its own index lane. The host of each session is the test.
 */
import "@vitest/web-worker";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WriteCommandOutcome } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import {
  entryOf,
  markerOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import type { FakeIndexEntry } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { adoptPoolReplacementWrites } from "@/lib/registries/pool-replacement-write-disposition";
import {
  ExpiredEpicWriteOutcomeError,
  PoolReplacementAbandonedWriteError,
} from "@/lib/local-epic-write-outcome";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { DeleteAdoptionWitness } from "../runtime/epic-write-adoption-baseline";
import type {
  EpicWriteCommandIntent,
  LaneChainLink,
} from "../runtime/epic-write-command";
import {
  LEGACY_ROWS,
  RECORDS,
  openOn as openSession,
  stateSnapshot,
  statusSnapshot,
  type RecordsWorker,
} from "../runtime/worker/__tests__/records-worker-rig";
import {
  COMMITTED_AT_SEAM,
  openLaneSeam,
  openPoolSeam,
  type LaneSeam,
} from "./lane-seam-rig";

const EPIC_ID = "epic-lane-writes";
const VIEWER = "replacement-viewer";
const FIRST_EPOCH = "epoch-A";
const SECOND_EPOCH = "epoch-B";

const opened: LaneSeam[] = [];

beforeEach(() => {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: VIEWER, userName: "V", email: "viewer@example.com" },
      { userId: VIEWER, username: "viewer" },
      [],
    );
});

afterEach(() => {
  __getOpenEpicRegistryForTests().disposeAll();
  for (const seam of opened.splice(0)) seam.dispose();
  useAuthStore.getState().setSignedOut();
});

/** A ticket `t` with a status, as the lane lists it. */
function ticketWith(title: string, status: 0 | 1 | 2 | 3): FakeIndexEntry {
  const entry = entryOf("t", { kind: "ticket", title });
  if (entry.artifact.kind !== "ticket") throw new Error("expected a ticket");
  return { ...entry, artifact: { ...entry.artifact, status } };
}

const ROWS = [
  entryOf("a", { title: "base" }),
  entryOf("b", { title: "other" }),
  entryOf("p", {}),
  entryOf("q", {}),
  ticketWith("t", 0),
];
const IDS = ["a", "b", "p", "q", "t"];

async function openOn(epoch: string): Promise<LaneSeam> {
  const seam = await openPoolSeam(ROWS, epoch, VIEWER);
  opened.push(seam);
  for (const id of IDS) seam.records.pin(id);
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

async function sentCount(seam: LaneSeam, count: number): Promise<void> {
  await vi.waitFor(() => {
    expect(seam.requests).toHaveLength(count);
  });
}

const renameOf = (
  artifactId: string,
  title: string,
): EpicWriteCommandIntent => ({
  kind: "rename-artifact",
  artifactId,
  title,
});

/** A deletion of `artifactId` whose confirmed cascade holds `cascade`. */
function deleteOf(
  artifactId: string,
  cascade: readonly string[],
): EpicWriteCommandIntent {
  const identity = { kind: "spec", createdAt: 1 } as const;
  const confirmedWitness: DeleteAdoptionWitness = {
    kind: "delete-artifact",
    taskId: EPIC_ID,
    artifact: { id: artifactId, ...identity },
    parentId: null,
    descendants: cascade.map((id) => ({
      artifact: { id, ...identity },
      parentId: artifactId,
    })),
  };
  return { kind: "delete-artifact", artifactId, confirmedWitness };
}

/**
 * A queue whose first write is on the wire and unanswered, and which holds
 * `intents` behind it, unsent: the session is then replaced. Returns the ids
 * of the held writes.
 */
async function queuedBehindOneInFlight(
  source: LaneSeam,
  intents: readonly EpicWriteCommandIntent[],
): Promise<string[]> {
  await enqueue(source, renameOf("b", "blocker"));
  await sentCount(source, 1);
  const ids: string[] = [];
  for (const intent of intents) ids.push(await enqueue(source, intent));
  return ids;
}

/** The replaced session learns its task moved: its queue exports what it owes. */
async function fence(source: LaneSeam, epoch: string): Promise<void> {
  source.worker.status.emitFrame(
    statusSnapshot(`${epoch}-replacement`, "state2Index1"),
    null,
  );
  await source.worker.settle();
  await vi.waitFor(() => {
    expect(
      source.handle.store.getState().poolReplacementWriteEvidence,
    ).not.toBeNull();
  });
}

/** The registry swaps the mounted session for its successor, as a pool replacement does. */
function swap(
  source: LaneSeam,
  successor: LaneSeam,
  mounted: "already mounted" | "not mounted yet",
): void {
  const registry = __getOpenEpicRegistryForTests();
  if (mounted === "not mounted yet")
    registry.acquire(EPIC_ID, () => source.handle);
  expect(
    registry.replaceMounted(EPIC_ID, source.handle, successor.handle, {
      hostStamp: null,
      ownerIdentityKey: null,
      poolRecovery: true,
    }),
  ).toBe(true);
}

describe("a carried lane write across a replacement onto another epoch", () => {
  it.each([
    [
      "a rename",
      renameOf("a", "New"),
      (seam: LaneSeam) =>
        seam.records.lane.upsert([entryOf("a", { title: "New" })]),
    ],
    [
      "a status change",
      {
        kind: "update-artifact-status",
        artifactId: "t",
        artifactType: "ticket",
        status: 2,
      } satisfies EpicWriteCommandIntent,
      (seam: LaneSeam) => seam.records.lane.upsert([ticketWith("t", 2)]),
    ],
    [
      "a move",
      {
        kind: "reparent-artifact",
        artifactId: "a",
        parentId: "p",
      } satisfies EpicWriteCommandIntent,
      (seam: LaneSeam) =>
        seam.records.lane.upsert([entryOf("a", { parentId: "p" })]),
    ],
  ])(
    "sends %s once, from the successor, and the echo under its epoch commits it",
    async (_label, intent, echo) => {
      const source = await openOn(FIRST_EPOCH);
      const successor = await openOn(SECOND_EPOCH);
      const [carried] = await queuedBehindOneInFlight(source, [intent]);
      await fence(source, FIRST_EPOCH);

      swap(source, successor, "not mounted yet");
      await sentCount(successor, 1);

      expect(successor.requests.at(0)).toMatchObject({
        commandId: carried,
        intent: { kind: intent.kind, lane: { authorityEpoch: FIRST_EPOCH } },
      });
      expect(source.requests).toHaveLength(1);
      expect(successor.refused).toEqual([]);

      successor.requests.at(0)?.answer(COMMITTED_AT_SEAM);
      echo(successor);
      successor.records.settle();
      await expect(
        successor.handle.store.getState().waitForWriteCommand(carried),
      ).resolves.toMatchObject({ state: "committed" });
      expect(successor.requests).toHaveLength(1);
    },
  );
});

/** The successor's index lane is still reading its pins when the swap comes. */
function holdingPins(successor: LaneSeam): void {
  successor.records.reopenHoldingPins(ROWS);
}

describe("a carried move once the successor's pin shows it", () => {
  it("lifts its path veto on the successor's authority, so a move through the moved artifact may begin", async () => {
    const source = await openOn(FIRST_EPOCH);
    const successor = await openOn(SECOND_EPOCH);
    const [carried] = await queuedBehindOneInFlight(source, [MOVE_A_UNDER_P]);
    await fence(source, FIRST_EPOCH);
    swap(source, successor, "not mounted yet");
    await sentCount(successor, 1);
    successor.requests.at(0)?.answer(COMMITTED_AT_SEAM);
    await expect(
      successor.handle.store.getState().waitForWriteCommand(carried),
    ).resolves.toMatchObject({ state: "committed" });
    // Until the pin shows the move, a path through `a` is refused.
    await expect(
      successor.handle.store.getState().enqueueWriteCommand({
        kind: "reparent-artifact",
        artifactId: "b",
        parentId: "a",
      }),
    ).resolves.toBeNull();

    successor.records.lane.upsert([entryOf("a", { parentId: "p" })]);
    successor.records.settle();
    successor.records.lane.upsert([entryOf("a", { parentId: "q" })]);
    successor.records.settle();

    await expect(
      successor.handle.store.getState().enqueueWriteCommand({
        kind: "reparent-artifact",
        artifactId: "b",
        parentId: "a",
      }),
    ).resolves.not.toBeNull();
  });
});

describe("a lane write behind a write the replaced session sent, handed to the disposition", () => {
  const IDENTITY = { kind: "spec", createdAt: 1 } as const;
  const laneOf = (
    value: string | null,
    destinationChain: readonly LaneChainLink[] | null,
  ) => ({
    pair: "state2Index1" as const,
    authorityEpoch: FIRST_EPOCH,
    baseline: { identity: IDENTITY, value },
    identity: IDENTITY,
    destinationChain,
  });
  const renameA: EpicWriteCommandIntent = {
    kind: "rename-artifact",
    artifactId: "a",
    title: "New",
    lane: laneOf("base", null),
  };
  const moveAUnderP: EpicWriteCommandIntent = {
    kind: "reparent-artifact",
    artifactId: "a",
    parentId: "p",
    lane: laneOf(null, [
      { artifactId: "p", identity: IDENTITY, parentId: null },
    ]),
  };

  async function handed(
    sent: EpicWriteCommandIntent,
    later: EpicWriteCommandIntent,
    sentEnded: "rejected" | "committed" | "superseded" | null,
    sentDispatch: "sent-or-possibly-sent" | "not-sent",
  ) {
    const source = await openOn(FIRST_EPOCH);
    const successor = await openOn(SECOND_EPOCH);
    const command = (commandId: string, intent: EpicWriteCommandIntent) => ({
      commandId,
      intent,
      issuedAtMs: 1,
      attempts: 0,
      expectedEntityVersion: null,
    });
    const settlements = adoptPoolReplacementWrites({
      outgoing: source.handle,
      successor: successor.handle,
      ownsSuccessor: () => true,
      writes: [
        {
          command: command("sent-write", sent),
          dispatch: sentDispatch,
          baseline: null,
          ended: sentEnded,
          confirmed: [],
        },
        {
          command: command("later-write", later),
          dispatch: "not-sent",
          baseline: { kind: "lane", confirmedTargets: [] },
          ended: null,
          confirmed: [],
        },
      ],
    });
    for (const settlement of settlements.values()) {
      void settlement.catch(() => undefined);
    }
    await successor.worker.settle();
    return { successor, settlements };
  }

  it.each([
    ["may have run as unknown", true, ExpiredEpicWriteOutcomeError],
    ["never ran as abandoned", false, PoolReplacementAbandonedWriteError],
  ])(
    "settles a sent write that waits to go again and %s",
    async (_label, mayHaveRun, expected) => {
      const source = await openOn(FIRST_EPOCH);
      const successor = await openOn(SECOND_EPOCH);
      source.handle.store.getState().retainWriteCommandSend(
        "sent-write",
        Promise.resolve({
          ok: false,
          failure: {
            kind: "queued",
            reason: "no connection",
            boundedRetry: true,
            retryAfterMs: null,
          },
          mayHaveRun,
        }),
      );

      const settlements = adoptPoolReplacementWrites({
        outgoing: source.handle,
        successor: successor.handle,
        ownsSuccessor: () => true,
        writes: [
          {
            command: {
              commandId: "sent-write",
              intent: renameA,
              issuedAtMs: 1,
              attempts: 1,
              expectedEntityVersion: null,
            },
            dispatch: "sent-or-possibly-sent",
            baseline: null,
            ended: null,
            confirmed: [],
          },
        ],
      });

      await expect(settlements.get("sent-write")).rejects.toBeInstanceOf(
        expected,
      );
    },
  );

  it.each([
    [
      "a deletion of its own artifact whose cascade was never confirmed",
      { kind: "delete-artifact", artifactId: "a" },
      renameA,
    ],
    [
      "a deletion of a link of its path whose cascade was never confirmed",
      { kind: "delete-artifact", artifactId: "p" },
      moveAUnderP,
    ],
    [
      "a deletion of another artifact whose cascade is recorded as unconfirmed",
      { kind: "delete-artifact", artifactId: "q", confirmedWitness: null },
      renameA,
    ],
    ["a confirmed deletion of its own artifact", deleteOf("a", []), renameA],
    [
      "a confirmed deletion whose cascade holds its artifact",
      deleteOf("q", ["a"]),
      renameA,
    ],
    [
      "a confirmed deletion whose cascade holds a link of its path",
      deleteOf("q", ["p"]),
      moveAUnderP,
    ],
    [
      "a sent confirmed deletion whose cascade holds nothing it names",
      deleteOf("q", ["b"]),
      moveAUnderP,
    ],
    [
      "a sent confirmed deletion whose cascade holds nothing it names, for a rename",
      deleteOf("q", ["b"]),
      renameA,
    ],
    [
      "a sent deletion confirmed before the artifact moved under its root",
      deleteOf("p", []),
      renameA,
    ],
    [
      "a move of a link of its path",
      { kind: "reparent-artifact", artifactId: "p", parentId: "q" },
      moveAUnderP,
    ],
  ] satisfies [string, EpicWriteCommandIntent, EpicWriteCommandIntent][])(
    "does not carry it behind %s",
    async (_label, sent, later) => {
      const { successor, settlements } = await handed(
        sent,
        later,
        null,
        "sent-or-possibly-sent",
      );

      await expect(settlements.get("later-write")).rejects.toBeInstanceOf(
        PoolReplacementAbandonedWriteError,
      );
      expect(successor.requests).toEqual([]);
    },
  );

  it.each([
    [
      "a write that touches nothing of its own",
      { kind: "rename-artifact", artifactId: "q", title: "Elsewhere" },
      moveAUnderP,
    ],
  ] satisfies [string, EpicWriteCommandIntent, EpicWriteCommandIntent][])(
    "carries it, and the successor sends it once, behind %s",
    async (_label, sent, later) => {
      const { successor } = await handed(
        sent,
        later,
        null,
        "sent-or-possibly-sent",
      );

      await sentCount(successor, 1);
      expect(successor.requests.at(0)?.commandId).toBe("later-write");
    },
  );

  it.each([
    ["a move", moveAUnderP],
    ["a rename", renameA],
  ] satisfies [string, EpicWriteCommandIntent][])(
    "carries %s, and the successor sends it once, behind a confirmed deletion that ended rejected after the fence and whose cascade names nothing of it",
    async (_label, later) => {
      const { successor } = await handed(
        deleteOf("q", ["b"]),
        later,
        "rejected",
        "sent-or-possibly-sent",
      );

      await sentCount(successor, 1);
      expect(successor.requests.at(0)?.commandId).toBe("later-write");
    },
  );

  it("carries it with the target of a committed write whose identity it inherited, though that write's own baseline was incomplete", async () => {
    const { successor } = await handed(
      {
        kind: "rename-artifact",
        artifactId: "a",
        title: "One",
        lane: { ...laneOf("base", null), baseline: null },
      },
      renameA,
      "committed",
      "sent-or-possibly-sent",
    );

    await sentCount(successor, 1);
    expect(successor.requests.at(0)?.commandId).toBe("later-write");
    expect(successor.adoptions[0]).toMatchObject({
      phase: "prepare",
      commands: [
        {
          command: { commandId: "later-write" },
          baseline: { kind: "lane", confirmedTargets: ["One"] },
        },
      ],
    });
  });

  it("lists a value once in the carried proof when two committed predecessors were confirmed on it", async () => {
    const source = await openOn(FIRST_EPOCH);
    const successor = await openOn(SECOND_EPOCH);
    const command = (commandId: string, intent: EpicWriteCommandIntent) => ({
      commandId,
      intent,
      issuedAtMs: 1,
      attempts: 0,
      expectedEntityVersion: null,
    });
    const committedOn = (commandId: string, title: string) => ({
      command: command(commandId, {
        kind: "rename-artifact",
        artifactId: "a",
        title,
        lane: laneOf("base", null),
      }),
      dispatch: "sent-or-possibly-sent" as const,
      baseline: null,
      ended: "committed" as const,
      confirmed: ["Zero"],
    });
    const settlements = adoptPoolReplacementWrites({
      outgoing: source.handle,
      successor: successor.handle,
      ownsSuccessor: () => true,
      writes: [
        committedOn("first", "One"),
        committedOn("second", "Two"),
        {
          command: command("later-write", renameA),
          dispatch: "not-sent",
          baseline: { kind: "lane", confirmedTargets: [] },
          ended: null,
          confirmed: [],
        },
      ],
    });
    for (const settlement of settlements.values()) {
      void settlement.catch(() => undefined);
    }
    await successor.worker.settle();

    expect(successor.adoptions[0]).toMatchObject({
      commands: [
        {
          command: { commandId: "later-write" },
          baseline: { kind: "lane", confirmedTargets: ["Zero", "One", "Two"] },
        },
      ],
    });
  });

  it("does not carry it behind a deletion that was sent and has expired as superseded, whose cascade names nothing of it", async () => {
    const { successor, settlements } = await handed(
      deleteOf("q", ["b"]),
      renameA,
      "superseded",
      "sent-or-possibly-sent",
    );

    await expect(settlements.get("later-write")).rejects.toBeInstanceOf(
      PoolReplacementAbandonedWriteError,
    );
    expect(successor.requests).toEqual([]);
  });

  it("carries it behind a deletion that was never sent and ended superseded after the fence, whose cascade names nothing of it", async () => {
    const { successor } = await handed(
      deleteOf("q", ["b"]),
      renameA,
      "superseded",
      "not-sent",
    );

    await sentCount(successor, 1);
    expect(successor.requests.at(0)?.commandId).toBe("later-write");
  });

  it("does not carry it behind a deletion that was never sent and ended superseded after the fence, whose cascade holds its artifact", async () => {
    const { successor, settlements } = await handed(
      deleteOf("q", ["a"]),
      renameA,
      "superseded",
      "not-sent",
    );

    await expect(settlements.get("later-write")).rejects.toBeInstanceOf(
      PoolReplacementAbandonedWriteError,
    );
    expect(successor.requests).toEqual([]);
  });

  it("does not carry it behind a deletion that ended rejected after the fence and whose cascade was never confirmed", async () => {
    const { successor, settlements } = await handed(
      { kind: "delete-artifact", artifactId: "q" },
      renameA,
      "rejected",
      "sent-or-possibly-sent",
    );

    await expect(settlements.get("later-write")).rejects.toBeInstanceOf(
      PoolReplacementAbandonedWriteError,
    );
    expect(successor.requests).toEqual([]);
  });
});

describe("a carried move whose artifact is replaced under its id after the host answered", () => {
  it("does not hold the replacement to the move's path veto, because the reply showed the artifact it was made on under the successor's authority", async () => {
    const source = await openOn(FIRST_EPOCH);
    const successor = await openOn(SECOND_EPOCH);
    const [carried] = await queuedBehindOneInFlight(source, [MOVE_A_UNDER_P]);
    await fence(source, FIRST_EPOCH);
    swap(source, successor, "not mounted yet");
    await sentCount(successor, 1);
    successor.requests.at(0)?.answer(COMMITTED_AT_SEAM);
    await expect(
      successor.handle.store.getState().waitForWriteCommand(carried),
    ).resolves.toMatchObject({ state: "committed" });

    successor.records.lane.upsert([entryOf("a", { createdAt: 2 })]);
    successor.records.settle();

    await expect(
      successor.handle.store.getState().enqueueWriteCommand({
        kind: "reparent-artifact",
        artifactId: "b",
        parentId: "a",
      }),
    ).resolves.not.toBeNull();
  });
});

describe("the successor's wait for its own pins", () => {
  it("sends nothing while a pin it needs has not answered, and sends once it has", async () => {
    const source = await openOn(FIRST_EPOCH);
    const successor = await openOn(SECOND_EPOCH);
    const [carried] = await queuedBehindOneInFlight(source, [
      renameOf("a", "New"),
    ]);
    await fence(source, FIRST_EPOCH);
    holdingPins(successor);

    swap(source, successor, "not mounted yet");
    await successor.worker.settle();
    expect(successor.requests).toEqual([]);
    expect(successor.commandOf(carried).state).toBe("pending");

    successor.records.answerPins();
    await sentCount(successor, 1);
    expect(successor.requests.at(0)?.commandId).toBe(carried);
  });
});

const MOVE_A_UNDER_P: EpicWriteCommandIntent = {
  kind: "reparent-artifact",
  artifactId: "a",
  parentId: "p",
};

describe("a second replacement while the successor is still waiting", () => {
  it("does not carry the prepared write again: it is abandoned once, listed once, and nothing is activated", async () => {
    const source = await openOn(FIRST_EPOCH);
    const second = await openOn(SECOND_EPOCH);
    const third = await openOn("epoch-C");
    const [carried] = await queuedBehindOneInFlight(source, [MOVE_A_UNDER_P]);
    const settled = source.handle.store.getState().waitForWriteCommand(carried);
    await fence(source, FIRST_EPOCH);
    holdingPins(second);
    swap(source, second, "not mounted yet");
    await second.worker.settle();
    expect(second.commandOf(carried).state).toBe("pending");

    await fence(second, SECOND_EPOCH);
    expect(
      second.handle.store.getState().poolReplacementWriteEvidence,
    ).toMatchObject([{ command: { commandId: carried }, baseline: null }]);
    const abandoned = expect(settled).rejects.toBeInstanceOf(
      PoolReplacementAbandonedWriteError,
    );
    swap(second, third, "already mounted");
    second.records.answerPins();
    await third.worker.settle();

    await abandoned;
    expect(second.requests).toEqual([]);
    expect(third.requests).toEqual([]);
    expect(phasesPosted(second)).toEqual(["prepare"]);
    expect(
      third.handle.store
        .getState()
        .poolReplacementReparentFailures.filter(
          (failure) => failure.commandId === carried,
        ),
    ).toHaveLength(1);
  });
});

describe("what the successor's pins show between prepare and the send", () => {
  interface Change {
    readonly label: string;
    readonly intent: EpicWriteCommandIntent;
    readonly apply: (seam: LaneSeam) => void;
    /** Where a write already activated ends. */
    readonly ends: "superseded" | "abandoned";
  }

  const CHANGES: readonly Change[] = [
    {
      label: "the artifact was replaced under its id",
      intent: renameOf("a", "New"),
      apply: (seam) =>
        seam.records.lane.upsert([
          entryOf("a", { title: "base", createdAt: 2 }),
        ]),
      ends: "abandoned",
    },
    {
      label: "a peer set a value outside the anchors",
      intent: renameOf("a", "New"),
      apply: (seam) =>
        seam.records.lane.upsert([entryOf("a", { title: "peer" })]),
      ends: "superseded",
    },
    {
      label: "the artifact was deleted",
      intent: renameOf("a", "New"),
      apply: (seam) => seam.records.lane.remove([markerOf("a")]),
      ends: "abandoned",
    },
    {
      label: "a link of the path moved",
      intent: MOVE_A_UNDER_P,
      apply: (seam) =>
        seam.records.lane.upsert([entryOf("p", { parentId: "q" })]),
      ends: "abandoned",
    },
    {
      label: "a link of the path was deleted",
      intent: MOVE_A_UNDER_P,
      apply: (seam) => seam.records.lane.remove([markerOf("p")]),
      ends: "abandoned",
    },
  ];

  /**
   * The write is carried onto a successor whose pins are unanswered ("before
   * the wait ends"), or sits unsent behind a head that is on the wire after
   * its activation ("after activation").
   */
  async function carriedOnto(
    timing: "before the wait ends" | "after activation",
    intent: EpicWriteCommandIntent,
  ) {
    const source = await openOn(FIRST_EPOCH);
    const successor = await openOn(SECOND_EPOCH);
    const queued =
      timing === "after activation"
        ? [renameOf("q", "Head"), intent]
        : [intent];
    const ids = await queuedBehindOneInFlight(source, queued);
    const carried = ids.at(-1);
    if (carried === undefined) throw new Error("nothing was queued");
    await fence(source, FIRST_EPOCH);
    if (timing === "before the wait ends") holdingPins(successor);
    swap(source, successor, "not mounted yet");
    if (timing === "after activation") await sentCount(successor, 1);
    else await successor.worker.settle();
    expect(successor.commandOf(carried).state).toBe("pending");
    return { successor, carried };
  }

  /** The change lands and the pins answer it; the head, if any, is answered. */
  function land(
    timing: "before the wait ends" | "after activation",
    successor: LaneSeam,
    change: Change,
  ): void {
    change.apply(successor);
    successor.records.settle();
    if (timing === "before the wait ends") {
      successor.records.answerPins();
      return;
    }
    successor.requests.at(0)?.answer(COMMITTED_AT_SEAM);
    successor.records.lane.upsert([entryOf("q", { title: "Head" })]);
    successor.records.settle();
  }

  async function sentOf(successor: LaneSeam, carried: string) {
    await successor.worker.settle();
    return successor.requests.filter(({ commandId }) => commandId === carried);
  }

  describe.each([
    ["before the wait ends", "before the wait ends"],
    ["after activation", "after activation"],
  ] as const)("%s", (_label, timing) => {
    it.each(CHANGES)(
      "ends the write with no request, though the worker has not heard of it, when $label",
      async (change) => {
        const { successor, carried } = await carriedOnto(timing, change.intent);
        successor.holdEvidence();

        land(timing, successor, change);

        // Before its activation, main's proof abandons it.
        const ended = timing === "after activation" ? change.ends : "abandoned";
        await vi.waitFor(() => {
          expect(successor.commandOf(carried).state).toBe(ended);
        });
        expect(await sentOf(successor, carried)).toEqual([]);
        expect(
          successor.refused.filter(({ commandId }) => commandId === carried),
        ).toHaveLength(timing === "after activation" ? 1 : 0);
        successor.dropHeldEvidence();
      },
    );
  });
});

describe("the session the write is bound to, between prepare and the send", () => {
  async function waitingOnPins(intent: EpicWriteCommandIntent) {
    const source = await openOn(FIRST_EPOCH);
    const successor = await openOn(SECOND_EPOCH);
    const [carried] = await queuedBehindOneInFlight(source, [intent]);
    await fence(source, FIRST_EPOCH);
    holdingPins(successor);
    swap(source, successor, "not mounted yet");
    await successor.worker.settle();
    expect(successor.commandOf(carried).state).toBe("pending");
    return { source, successor, carried };
  }

  async function endedWithNoRequest(
    successor: LaneSeam,
    carried: string,
  ): Promise<void> {
    await vi.waitFor(() => {
      expect(successor.commandOf(carried).state).not.toBe("pending");
    });
    expect(successor.requests).toEqual([]);
  }

  it("abandons the write, with no request, when the index lane moves to another authority", async () => {
    const { successor, carried } = await waitingOnPins(renameOf("a", "New"));

    successor.records.lane.changeAuthorityEpoch("epoch-B-next");
    successor.records.answerPins();

    await endedWithNoRequest(successor, carried);
  });

  it("abandons the write, with no request, when the session falls back to state 1", async () => {
    const { successor, carried } = await waitingOnPins(renameOf("a", "New"));

    const { worker } = successor;
    const paged = worker.latest(RECORDS);
    paged.emitStatus("reconnecting", null);
    worker.status.emitStatus("reconnecting", null);
    worker.recording.setMethodVersion(RECORDS, { major: 1, minor: 7 });
    await worker.settle();
    openSession(worker.status, 1, 3);
    worker.status.emitFrame(statusSnapshot(SECOND_EPOCH, null), null);
    await worker.settle();
    const records = worker.latest(RECORDS);
    expect(records).not.toBe(paged);
    expect(paged.closeCount()).toBeGreaterThan(0);
    openSession(records, 1, 7);
    records.emitFrame(
      { ...stateSnapshot(SECOND_EPOCH, "Title"), ...LEGACY_ROWS },
      null,
    );
    await worker.settle();
    successor.records.answerPins();

    await endedWithNoRequest(successor, carried);
  });

  it("decides nothing from what the replaced session hears or is answered after the swap", async () => {
    const { source, successor, carried } = await waitingOnPins(
      renameOf("a", "New"),
    );

    source.records.lane.upsert([entryOf("a", { title: "peer" })]);
    source.records.settle();
    source.requests.at(0)?.answer(COMMITTED_AT_SEAM);
    await source.worker.settle();
    successor.records.answerPins();

    await sentCount(successor, 1);
    expect(successor.requests.at(0)?.commandId).toBe(carried);
    expect(successor.refused).toEqual([]);
  });
});

function permissionLost(worker: RecordsWorker, epoch: string): void {
  worker.status.emitFrame(
    {
      kind: "permissionChanged",
      authorityEpoch: epoch,
      securityEpoch: 2,
      permissionRole: null,
      hasBinaryPayload: false,
    },
    null,
  );
}

describe("the viewer and the grant, between prepare and the send", () => {
  async function waitingOnPins() {
    const source = await openOn(FIRST_EPOCH);
    const successor = await openOn(SECOND_EPOCH);
    const [carried] = await queuedBehindOneInFlight(source, [
      renameOf("a", "New"),
    ]);
    await fence(source, FIRST_EPOCH);
    holdingPins(successor);
    swap(source, successor, "not mounted yet");
    await successor.worker.settle();
    return { successor, carried };
  }

  it("sends nothing and settles the write when the grant to write is lost", async () => {
    const { successor, carried } = await waitingOnPins();

    permissionLost(successor.worker, SECOND_EPOCH);
    await successor.worker.settle();
    successor.records.answerPins();

    await vi.waitFor(() => {
      expect(successor.commandOf(carried).state).not.toBe("pending");
    });
    expect(successor.requests).toEqual([]);
  });

  it("waits, as before, while another viewer is signed in, and sends nothing", async () => {
    const { successor, carried } = await waitingOnPins();

    useAuthStore
      .getState()
      .setSignedIn(
        { userId: "someone-else", userName: "S", email: "s@example.com" },
        { userId: "someone-else", username: "s" },
        [],
      );
    successor.records.answerPins();
    await successor.worker.settle();

    expect(successor.requests).toEqual([]);
    expect(successor.commandOf(carried).state).toBe("pending");
  });
});

/** The ids a tile of the successor pins before the swap: all but `q`, whose pin the swap alone asks for. */
const PINNED_BEFORE_THE_SWAP = ["a", "b", "p", "t"];

/**
 * The successor's lane answers every pin it already holds, and holds back the
 * answer to any it is asked for from now on.
 */
async function openSuccessorWithoutQ(): Promise<LaneSeam> {
  const seam = await openPoolSeam(ROWS, SECOND_EPOCH, VIEWER);
  opened.push(seam);
  for (const id of PINNED_BEFORE_THE_SWAP) seam.records.pin(id);
  seam.records.lane.mode = "queued";
  return seam;
}

describe("the 30 s wait ending with a carried write that no pin proved", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /**
   * Queued behind the in-flight write on the first session: the head `a`, then
   * `q` which no pin proves and a second write of `q` that touches it, and
   * `p`, which nothing touches.
   */
  async function replacedWithAnUnprovableEntry() {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const source = await openOn(FIRST_EPOCH);
    const successor = await openSuccessorWithoutQ();
    const [head, unproven, dependent, independent] =
      await queuedBehindOneInFlight(source, [
        renameOf("a", "One"),
        renameOf("q", "Two"),
        renameOf("q", "Three"),
        renameOf("p", "Four"),
      ]);
    await fence(source, FIRST_EPOCH);
    swap(source, successor, "not mounted yet");
    await successor.worker.settle();
    return { source, successor, head, unproven, dependent, independent };
  }

  it("abandons the unproven write and its dependent when the wait ends, while the head stays on the wire, and sends the independent write once the head clears", async () => {
    const { successor, head, unproven, dependent, independent } =
      await replacedWithAnUnprovableEntry();
    expect(successor.requests).toEqual([]);

    await vi.advanceTimersByTimeAsync(30_000);
    await successor.worker.settle();

    await vi.waitFor(() => {
      expect(successor.commandOf(unproven).state).toBe("abandoned");
      expect(successor.commandOf(dependent).state).toBe("abandoned");
    });
    expect(successor.requests.map(({ commandId }) => commandId)).toEqual([
      head,
    ]);
    expect(successor.commandOf(independent).state).toBe("pending");

    successor.requests.at(0)?.answer(COMMITTED_AT_SEAM);
    successor.records.lane.upsert([entryOf("a", { title: "One" })]);
    successor.records.settle();
    await sentCount(successor, 2);
    expect(successor.requests.at(1)?.commandId).toBe(independent);
    expect(successor.refused).toEqual([]);
  });

  it("carries on to a third session only what is eligible and unsent, even when the late pin answers and the second session is then replaced", async () => {
    const { successor, head, unproven, dependent, independent } =
      await replacedWithAnUnprovableEntry();
    await vi.advanceTimersByTimeAsync(30_000);
    await successor.worker.settle();
    await vi.waitFor(() => {
      expect(successor.commandOf(unproven).state).toBe("abandoned");
    });

    successor.records.answerPins();
    await successor.worker.settle();
    expect(successor.commandOf(unproven).state).toBe("abandoned");
    const third = await openOn("epoch-C");
    await fence(successor, SECOND_EPOCH);
    swap(successor, third, "already mounted");
    await sentCount(third, 1);
    await third.worker.settle();

    expect(third.requests.map(({ commandId }) => commandId)).toEqual([
      independent,
    ]);
    expect(third.requests.at(0)?.intent).toMatchObject({
      lane: { authorityEpoch: FIRST_EPOCH },
    });
    expect(successor.requests.map(({ commandId }) => commandId)).toEqual([
      head,
    ]);
    expect(
      third.handle.store
        .getState()
        .writeCommands.map(({ commandId }) => commandId),
    ).not.toContain(dependent);
  });
});

describe("a replacement that overtakes the successor before its worker activates", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("sends nothing from the second session, abandons the lane write once, and sends the state-1 write once from the third", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const source = await openOn(FIRST_EPOCH);
    const second = await openOn(SECOND_EPOCH);
    const third = await openOn("epoch-C");
    const [lane, title] = await queuedBehindOneInFlight(source, [
      renameOf("a", "New"),
      { kind: "update-epic-title", title: "Retitled", updatedAt: 5 },
    ]);
    const laneOutcome = source.handle.store
      .getState()
      .waitForWriteCommand(lane);
    void laneOutcome.catch(() => undefined);
    await fence(source, FIRST_EPOCH);
    holdingPins(second);
    swap(source, second, "not mounted yet");
    await second.worker.settle();

    await fence(second, SECOND_EPOCH);
    swap(second, third, "already mounted");
    // What the second session's store and worker still owe: its wait ends, a
    // pin answers, and an activation reaches its worker.
    await vi.advanceTimersByTimeAsync(30_000);
    second.records.answerPins();
    await second.worker.handle.port.call(
      "command/adopt-replacement",
      { phase: "activate", proven: [lane] },
      [],
    );
    await second.worker.settle();
    await third.worker.settle();

    await expect(laneOutcome).rejects.toBeInstanceOf(
      PoolReplacementAbandonedWriteError,
    );
    expect(second.requests).toEqual([]);
    expect(third.requests.map(({ commandId }) => commandId)).toEqual([title]);
  });
});

describe("a carried write that ends uncommitted on the successor", () => {
  /** A head that touches the two writes behind it, then an independent write. */
  async function chainWithAnIndependentWrite() {
    const source = await openOn(FIRST_EPOCH);
    const successor = await openOn(SECOND_EPOCH);
    const [head, second, third, independent] = await queuedBehindOneInFlight(
      source,
      [
        renameOf("a", "One"),
        renameOf("a", "Two"),
        renameOf("a", "Three"),
        renameOf("t", "Independent"),
      ],
    );
    await fence(source, FIRST_EPOCH);
    swap(source, successor, "not mounted yet");
    await sentCount(successor, 1);
    expect(successor.requests.at(0)?.commandId).toBe(head);
    return { successor, head, second, third, independent };
  }

  it("abandons each write behind it that touches it, and theirs, with no request of their own, and still sends an independent one", async () => {
    const { successor, head, second, third, independent } =
      await chainWithAnIndependentWrite();

    successor.requests.at(0)?.answer({
      ok: false,
      failure: {
        kind: "rejected",
        resolution: {
          kind: "rejected",
          code: "REFUSED",
          reason: "The host refused it",
          retryable: false,
        },
      },
    });

    await sentCount(successor, 2);
    expect(successor.requests.at(1)?.commandId).toBe(independent);
    expect(successor.commandOf(head).state).toBe("rejected");
    expect(successor.commandOf(second).state).toBe("abandoned");
    expect(successor.commandOf(third).state).toBe("abandoned");
    expect(successor.refused).toEqual([]);
  });
});

const HOST_REFUSED: WriteCommandOutcome = {
  ok: false,
  failure: {
    kind: "rejected",
    resolution: {
      kind: "rejected",
      code: "REFUSED",
      reason: "The host refused it",
      retryable: false,
    },
  },
};

const REFUSED_BEFORE_DELIVERY: WriteCommandOutcome = {
  ok: false,
  failure: {
    kind: "queued",
    reason: "TRANSPORT_UNAVAILABLE",
    boundedRetry: false,
    retryAfterMs: null,
  },
};

describe("a replacement of the successor after its worker activated", () => {
  /** The head is on the wire on the second session, with `behind` unsent after it. */
  async function secondSessionWithAHead(
    behind: readonly EpicWriteCommandIntent[],
  ) {
    const source = await openOn(FIRST_EPOCH);
    const second = await openOn(SECOND_EPOCH);
    const third = await openOn("epoch-C");
    const [head, ...rest] = await queuedBehindOneInFlight(source, [
      renameOf("a", "Head"),
      ...behind,
    ]);
    await fence(source, FIRST_EPOCH);
    swap(source, second, "not mounted yet");
    await sentCount(second, 1);
    expect(second.requests.at(0)?.commandId).toBe(head);
    return { second, third, head, rest };
  }

  it("carries an unsent write to the third session, which sends it once, bound to its own authority, and sends nothing of the head again", async () => {
    const { second, third, rest } = await secondSessionWithAHead([
      renameOf("t", "Behind"),
    ]);

    await fence(second, SECOND_EPOCH);
    swap(second, third, "already mounted");
    await sentCount(third, 1);
    await third.worker.settle();

    expect(third.requests.map(({ commandId }) => commandId)).toEqual(rest);
    expect(third.requests.at(0)?.intent).toMatchObject({
      lane: { authorityEpoch: FIRST_EPOCH },
    });
    expect(third.refused).toEqual([]);
    expect(second.requests).toHaveLength(1);
  });

  it("re-proves the write against the third session's pins when a send there is refused before delivery, and sends it again once", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const { second, third, rest } = await secondSessionWithAHead([
        renameOf("t", "Behind"),
      ]);
      await fence(second, SECOND_EPOCH);
      swap(second, third, "already mounted");
      await sentCount(third, 1);

      third.requests.at(0)?.answer({
        ok: false,
        failure: {
          kind: "queued",
          reason: "TRANSPORT_UNAVAILABLE",
          boundedRetry: false,
          retryAfterMs: 100,
        },
      });
      await vi.advanceTimersByTimeAsync(1_000);
      await sentCount(third, 2);

      expect(third.requests.map(({ commandId }) => commandId)).toEqual([
        rest[0],
        rest[0],
      ]);
      expect(second.requests).toHaveLength(1);
      expect(third.refused).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not carry a write that a send on the second session was refused before delivery", async () => {
    const source = await openOn(FIRST_EPOCH);
    const second = await openOn(SECOND_EPOCH);
    const third = await openOn("epoch-C");
    const [attempted] = await queuedBehindOneInFlight(source, [
      renameOf("t", "Attempted"),
    ]);
    await fence(source, FIRST_EPOCH);
    swap(source, second, "not mounted yet");
    await sentCount(second, 1);
    second.requests.at(0)?.answer(REFUSED_BEFORE_DELIVERY);
    await vi.waitFor(() => {
      expect(second.commandOf(attempted)).toMatchObject({
        state: "pending",
        delivery: "queued",
      });
    });
    expect(second.commandOf(attempted).attempts).toBe(1);

    await fence(second, SECOND_EPOCH);
    swap(second, third, "already mounted");
    await third.worker.settle();

    expect(third.requests).toEqual([]);
  });

  it("does not carry a write that went out of its queue to be sent on the second session and was held back by the viewer there", async () => {
    const { second, third, rest } = await secondSessionWithAHead([
      renameOf("t", "Held back"),
    ]);
    const [held] = rest;
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: "someone-else", userName: "S", email: "s@example.com" },
        { userId: "someone-else", username: "s" },
        [],
      );
    second.requests.at(0)?.answer(COMMITTED_AT_SEAM);
    await vi.waitFor(() => {
      expect(second.commandOf(held).attempts).toBeGreaterThan(0);
    });
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: VIEWER, userName: "V", email: "viewer@example.com" },
        { userId: VIEWER, username: "viewer" },
        [],
      );

    await fence(second, SECOND_EPOCH);
    swap(second, third, "already mounted");
    await third.worker.settle();

    expect(third.requests).toEqual([]);
  });

  it("does not carry a write behind one that touches it and ended uncommitted on the second session", async () => {
    const { second, third } = await secondSessionWithAHead([
      renameOf("a", "Behind"),
    ]);
    second.requests.at(0)?.answer(HOST_REFUSED);
    await vi.waitFor(() => {
      expect(second.requests).toHaveLength(1);
    });

    await fence(second, SECOND_EPOCH);
    swap(second, third, "already mounted");
    await third.worker.settle();

    expect(third.requests).toEqual([]);
    expect(second.requests).toHaveLength(1);
  });
});

/** The phases main posted to the worker's adoption, in order. */
function phasesPosted(seam: LaneSeam): unknown[] {
  return seam.adoptions.map((request): unknown =>
    typeof request === "object" && request !== null
      ? Reflect.get(request, "phase")
      : null,
  );
}

describe("the single wait of the successor's store", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** One carried lane write on `q`, whose pin the successor's lane holds back. */
  async function waitingOnQ(writes: readonly EpicWriteCommandIntent[]) {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const source = await openOn(FIRST_EPOCH);
    const successor = await openSuccessorWithoutQ();
    const ids = await queuedBehindOneInFlight(source, writes);
    await fence(source, FIRST_EPOCH);
    swap(source, successor, "not mounted yet");
    await successor.worker.settle();
    return { successor, ids };
  }

  it("activates a prefix holding no lane write at once, with nothing proven and no wait", async () => {
    const { successor } = await waitingOnQ([
      { kind: "update-epic-title", title: "Retitled", updatedAt: 5 },
    ]);

    await vi.waitFor(() => {
      expect(phasesPosted(successor)).toEqual(["prepare", "activate"]);
    });
    expect(successor.adoptions.at(1)).toEqual({
      phase: "activate",
      proven: [],
    });
  });

  it("is held for the full 30 s by a pin that never answers, and posts one activation at the bound", async () => {
    const { successor, ids } = await waitingOnQ([renameOf("q", "Two")]);

    await vi.advanceTimersByTimeAsync(29_999);
    expect(phasesPosted(successor)).toEqual(["prepare"]);
    await vi.advanceTimersByTimeAsync(1);

    await vi.waitFor(() => {
      expect(phasesPosted(successor)).toEqual(["prepare", "activate"]);
    });
    expect(successor.adoptions.at(1)).toEqual({
      phase: "activate",
      proven: [],
    });
    await vi.waitFor(() => {
      expect(successor.commandOf(ids[0] ?? "").state).toBe("abandoned");
    });
  });

  it("is not renewed by the store's or the records' events along the way", async () => {
    const { successor } = await waitingOnQ([renameOf("q", "Two")]);

    await vi.advanceTimersByTimeAsync(29_000);
    successor.records.lane.upsert([entryOf("b", { title: "elsewhere" })]);
    successor.records.settle();
    await vi.advanceTimersByTimeAsync(500);
    successor.records.lane.upsert([entryOf("b", { title: "elsewhere again" })]);
    successor.records.settle();
    await vi.advanceTimersByTimeAsync(500);

    await vi.waitFor(() => {
      expect(phasesPosted(successor)).toEqual(["prepare", "activate"]);
    });
  });

  it("ends early, with one activation, as soon as the only carried write is refuted", async () => {
    const { successor } = await waitingOnQ([renameOf("q", "Two")]);

    successor.records.lane.upsert([entryOf("q", { title: "q", createdAt: 2 })]);
    successor.records.answerPins();

    await vi.waitFor(() => {
      expect(phasesPosted(successor)).toEqual(["prepare", "activate"]);
    });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(phasesPosted(successor)).toEqual(["prepare", "activate"]);
  });

  it("posts one activation naming the proven writes when the bound and a pin answer come together", async () => {
    const { successor, ids } = await waitingOnQ([renameOf("q", "Two")]);

    successor.records.answerPins();
    await vi.advanceTimersByTimeAsync(30_000);

    await vi.waitFor(() => {
      expect(phasesPosted(successor)).toEqual(["prepare", "activate"]);
    });
    expect(successor.adoptions.at(1)).toEqual({
      phase: "activate",
      proven: ids,
    });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(phasesPosted(successor)).toEqual(["prepare", "activate"]);
  });

  it("cancels once, and never activates, when access is lost while it waits", async () => {
    const { successor, ids } = await waitingOnQ([renameOf("q", "Two")]);

    permissionLost(successor.worker, SECOND_EPOCH);
    await successor.worker.settle();
    successor.records.answerPins();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(phasesPosted(successor)).toEqual(["prepare", "cancel"]);
    await vi.waitFor(() => {
      expect(successor.commandOf(ids[0] ?? "").state).toBe("abandoned");
    });
    expect(successor.requests).toEqual([]);
  });
});

describe("a write whose enqueue evidence was incomplete", () => {
  it("is abandoned at the swap even though the successor's pin for its artifact answers", async () => {
    // The first session's lane has no row of `z`, so the write was made with no baseline.
    const source = await openPoolSeam(ROWS, FIRST_EPOCH, VIEWER);
    opened.push(source);
    for (const id of IDS) source.records.pin(id);
    const successor = await openPoolSeam(
      [...ROWS, entryOf("z", { title: "late" })],
      SECOND_EPOCH,
      VIEWER,
    );
    opened.push(successor);
    for (const id of [...IDS, "z"]) successor.records.pin(id);
    const [carried] = await queuedBehindOneInFlight(source, [
      renameOf("z", "New"),
    ]);
    const waiter = source.handle.store.getState().waitForWriteCommand(carried);
    await fence(source, FIRST_EPOCH);

    swap(source, successor, "not mounted yet");

    await expect(waiter).rejects.toBeInstanceOf(
      PoolReplacementAbandonedWriteError,
    );
    await successor.worker.settle();
    expect(successor.requests).toEqual([]);
  });
});

describe("a write behind an earlier one that the replaced session sent", () => {
  /** `sent` goes out on the first session and is unanswered; `later` waits behind it. */
  async function replacedBehind(
    sent: EpicWriteCommandIntent,
    later: EpicWriteCommandIntent,
  ) {
    const source = await openOn(FIRST_EPOCH);
    const successor = await openOn(SECOND_EPOCH);
    await enqueue(source, sent);
    await sentCount(source, 1);
    const carried = await enqueue(source, later);
    const waiter = source.handle.store.getState().waitForWriteCommand(carried);
    await fence(source, FIRST_EPOCH);
    swap(source, successor, "not mounted yet");
    return { source, successor, carried, waiter };
  }

  it.each([
    ["a rename of the same field", renameOf("a", "One"), renameOf("a", "Two")],
    [
      "a move of its own artifact",
      { kind: "reparent-artifact", artifactId: "a", parentId: "q" },
      MOVE_A_UNDER_P,
    ],
  ] satisfies [string, EpicWriteCommandIntent, EpicWriteCommandIntent][])(
    "does not carry it behind %s",
    async (_label, sent, later) => {
      const { successor, waiter } = await replacedBehind(sent, later);

      await expect(waiter).rejects.toBeInstanceOf(
        PoolReplacementAbandonedWriteError,
      );
      expect(successor.requests).toEqual([]);
    },
  );
});

describe("two carried writes of one field", () => {
  async function carriedPair() {
    const source = await openOn(FIRST_EPOCH);
    const successor = await openOn(SECOND_EPOCH);
    const [first, second] = await queuedBehindOneInFlight(source, [
      renameOf("a", "One"),
      renameOf("a", "Two"),
    ]);
    await fence(source, FIRST_EPOCH);
    swap(source, successor, "not mounted yet");
    await sentCount(successor, 1);
    return { successor, first, second };
  }

  it("sends the second only once the first has committed, and proves it against the first's target", async () => {
    const { successor, first, second } = await carriedPair();
    expect(successor.requests.at(0)?.commandId).toBe(first);

    // The pin shows the first write's target before the host's answer reaches the queue.
    successor.records.lane.upsert([entryOf("a", { title: "One" })]);
    successor.records.settle();
    successor.requests.at(0)?.answer(COMMITTED_AT_SEAM);
    await sentCount(successor, 2);

    expect(successor.requests.at(1)?.commandId).toBe(second);
    successor.requests.at(1)?.answer(COMMITTED_AT_SEAM);
    successor.records.lane.upsert([entryOf("a", { title: "Two" })]);
    successor.records.settle();
    await expect(
      successor.handle.store.getState().waitForWriteCommand(second),
    ).resolves.toMatchObject({ state: "committed" });
  });
});

describe("a lane write behind an earlier write of its field that ended on the replaced session", () => {
  /** `first` of `a` is on the wire, an independent write `b` and then `second` of `a` wait behind it. */
  async function fieldWrittenTwice() {
    const source = await openOn(FIRST_EPOCH);
    const successor = await openOn(SECOND_EPOCH);
    const first = await enqueue(source, renameOf("a", "One"));
    await sentCount(source, 1);
    await enqueue(source, renameOf("b", "blocker"));
    const second = await enqueue(source, renameOf("a", "Two"));
    const waiter = source.handle.store.getState().waitForWriteCommand(second);
    void waiter.catch(() => undefined);
    return { source, successor, first, second, waiter };
  }

  it("does not carry it behind one the host refused, though an independent write is on the wire at the fence", async () => {
    const { source, successor, waiter } = await fieldWrittenTwice();

    source.requests.at(0)?.answer(HOST_REFUSED);
    await sentCount(source, 2);
    await fence(source, FIRST_EPOCH);
    swap(source, successor, "not mounted yet");

    await expect(waiter).rejects.toBeInstanceOf(
      PoolReplacementAbandonedWriteError,
    );
    expect(successor.requests).toEqual([]);
    expect(source.requests).toHaveLength(2);
  });

  it("carries it behind one that committed, with that write's target, and the successor proves it there and sends it once", async () => {
    const { source, successor, second } = await fieldWrittenTwice();

    source.records.lane.upsert([entryOf("a", { title: "One" })]);
    source.records.settle();
    source.requests.at(0)?.answer(COMMITTED_AT_SEAM);
    await sentCount(source, 2);
    // The successor's pin shows only the first write's target.
    successor.records.lane.upsert([entryOf("a", { title: "One" })]);
    successor.records.settle();
    await fence(source, FIRST_EPOCH);
    swap(source, successor, "not mounted yet");

    await sentCount(successor, 1);
    expect(successor.requests.at(0)?.commandId).toBe(second);
    expect(successor.refused).toEqual([]);
    expect(successor.adoptions[0]).toMatchObject({
      phase: "prepare",
      commands: [
        {
          command: { commandId: second },
          baseline: { kind: "lane", confirmedTargets: ["One"] },
        },
      ],
    });
  });
});

describe("a reply to a write the fence listed, between the fence and the swap", () => {
  /** `first` of `a` is on the wire and `second` of `a` is queued behind it; the session is then fenced. */
  async function fencedBehindOne() {
    const source = await openOn(FIRST_EPOCH);
    const successor = await openOn(SECOND_EPOCH);
    const first = await enqueue(source, renameOf("a", "One"));
    await sentCount(source, 1);
    const second = await enqueue(source, renameOf("a", "Two"));
    const firstOutcome = source.handle.store
      .getState()
      .waitForWriteCommand(first);
    const secondOutcome = source.handle.store
      .getState()
      .waitForWriteCommand(second);
    void firstOutcome.catch(() => undefined);
    void secondOutcome.catch(() => undefined);
    await fence(source, FIRST_EPOCH);
    return { source, successor, second, firstOutcome, secondOutcome };
  }

  async function listedAs(source: LaneSeam, state: string, commandId: string) {
    await vi.waitFor(() => {
      expect(
        source.handle.store
          .getState()
          .writeCommands.find((command) => command.commandId === commandId)
          ?.state,
      ).toBe(state);
    });
  }

  it("does not carry the write behind one the host refused in between, and leaves the refused write's waiter with the replaced session", async () => {
    const { source, successor, firstOutcome, secondOutcome } =
      await fencedBehindOne();
    const first = source.requests.at(0)?.commandId ?? "";
    source.requests.at(0)?.answer(HOST_REFUSED);
    await listedAs(source, "rejected", first);

    swap(source, successor, "not mounted yet");

    await expect(secondOutcome).rejects.toBeInstanceOf(
      PoolReplacementAbandonedWriteError,
    );
    await expect(firstOutcome).resolves.toMatchObject({ state: "rejected" });
    expect(successor.requests).toEqual([]);
  });

  it("carries the write behind one that committed in between, with its target, and the successor proves it at that target and sends it once", async () => {
    const { source, successor, second, firstOutcome } = await fencedBehindOne();
    const first = source.requests.at(0)?.commandId ?? "";
    source.records.lane.upsert([entryOf("a", { title: "One" })]);
    source.records.settle();
    source.requests.at(0)?.answer(COMMITTED_AT_SEAM);
    await listedAs(source, "committed", first);
    successor.records.lane.upsert([entryOf("a", { title: "One" })]);
    successor.records.settle();

    swap(source, successor, "not mounted yet");

    await sentCount(successor, 1);
    expect(successor.requests.at(0)?.commandId).toBe(second);
    await expect(firstOutcome).resolves.toMatchObject({ state: "committed" });
    expect(successor.refused).toEqual([]);
    expect(successor.adoptions[0]).toMatchObject({
      phase: "prepare",
      commands: [
        {
          command: { commandId: second },
          baseline: { kind: "lane", confirmedTargets: ["One"] },
        },
      ],
    });
  });

  async function dismissed(first: string, source: LaneSeam): Promise<void> {
    source.handle.store.getState().discardWriteCommand(first);
    await vi.waitFor(() => {
      expect(
        source.handle.store
          .getState()
          .writeCommands.some((command) => command.commandId === first),
      ).toBe(false);
    });
  }

  it("does not carry the write behind one the host refused and the person dismissed before the swap", async () => {
    const { source, successor, secondOutcome } = await fencedBehindOne();
    const first = source.requests.at(0)?.commandId ?? "";
    source.requests.at(0)?.answer(HOST_REFUSED);
    await listedAs(source, "rejected", first);
    await dismissed(first, source);

    swap(source, successor, "not mounted yet");

    await expect(secondOutcome).rejects.toBeInstanceOf(
      PoolReplacementAbandonedWriteError,
    );
    expect(successor.requests).toEqual([]);
    expect(
      successor.handle.store
        .getState()
        .writeCommands.filter(({ commandId }) => commandId === first),
    ).toEqual([]);
  });

  it("carries the write behind one that committed and was dismissed before the swap, with its target", async () => {
    const { source, successor, second } = await fencedBehindOne();
    const first = source.requests.at(0)?.commandId ?? "";
    source.records.lane.upsert([entryOf("a", { title: "One" })]);
    source.records.settle();
    source.requests.at(0)?.answer(COMMITTED_AT_SEAM);
    await listedAs(source, "committed", first);
    await dismissed(first, source);
    successor.records.lane.upsert([entryOf("a", { title: "One" })]);
    successor.records.settle();

    swap(source, successor, "not mounted yet");

    await sentCount(successor, 1);
    expect(successor.requests.at(0)?.commandId).toBe(second);
    expect(successor.adoptions[0]).toMatchObject({
      commands: [
        {
          command: { commandId: second },
          baseline: { kind: "lane", confirmedTargets: ["One"] },
        },
      ],
    });
  });

  it("does not carry the write when the reply only arrives after the swap, the first write still being listed sent", async () => {
    const { source, successor, secondOutcome } = await fencedBehindOne();

    swap(source, successor, "not mounted yet");
    source.requests.at(0)?.answer(HOST_REFUSED);

    await expect(secondOutcome).rejects.toBeInstanceOf(
      PoolReplacementAbandonedWriteError,
    );
    expect(successor.requests).toEqual([]);
  });
});

describe("a carried write behind one that committed on the successor and was dismissed there", () => {
  it("is not superseded when the pin shows the committed write's target, and is sent once after the independent write ahead of it", async () => {
    const source = await openOn(FIRST_EPOCH);
    const successor = await openOn(SECOND_EPOCH);
    const [first, independent, behind] = await queuedBehindOneInFlight(source, [
      renameOf("a", "One"),
      renameOf("q", "Independent"),
      renameOf("a", "Two"),
    ]);
    await fence(source, FIRST_EPOCH);
    swap(source, successor, "not mounted yet");
    await sentCount(successor, 1);
    expect(successor.requests.at(0)?.commandId).toBe(first);

    successor.records.lane.upsert([entryOf("a", { title: "One" })]);
    successor.records.settle();
    successor.requests.at(0)?.answer(COMMITTED_AT_SEAM);
    await sentCount(successor, 2);
    expect(successor.requests.at(1)?.commandId).toBe(independent);
    successor.handle.store.getState().discardWriteCommand(first);
    await vi.waitFor(() => {
      expect(
        successor.handle.store
          .getState()
          .writeCommands.some((command) => command.commandId === first),
      ).toBe(false);
    });
    expect(successor.commandOf(behind).state).toBe("pending");

    successor.requests.at(1)?.answer(COMMITTED_AT_SEAM);
    await sentCount(successor, 3);

    expect(successor.requests.at(2)?.commandId).toBe(behind);
    expect(successor.commandOf(behind).state).not.toBe("superseded");
    expect(successor.refused).toEqual([]);
  });
});

describe("a write carried on from a successor behind writes that committed before it, on this session and the one before", () => {
  /**
   * A commits Old -> One and hands Old -> Two to B, which sends it. The person
   * queues an independent write and Old -> Three on B behind it.
   */
  async function carriedTwoOnB() {
    const source = await openOn(FIRST_EPOCH);
    const second = await openOn(SECOND_EPOCH);
    const third = await openOn("epoch-C");
    const one = await enqueue(source, renameOf("a", "One"));
    await sentCount(source, 1);
    await enqueue(source, renameOf("q", "BlockerA"));
    const two = await enqueue(source, renameOf("a", "Two"));
    source.records.lane.upsert([entryOf("a", { title: "One" })]);
    source.records.settle();
    source.requests.at(0)?.answer(COMMITTED_AT_SEAM);
    await listedCommitted(source, one);
    await sentCount(source, 2);
    await fence(source, FIRST_EPOCH);
    swap(source, second, "not mounted yet");
    await sentCount(second, 1);
    expect(second.requests.at(0)?.commandId).toBe(two);
    return { second, third, two };
  }

  /** `carriedTwoOnB`, then the person queues an independent write and Old -> Three on B. */
  async function twoOnTheWireOnB() {
    const { second, third, two } = await carriedTwoOnB();
    const independent = await enqueue(second, renameOf("q", "BlockerB"));
    const threeId = await enqueue(second, renameOf("a", "Three"));
    third.records.lane.upsert([entryOf("a", { title: "One" })]);
    third.records.settle();
    return { second, third, two, independent, three: threeId };
  }

  async function listedCommitted(seam: LaneSeam, commandId: string) {
    await vi.waitFor(() => {
      expect(
        seam.handle.store
          .getState()
          .writeCommands.find((command) => command.commandId === commandId)
          ?.state,
      ).toBe("committed");
    });
  }

  it("passes the values a write made here was confirmed on to the write behind it, though it was sent after they were given", async () => {
    const { second, two } = await carriedTwoOnB();
    const three = await enqueue(second, renameOf("a", "Three"));
    second.records.lane.upsert([entryOf("a", { title: "Two" })]);
    second.records.settle();
    second.requests.at(0)?.answer(COMMITTED_AT_SEAM);
    await listedCommitted(second, two);
    await sentCount(second, 2);
    expect(second.requests.at(1)?.commandId).toBe(three);
    // Queued after the confirmation, behind an independent write, while `three` is on the wire.
    await enqueue(second, renameOf("q", "BlockerB"));
    const four = await enqueue(second, renameOf("a", "Four"));
    second.records.lane.upsert([entryOf("a", { title: "Three" })]);
    second.records.settle();
    second.requests.at(1)?.answer(COMMITTED_AT_SEAM);
    await listedCommitted(second, three);
    await sentCount(second, 3);

    await fence(second, SECOND_EPOCH);

    const exported = second.handle.store
      .getState()
      .poolReplacementWriteEvidence?.find(
        ({ command }) => command.commandId === four,
      );
    expect(exported).toMatchObject({ dispatch: "not-sent" });
    expect(exported?.baseline).toMatchObject({ kind: "lane" });
    expect(
      exported?.baseline?.kind === "lane"
        ? exported.baseline.confirmedTargets
        : [],
    ).toEqual(expect.arrayContaining(["One", "Two", "Three"]));
  });

  it("exports the sent write's confirmed value at the fence, so its commit can pass it on", async () => {
    const { second, two } = await twoOnTheWireOnB();

    await fence(second, SECOND_EPOCH);

    expect(
      second.handle.store
        .getState()
        .poolReplacementWriteEvidence?.find(
          ({ command }) => command.commandId === two,
        ),
    ).toMatchObject({ dispatch: "sent-or-possibly-sent", confirmed: ["One"] });
  });

  it("carries the third write with both earlier targets when the second committed before the fence, and the next session proves it at the first", async () => {
    const { second, third, two, independent, three } = await twoOnTheWireOnB();
    second.records.lane.upsert([entryOf("a", { title: "Two" })]);
    second.records.settle();
    second.requests.at(0)?.answer(COMMITTED_AT_SEAM);
    await listedCommitted(second, two);
    await sentCount(second, 2);
    expect(second.requests.at(1)?.commandId).toBe(independent);
    await fence(second, SECOND_EPOCH);

    swap(second, third, "already mounted");

    await sentCount(third, 1);
    expect(third.requests.at(0)?.commandId).toBe(three);
    expect(third.refused).toEqual([]);
    expect(third.adoptions[0]).toMatchObject({
      phase: "prepare",
      commands: [
        {
          command: { commandId: three },
          baseline: { kind: "lane", confirmedTargets: ["One", "Two"] },
        },
      ],
    });
  });

  it("carries the third write with both earlier targets when the second commits between the fence and the swap", async () => {
    const { second, third, two, independent, three } = await twoOnTheWireOnB();
    await fence(second, SECOND_EPOCH);
    second.records.lane.upsert([entryOf("a", { title: "Two" })]);
    second.records.settle();
    second.requests.at(0)?.answer(COMMITTED_AT_SEAM);
    await listedCommitted(second, two);

    swap(second, third, "already mounted");

    await sentCount(third, 1);
    expect(third.requests.at(0)?.commandId).toBe(independent);
    third.requests.at(0)?.answer(COMMITTED_AT_SEAM);
    await sentCount(third, 2);
    expect(third.requests.at(1)?.commandId).toBe(three);
    expect(third.adoptions[0]).toMatchObject({
      commands: [
        { command: { commandId: independent } },
        {
          command: { commandId: three },
          baseline: { kind: "lane", confirmedTargets: ["One", "Two"] },
        },
      ],
    });
  });
});

describe("a write made on the successor behind a carried one that committed and was dismissed", () => {
  it.each([
    ["dismissed before the independent write is answered", true],
    ["still listed", false],
  ])(
    "is not superseded while the pin shows the carried write's confirmed value, and keeps its own authority (%s)",
    async (_label, dismissed) => {
      const source = await openOn(FIRST_EPOCH);
      const successor = await openOn(SECOND_EPOCH);
      const one = await enqueue(source, renameOf("a", "One"));
      await sentCount(source, 1);
      await enqueue(source, renameOf("q", "BlockerA"));
      const two = await enqueue(source, renameOf("a", "Two"));
      source.records.lane.upsert([entryOf("a", { title: "One" })]);
      source.records.settle();
      source.requests.at(0)?.answer(COMMITTED_AT_SEAM);
      await vi.waitFor(() => {
        expect(
          source.handle.store
            .getState()
            .writeCommands.find((command) => command.commandId === one)?.state,
        ).toBe("committed");
      });
      await sentCount(source, 2);
      await fence(source, FIRST_EPOCH);
      swap(source, successor, "not mounted yet");
      await sentCount(successor, 1);
      expect(successor.requests.at(0)?.commandId).toBe(two);
      const independent = await enqueue(successor, renameOf("q", "BlockerB"));
      const three = await enqueue(successor, renameOf("a", "Three"));

      successor.records.lane.upsert([entryOf("a", { title: "One" })]);
      successor.records.settle();
      successor.requests.at(0)?.answer(COMMITTED_AT_SEAM);
      await vi.waitFor(() => {
        expect(
          successor.handle.store
            .getState()
            .writeCommands.find((command) => command.commandId === two)?.state,
        ).toBe("committed");
      });
      await sentCount(successor, 2);
      expect(successor.requests.at(1)?.commandId).toBe(independent);
      if (dismissed) {
        successor.handle.store.getState().discardWriteCommand(two);
        await vi.waitFor(() => {
          expect(
            successor.handle.store
              .getState()
              .writeCommands.some((command) => command.commandId === two),
          ).toBe(false);
        });
      }
      expect(successor.commandOf(three).state).toBe("pending");

      successor.requests.at(1)?.answer(COMMITTED_AT_SEAM);
      await sentCount(successor, 3);

      expect(successor.requests.at(2)?.commandId).toBe(three);
      expect(successor.requests.at(2)?.intent).toMatchObject({
        lane: { authorityEpoch: SECOND_EPOCH },
      });
      expect(successor.commandOf(three).state).not.toBe("superseded");
      expect(successor.refused).toEqual([]);
    },
  );
});

describe("a lane write carried on to a third session behind one that committed on the second", () => {
  it("carries the first write's target with it, and the third proves the write there and sends it once", async () => {
    const source = await openOn(FIRST_EPOCH);
    const second = await openOn(SECOND_EPOCH);
    const third = await openOn("epoch-C");
    const [first, independent, behind] = await queuedBehindOneInFlight(source, [
      renameOf("a", "One"),
      renameOf("q", "Independent"),
      renameOf("a", "Two"),
    ]);
    await fence(source, FIRST_EPOCH);
    swap(source, second, "not mounted yet");
    await sentCount(second, 1);
    expect(second.requests.at(0)?.commandId).toBe(first);

    // The first write commits; the independent one is then on the wire and holds the queue.
    second.records.lane.upsert([entryOf("a", { title: "One" })]);
    second.records.settle();
    second.requests.at(0)?.answer(COMMITTED_AT_SEAM);
    await sentCount(second, 2);
    expect(second.requests.at(1)?.commandId).toBe(independent);
    third.records.lane.upsert([entryOf("a", { title: "One" })]);
    third.records.settle();
    await fence(second, SECOND_EPOCH);
    swap(second, third, "already mounted");

    await sentCount(third, 1);
    await third.worker.settle();
    expect(third.requests.map(({ commandId }) => commandId)).toEqual([behind]);
    expect(third.refused).toEqual([]);
    expect(second.requests).toHaveLength(2);
    expect(third.adoptions[0]).toMatchObject({
      phase: "prepare",
      commands: [
        {
          command: { commandId: behind },
          baseline: { kind: "lane", confirmedTargets: ["One"] },
        },
      ],
    });
  });
});

describe("a carried lane write the worker abandons while it prepares", () => {
  it("draws nothing for it, holds no pin for it, sends nothing, and settles its waiter once", async () => {
    const source = await openOn(FIRST_EPOCH);
    const successor = await openOn(SECOND_EPOCH);
    const [carried] = await queuedBehindOneInFlight(source, [
      renameOf("a", "New"),
    ]);
    const settlements: unknown[] = [];
    void source.handle.store
      .getState()
      .waitForWriteCommand(carried)
      .then(
        (value) => settlements.push(value),
        (reason: unknown) => settlements.push(reason),
      );
    await fence(source, FIRST_EPOCH);
    // The successor's records lag: its worker has no record mode when main posts prepare.
    successor.worker.latest(RECORDS).emitStatus("reconnecting", null);
    await successor.worker.settle();
    const holds = vi.spyOn(successor.records.port, "hold");

    swap(source, successor, "not mounted yet");

    await vi.waitFor(() => {
      expect(successor.commandOf(carried).state).toBe("abandoned");
    });
    await successor.worker.settle();
    expect(holds).not.toHaveBeenCalled();
    expect(successor.requests).toEqual([]);
    expect(successor.refused).toEqual([]);
    await vi.waitFor(() => {
      expect(settlements).toHaveLength(1);
    });
    expect(settlements[0]).toBeInstanceOf(PoolReplacementAbandonedWriteError);
    holds.mockRestore();
  });
});

describe("a carried move that depends on a refuted one while the successor's pin of its artifact is unanswered", () => {
  it("ends the wait at once with nothing proven, sends the state-1 write behind them, and abandons both moves", async () => {
    const source = await openOn(FIRST_EPOCH);
    const successor = await openPoolSeam(ROWS, SECOND_EPOCH, VIEWER);
    opened.push(successor);
    for (const id of ["b", "p", "q", "t"]) successor.records.pin(id);
    const [underP, underQ, title] = await queuedBehindOneInFlight(source, [
      MOVE_A_UNDER_P,
      { kind: "reparent-artifact", artifactId: "a", parentId: "q" },
      { kind: "update-epic-title", title: "Retitled", updatedAt: 5 },
    ]);
    const outcomes = [underP, underQ].map((commandId) => {
      const outcome = source.handle.store
        .getState()
        .waitForWriteCommand(commandId);
      void outcome.catch(() => undefined);
      return outcome;
    });
    await fence(source, FIRST_EPOCH);
    successor.records.lane.remove([markerOf("p")]);
    successor.records.settle();
    successor.records.lane.mode = "queued";
    swap(source, successor, "not mounted yet");

    await vi.waitFor(() => {
      expect(phasesPosted(successor)).toEqual(["prepare", "activate"]);
    });
    expect(successor.adoptions.at(1)).toMatchObject({ proven: [] });
    await sentCount(successor, 1);
    expect(successor.requests.at(0)?.commandId).toBe(title);
    expect(successor.commandOf(underP).state).toBe("abandoned");
    expect(successor.commandOf(underQ).state).toBe("abandoned");
    for (const outcome of outcomes) {
      await expect(outcome).rejects.toBeInstanceOf(
        PoolReplacementAbandonedWriteError,
      );
    }
  });
});

describe("a carried move refuted while another pin of the successor is unanswered", () => {
  it("ends the wait at once, and sends the state-1 write behind it without waiting the 30 s", async () => {
    const source = await openOn(FIRST_EPOCH);
    // The successor's pins answer for every artifact but `a`, which it is not yet reading.
    const successor = await openPoolSeam(ROWS, SECOND_EPOCH, VIEWER);
    opened.push(successor);
    for (const id of ["b", "p", "q", "t"]) successor.records.pin(id);
    const [move, title] = await queuedBehindOneInFlight(source, [
      MOVE_A_UNDER_P,
      { kind: "update-epic-title", title: "Retitled", updatedAt: 5 },
    ]);
    const moveOutcome = source.handle.store
      .getState()
      .waitForWriteCommand(move);
    void moveOutcome.catch(() => undefined);
    await fence(source, FIRST_EPOCH);
    // A link of the destination path is gone, and the pin of `a` will have no answer.
    successor.records.lane.remove([markerOf("p")]);
    successor.records.settle();
    successor.records.lane.mode = "queued";
    swap(source, successor, "not mounted yet");
    await vi.waitFor(() => {
      expect(phasesPosted(successor)).toEqual(["prepare"]);
    });

    await vi.waitFor(() => {
      expect(phasesPosted(successor)).toEqual(["prepare", "activate"]);
    });
    await sentCount(successor, 1);
    expect(successor.requests.at(0)?.commandId).toBe(title);
    expect(successor.commandOf(move).state).toBe("abandoned");
    await expect(moveOutcome).rejects.toBeInstanceOf(
      PoolReplacementAbandonedWriteError,
    );
  });
});

describe("a replacement onto a computer", () => {
  it("carries no lane write: the computer's session is handed nothing and sends nothing", async () => {
    const source = await openOn(FIRST_EPOCH);
    const computer = await openLaneSeam(ROWS);
    opened.push(computer);
    for (const id of IDS) computer.records.pin(id);
    await queuedBehindOneInFlight(source, [renameOf("a", "New")]);
    await fence(source, FIRST_EPOCH);

    swap(source, computer, "not mounted yet");
    await computer.worker.settle();

    expect(
      computer.handle.store.getState().pendingPoolReplacementAdoptions(),
    ).toEqual([]);
    expect(computer.requests).toEqual([]);
    expect(computer.enqueued).toEqual([]);
  });
});
