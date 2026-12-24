/**
 * The computer that serves an open document stops, and another computer takes
 * over. The document, with what was typed last, stays on the screen until the
 * other computer's copy holds it. Only a deletion or lost access ends that.
 */
import { act, waitFor } from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { artifactSubscribeServerFrameSchemaV15 } from "@traycer/protocol/host/epic/artifact-subscribe";
import { epicStateSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/state-subscribe";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  captureTimeouts,
  type CapturedTimeouts,
} from "@/lib/registries/test-support/captured-timeouts";
import {
  edits,
  openReleaseRig,
  prepareHeldBodyReleaseWorld,
  refuseBodyLane,
  type ReleaseRig,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import { assertPoolTaskLanes } from "@/lib/registries/test-support/epic-session-pool-test-support";
import { SESSION_RECORDS_WAIT_MS } from "@/stores/epics/open-epic/runtime/session-records";

let reset: (() => void) | null = null;
let timeouts: CapturedTimeouts | null = null;
beforeEach(() => {
  reset = prepareHeldBodyReleaseWorld();
});
afterEach(() => {
  vi.useRealTimers();
  timeouts?.restore();
  timeouts = null;
  reset?.();
  reset = null;
});

const BEFORE = ["alpha zwei one"];
const TYPED = ["alpha zwei one Zug"];
/** How long a computer that stops may take to save. */
const LAST_SAVE_MS = 3_000;

function ownLane(rig: ReleaseRig) {
  const lane = rig.transportSpy.sessions[0]?.bodyLanes.at(-1);
  if (lane === undefined) throw new Error("expected the computer's lane");
  return lane;
}

/** The computer closed its documents and does not say that it is for good. */
function documentClosesForNow(rig: ReleaseRig): void {
  const lane = ownLane(rig);
  const frame = artifactSubscribeServerFrameSchemaV15.parse({
    kind: "unavailable",
    hasBinaryPayload: false,
    authorityEpoch: lane.authorityEpoch,
    artifactId: lane.artifactId,
    code: "bodyUnavailable",
    reason: "artifact-body-unavailable",
    terminal: false,
  });
  if (frame.kind !== "unavailable") throw new Error("expected unavailable");
  act(() => lane.callbacks.onUnavailable(frame));
}

/** What the window is told by the computer that stops. */
const stops = {
  "it closes the document for now": documentClosesForNow,
  "it closes the document for now, then drops": (rig: ReleaseRig) => {
    documentClosesForNow(rig);
    rig.sameComputerAway();
  },
  "its connection drops": (rig: ReleaseRig) => rig.sameComputerAway(),
  "its connection closes": (rig: ReleaseRig) =>
    act(() =>
      ownLane(rig).callbacks.onConnectionStatus("closed", null, null, null),
    ),
} as const;

/** A refusal for good. What was typed and not saved stays on the screen even then. */
const refusals = {
  "it refuses the document": (rig: ReleaseRig) => refuseBodyLane(ownLane(rig)),
  "it drops, then refuses": (rig: ReleaseRig) => {
    rig.sameComputerAway();
    refuseBodyLane(ownLane(rig));
  },
} as const;

interface Opened {
  readonly rig: ReleaseRig;
  /** Everything the window showed since the last key, in order. */
  readonly seen: readonly string[];
  readonly stopLooking: () => void;
  /** Answers of the other computer about what arrived, not given yet. */
  readonly answers: (() => void)[];
}

async function openAndType(
  name: string,
  typed: "sent" | "not sent" | "nothing",
): Promise<Opened> {
  const answers: (() => void)[] = [];
  const rig = await openReleaseRig({
    name: `stays-${name}`.replaceAll(/[ ,]+/g, "-"),
    paragraphs: BEFORE,
    minors: { pool: 7, computer: 7 },
    staysOnComputer: true,
    deliverSessionRecords: (deliver) => answers.push(deliver),
  });
  rig.serversRecordWhatArrived("answered");
  if (typed !== "nothing") rig.typeWithoutSending(edits.append(0, "Zug"));
  if (typed === "sent") await rig.send();
  const seen: string[] = [];
  const look = () => {
    const shown = rig.snapshot().shown?.join("\n") ?? "no document";
    if (seen.at(-1) !== shown) seen.push(shown);
  };
  look();
  const looking = setInterval(look, 1);
  const stopLooking = () => {
    clearInterval(looking);
    look();
  };
  onTestFinished(() => clearInterval(looking));
  return { rig, seen, stopLooking, answers };
}

async function answerAll({ rig, answers }: Opened): Promise<void> {
  await waitFor(async () => {
    await act(async () => {
      for (const deliver of answers.splice(0)) deliver();
      await Promise.resolve();
    });
    await rig.drive();
    expect(rig.computerSaved()).toEqual(TYPED);
  });
}

describe("an edit the stopping computer has not answered", () => {
  it.each(
    Object.entries({ ...stops, ...refusals }).flatMap(([how, stop]) =>
      (["sent", "not sent"] as const).flatMap((typed) =>
        (["before", "after"] as const).map((when) => ({
          how,
          stop,
          typed,
          when,
        })),
      ),
    ),
  )(
    "stays on the screen: $how, $typed, $when the other computer is chosen",
    async ({ how, stop, typed, when }) => {
      const opened = await openAndType(`${how}-${typed}-${when}`, typed);
      const { rig, seen, answers } = opened;
      if (when === "before") {
        stop(rig);
        await rig.send();
      }
      const moved = rig.otherComputerSeeds({
        paragraphs: BEFORE,
        position: 72,
      });
      if (when === "after") stop(rig);
      await moved;
      await waitFor(() => expect(answers.length).toBeGreaterThan(0));
      await answerAll(opened);
      opened.stopLooking();
      expect(seen).toEqual(TYPED);
    },
    15_000,
  );

  it("stays on the screen, and is placed after a minute, when the other computer never says what arrived", async () => {
    const opened = await openAndType("no-answer", "sent");
    const { rig, seen, answers } = opened;
    timeouts = captureTimeouts([SESSION_RECORDS_WAIT_MS], "open-epic/");
    rig.sameComputerAway();
    await rig.otherComputerSeeds({ paragraphs: BEFORE, position: 72 });
    await waitFor(() => expect(answers.length).toBeGreaterThan(0));
    await rig.drive();
    expect(rig.computerSaved()).toEqual(BEFORE);
    expect(rig.snapshot().shown).toEqual(TYPED);

    expect(timeouts.fire(SESSION_RECORDS_WAIT_MS)).toBeGreaterThan(0);
    await waitFor(async () => {
      await rig.drive();
      expect(rig.computerSaved()).toEqual(TYPED);
    });
    opened.stopLooking();
    expect(seen).toEqual(TYPED);
    expect(rig.snapshot()).toMatchObject({ held: null, unsynced: false });
  }, 15_000);
});

it.each(Object.entries(stops))(
  "a document with nothing unsaved stays while the computer uses up its last save: %s",
  async (how, stop) => {
    const { rig, seen, stopLooking } = await openAndType(
      `last-save-${how}`,
      "nothing",
    );
    vi.useFakeTimers();
    try {
      stop(rig);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(LAST_SAVE_MS + 1);
      });
      expect(rig.snapshot().shown).toEqual(BEFORE);
    } finally {
      vi.useRealTimers();
    }
    await rig.otherComputerSeeds({ paragraphs: BEFORE, position: 72 });
    await rig.drive();
    stopLooking();
    expect(seen).toEqual(BEFORE);
    expect(rig.snapshot()).toMatchObject({ held: null, unsynced: false });
  },
  15_000,
);

