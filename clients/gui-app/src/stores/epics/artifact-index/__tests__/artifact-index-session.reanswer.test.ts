/**
 * `reanswerPin`: the session asks the lane to answer a pin again, once, at
 * the grade the id holds on the wire.
 */
import { afterEach, describe, expect, it } from "vitest";
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import {
  entryOf,
  indexStreamClientFactory,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { createArtifactIndexSession } from "../artifact-index-stream-session";
import type { ArtifactIndexSession } from "../artifact-index-session";
import { indexPinOf } from "../artifact-index-store";

const PINNED = "artifact-pinned";
const NEVER_PINNED = "artifact-never-pinned";

interface Rig {
  readonly lane: FakeEpicIndexLane;
  readonly session: ArtifactIndexSession;
  /** Runs the coverage work the session scheduled, until none is left. */
  settle(): void;
}

const openedSessions: ArtifactIndexSession[] = [];

function openRig(): Rig {
  const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
  lane.upsert([entryOf(PINNED, { kind: "spec" })]);
  const tasks: (() => void)[] = [];
  const session = createArtifactIndexSession({
    epicId: "epic-reanswer",
    streamClientFactory: indexStreamClientFactory(lane),
    schedule: (task) => tasks.push(task),
    now: () => 0,
  });
  openedSessions.push(session);
  return {
    lane,
    session,
    settle: () => {
      for (let task = tasks.shift(); task !== undefined; task = tasks.shift()) {
        task();
      }
    },
  };
}

/** The `pin` frames the lane's session was sent for the id, each with the grade it named. */
function pinGradesFor(rig: Rig, artifactId: string): string[] {
  return rig.lane.session.sentFrames.flatMap((frame) =>
    frame.kind === "pin"
      ? frame.pins
          .filter((pin) => pin.artifactId === artifactId)
          .map((pin) => pin.grade)
      : [],
  );
}

afterEach(() => {
  for (const session of openedSessions.splice(0)) session.dispose();
});

describe("ArtifactIndexSession.reanswerPin", () => {
  it("sends one pin for the id, at the grade it holds on the wire, on the next flush", () => {
    const rig = openRig();
    rig.session.acquirePin(PINNED, "content");
    rig.settle();
    expect(pinGradesFor(rig, PINNED)).toEqual(["content"]);

    rig.session.reanswerPin(PINNED);
    expect(pinGradesFor(rig, PINNED), "nothing before the flush").toEqual([
      "content",
    ]);
    rig.settle();

    expect(pinGradesFor(rig, PINNED)).toEqual(["content", "content"]);
  });

  it("asks once however often it is called before the flush", () => {
    const rig = openRig();
    rig.session.acquirePin(PINNED, "row");
    rig.settle();

    rig.session.reanswerPin(PINNED);
    rig.session.reanswerPin(PINNED);
    rig.settle();

    expect(pinGradesFor(rig, PINNED)).toEqual(["row", "row"]);
  });

  it("shares the recovery request with a reader that re-asks before the fresh answer arrives", () => {
    const rig = openRig();
    rig.session.acquirePin(PINNED, "row");
    rig.settle();
    expect(rig.session.pinAnswerConfirmed(PINNED)).toBe(true);

    rig.lane.mode = "queued";
    rig.lane.setIndexConfirmed(false);
    rig.lane.setIndexConfirmed(true);
    rig.settle();
    expect(pinGradesFor(rig, PINNED)).toEqual(["row", "row"]);
    expect(rig.session.pinAnswerConfirmed(PINNED)).toBe(false);

    rig.session.reanswerPin(PINNED);
    rig.settle();

    expect(pinGradesFor(rig, PINNED)).toEqual(["row", "row"]);
    rig.lane.flush();
    expect(rig.session.pinAnswerConfirmed(PINNED)).toBe(true);
  });

  it("asks only once for a retained pin when a replacement subscription declares it", () => {
    const rig = openRig();
    rig.session.acquirePin(PINNED, "row");
    rig.settle();
    expect(rig.session.pinAnswerConfirmed(PINNED)).toBe(true);

    rig.lane.mode = "queued";
    rig.lane.session.drop();
    rig.lane.session.connect();
    rig.settle();

    expect(pinGradesFor(rig, PINNED)).toEqual(["row", "row"]);
    expect(rig.session.pinAnswerConfirmed(PINNED)).toBe(false);
    rig.lane.flush();
    expect(rig.session.pinAnswerConfirmed(PINNED)).toBe(true);
  });

  /** A confirmed pin, the task's selection held, and a replacement subscription. */
  function replacedDuringSelectionHold(mode: "sync" | "queued"): Rig {
    const rig = openRig();
    rig.session.acquirePin(PINNED, "row");
    rig.settle();
    expect(rig.session.pinAnswerConfirmed(PINNED)).toBe(true);

    rig.session.setTaskSelectionHeld(true);
    rig.lane.mode = mode;
    rig.lane.session.drop();
    rig.lane.session.connect();
    rig.settle();
    expect(pinGradesFor(rig, PINNED)).toEqual(["row", "row"]);
    return rig;
  }

  it("asks only once on a subscription that replaced one during a selection hold and has not answered", () => {
    const rig = replacedDuringSelectionHold("queued");

    rig.session.setTaskSelectionHeld(false);
    rig.settle();

    expect(pinGradesFor(rig, PINNED)).toEqual(["row", "row"]);
    expect(rig.session.pinAnswerConfirmed(PINNED)).toBe(false);
    rig.lane.flush();
    expect(rig.session.pinAnswerConfirmed(PINNED)).toBe(true);
  });

  it("re-asks after selection returns when a replacement declared under false standing", () => {
    const rig = openRig();
    rig.session.acquirePin(PINNED, "row");
    rig.settle();
    expect(rig.session.pinAnswerConfirmed(PINNED)).toBe(true);

    rig.session.setTaskSelectionHeld(true);
    rig.lane.mode = "queued";
    rig.lane.session.drop();
    rig.lane.setIndexConfirmed(false);
    rig.lane.session.connect();
    rig.settle();
    expect(pinGradesFor(rig, PINNED)).toEqual(["row", "row"]);
    expect(
      rig.lane.session.queued.filter(({ kind }) => kind === "pin"),
    ).toHaveLength(1);

    rig.lane.setIndexConfirmed(true);
    rig.settle();
    expect(pinGradesFor(rig, PINNED)).toEqual(["row", "row"]);
    expect(rig.session.pinAnswerConfirmed(PINNED)).toBe(false);

    rig.session.setTaskSelectionHeld(false);
    rig.settle();
    expect(pinGradesFor(rig, PINNED)).toEqual(["row", "row", "row"]);
    expect(
      rig.lane.session.queued.filter(({ kind }) => kind === "pin"),
    ).toHaveLength(2);
    expect(rig.session.pinAnswerConfirmed(PINNED)).toBe(false);
    const oldAsk = rig.lane.session.queued.shift();
    if (oldAsk?.kind !== "pin")
      throw new Error("expected the false-standing pin");
    rig.lane.answer(rig.lane.session, oldAsk);
    expect(rig.session.pinAnswerConfirmed(PINNED)).toBe(false);
    rig.lane.flush();
    expect(rig.session.pinAnswerConfirmed(PINNED)).toBe(true);
  });

  it("asks again where the replacement subscription answered while the selection was held", () => {
    const rig = replacedDuringSelectionHold("sync");
    expect(rig.session.pinAnswerConfirmed(PINNED)).toBe(false);

    rig.session.setTaskSelectionHeld(false);
    rig.settle();

    expect(pinGradesFor(rig, PINNED)).toEqual(["row", "row", "row"]);
    expect(rig.session.pinAnswerConfirmed(PINNED)).toBe(true);
  });

  it("sends nothing for an id that is not on the wire", () => {
    const rig = openRig();

    rig.session.reanswerPin(NEVER_PINNED);
    rig.settle();

    expect(pinGradesFor(rig, NEVER_PINNED)).toEqual([]);
  });

  it("sends nothing for an id whose pin was released and whose unpin flushed", () => {
    const rig = openRig();
    const release = rig.session.acquirePin(PINNED, "row");
    rig.settle();
    release();
    rig.settle();

    rig.session.reanswerPin(PINNED);
    rig.settle();

    expect(pinGradesFor(rig, PINNED)).toEqual(["row"]);
  });
});

describe("a held pin's ancestor chain", () => {
  function planAt(relativePath: string) {
    const parent = entryOf("plan-two", { relativePath });
    return {
      ...parent,
      artifact: { ...parent.artifact, folderName: "plan-2" },
    };
  }

  function chainOfPin(rig: Rig, id: string): readonly object[] {
    const answer = indexPinOf(rig.session.store.getState(), id)?.answer;
    if (answer?.state !== "live") throw new Error("the pin is not live");
    return answer.row.ancestors;
  }

  it("holds the new relativePath of an ancestor after only its leaf changed", () => {
    const rig = openRig();
    rig.lane.upsert([
      planAt("docs/plan"),
      entryOf("kid", { parentId: "plan-two" }),
    ]);
    rig.session.acquirePin("kid", "row");
    rig.settle();
    const folderSteps = chainOfPin(rig, "kid").slice(0, 1);
    expect(folderSteps).toEqual([
      { step: "folder", path: "docs", name: "docs" },
    ]);

    rig.lane.upsert([planAt("docs/plan-b")]);
    rig.settle();

    expect(chainOfPin(rig, "kid")).toEqual([
      ...folderSteps,
      {
        step: "artifact",
        id: "plan-two",
        kind: "spec",
        title: "plan-two",
        folderName: "plan-2",
        relativePath: "docs/plan-b",
      },
    ]);
  });
});