it("a document with nothing unsaved goes at once when the computer refuses it for good", async () => {
  const { rig, seen, stopLooking } = await openAndType("refused", "nothing");
  refuseBodyLane(ownLane(rig));
  await rig.drive();
  stopLooking();
  expect(seen).toEqual([...BEFORE, "no document"]);
}, 15_000);

describe("the other computer has not sent the document yet", () => {
  /** What the window may do with the document it still shows. */
  const writer = (rig: ReleaseRig) => {
    const held = __getOpenEpicRegistryForTests().heldArtifactBody(
      `epic-${rig.artifactId.slice("spec-".length)}`,
      rig.artifactId,
    );
    return held?.source.store.getState().displayedWriterByArtifactId[
      rig.artifactId
    ];
  };

  it("the person types on in the document they see, and nothing is lost", async () => {
    const opened = await openAndType("no-document", "sent");
    const { rig, seen, answers } = opened;
    rig.sameComputerAway();
    await rig.otherComputerSeeds({
      paragraphs: BEFORE,
      position: 72,
      beforeSeed: (context) => {
        expect(rig.snapshot()).toMatchObject({ shown: TYPED, held: "host-a" });
        expect(writer(rig)).toBe("writable");
        rig.typeWithoutSending(edits.append(0, "mehr"));
        return Promise.resolve(context);
      },
    });
    const both = `${TYPED[0]} mehr`;
    await waitFor(async () => {
      await act(async () => {
        for (const deliver of answers.splice(0)) deliver();
        await Promise.resolve();
      });
      await rig.drive();
      expect(rig.computerSaved()).toEqual([both]);
    });
    opened.stopLooking();
    expect(seen).toEqual([...TYPED, both]);
  }, 15_000);

  it("lost access ends it at once", async () => {
    const { rig } = await openAndType("access", "sent");
    rig.sameComputerAway();
    await rig.otherComputerSeeds({
      paragraphs: BEFORE,
      position: 72,
      beforeSeed: async (context) => {
        expect(writer(rig)).toBe("writable");
        await rig.computerRevokesAccess();
        expect(writer(rig) ?? "gone").not.toBe("writable");
        return context;
      },
    });
  }, 15_000);

  it("a deletion ends it at once", async () => {
    const { rig } = await openAndType("deleted", "sent");
    rig.sameComputerAway();
    await rig.otherComputerSeeds({
      paragraphs: BEFORE,
      position: 72,
      beforeSeed: async (context) => {
        expect(writer(rig)).toBe("writable");
        const session = rig.transportSpy.sessions.at(-1);
        assertPoolTaskLanes(session, "expected the other computer's lanes");
        const frame = epicStateSubscribeServerFrameSchemaV11.parse({
          kind: "snapshot",
          hasBinaryPayload: false,
          basis: "cold",
          authorityEpoch: context.lane.authorityEpoch,
          position: 1,
          reconciledWithCloud: false,
          epicMeta: {
            revision: 0,
            meta: { title: "Release task", updatedAt: 1000 },
          },
          artifactRecords: [],
          deletedArtifacts: [
            {
              kind: "spec",
              id: rig.artifactId,
              title: "Synthetic artifact",
              deletedAt: "2026-12-01T00:00:00.000Z",
              revision: 2,
            },
          ],
          commentThreads: [],
        });
        if (frame.kind !== "snapshot") throw new Error("expected a snapshot");
        await act(async () => {
          session.state.onSnapshot(frame);
          await Promise.all(
            rig.transportSpy.workers.map((worker) => worker.flush()),
          );
        });
        expect(writer(rig) ?? "gone").not.toBe("writable");
        return context;
      },
    });
  }, 15_000);
});
