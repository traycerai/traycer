/**
 * A window takes the new copy without stopping its editor, so a key can land at
 * any moment of the move. It is then in more than one capture of the outgoing
 * body, and still belongs on the computer once, in its own line.
 *
 * A moment is a number of microtasks after the copy that proves the move was
 * handed to the worker. The numbers only spread the keys over the move: the
 * expected end is the same at each of them.
 */
import { afterEach, beforeEach, expect, it } from "vitest";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import {
  edits,
  openReleaseRig,
  prepareHeldBodyReleaseWorld,
  type BodyEdit,
  type ReleaseRig,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import { assertTestFixture } from "@/lib/registries/test-support/epic-session-pool-test-support";
import {
  isMainToWorkerFrame,
  isWorkerToMainFrame,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { BridgeMessageEventLike } from "@traycer-clients/shared/replica-runtime/worker/bridge-transports";

const LINE = "published words vn2a vn2b";

const LATE_KEYS: readonly {
  readonly label: string;
  readonly edit: BodyEdit;
  readonly line: string;
}[] = [
  {
    label: "a word",
    edit: edits.append(0, "vn2d"),
    line: `${LINE} vn2c vn2d vn2e`,
  },
  {
    label: "a correction",
    edit: edits.replace(0, "vn2c", "vn2x"),
    line: `${LINE} vn2x vn2e`,
  },
  { label: "a deletion", edit: edits.remove(0, "vn2c"), line: `${LINE} vn2e` },
];
const MOMENTS = [30, 42, 45, 60, 80, 120];

let restoreWorld: (() => void) | null = null;

beforeEach(() => {
  restoreWorld = prepareHeldBodyReleaseWorld();
});

afterEach(() => {
  restoreWorld?.();
  restoreWorld = null;
});

async function passMicrotasks(count: number): Promise<void> {
  for (let passed = 0; passed < count; passed += 1) await Promise.resolve();
}

/** The window is held on the pool, which confirmed `vn2b`; `vn2c` is unsent. */
async function holdUnsentWord(
  name: string,
  beforeComputerOpens: () => void,
): Promise<{
  readonly rig: ReleaseRig;
  readonly isOutgoingBound: () => boolean;
  readonly typeInOutgoing: (edit: BodyEdit) => void;
}> {
  const rig = await openReleaseRig({
    name,
    paragraphs: ["published words"],
    staysOnComputer: false,
    minors: { pool: 5, computer: 5 },
  });
  rig.otherWindowTypesOnPool("vn2a");
  await rig.type(edits.append(0, "vn2b"));
  await rig.poolAnswers(72, undefined);
  await rig.poolLeaves();
  beforeComputerOpens();
  await rig.computerSeeds({
    paragraphs: ["published words vn2a"],
    position: 71,
  });
  await rig.type(edits.append(0, "vn2c"));
  const outgoing = __getOpenEpicRegistryForTests().heldArtifactBody(
    `epic-${name}`,
    rig.artifactId,
  )?.source;
  assertTestFixture(outgoing, "expected the pool's body to be held");
  const outgoingBody = outgoing.store
    .getState()
    .getArtifactFragment(rig.artifactId);
  assertTestFixture(outgoingBody, "expected the outgoing editor's body");
  return {
    rig,
    isOutgoingBound: () =>
      outgoing.mountedBodyIds?.().includes(rig.artifactId) === true,
    typeInOutgoing: (edit) => edit(outgoingBody),
  };
}

async function expectPlacedOnce(rig: ReleaseRig, line: string): Promise<void> {
  await rig.reaches({ text: [line], order: "exact" });
  const end = rig.snapshot();
  expect(end.poolWrites, "the pool was sent b and nothing else").toBe(1);
  expect(
    end.suspensions.filter((call) => call.endsWith(":true")),
    "the editor was never stopped",
  ).toEqual([]);
}

type Boundary = "before the adoption" | "after the adoption";

/**
 * Calls `atBoundary` once, at a step every move passes: when the worker's reply
 * that admits the placed words reaches the window, which adopts the copy on it,
 * or as soon as the window has adopted the copy.
 */
function tapNextAdoption(boundary: Boundary, atBoundary: () => void): void {
  const spawn = getEpicRuntimeWorkerFactoryOverride();
  assertTestFixture(spawn, "expected an installed worker factory");
  let reached = false;
  const reach = () => {
    if (reached) return;
    reached = true;
    atBoundary();
  };
  __setEpicRuntimeWorkerFactoryForTests(() => {
    const worker = spawn();
    const prepared = new Set<number>();
    return {
      ...worker,
      postMessage: (message, transfer) => {
        worker.postMessage(message, transfer);
        if (!isMainToWorkerFrame(message) || message.frame !== "call") return;
        const { call, callId } = message;
        if (call.kind !== "body/accept-carry") return;
        if (call.request.admission === "prepare") prepared.add(callId);
        if (
          call.request.admission === "commit" &&
          boundary === "after the adoption"
        )
          queueMicrotask(reach);
      },
      addEventListener: (type, listener) => {
        worker.addEventListener(type, (event: BridgeMessageEventLike) => {
          const frame = event.data;
          if (
            boundary === "before the adoption" &&
            isWorkerToMainFrame(frame) &&
            frame.frame === "result" &&
            prepared.has(frame.callId)
          )
            reach();
          listener(event);
        });
      },
    };
  });
}

it.each(
  LATE_KEYS.flatMap((late) =>
    (["before the adoption", "after the adoption"] as const).map(
      (boundary) => ({ ...late, boundary }),
    ),
  ),
)(
  "$label and a next word, typed right $boundary, land once",
  async ({ label, edit, line, boundary }) => {
    const reached: { bound: boolean | null; type: () => void } = {
      bound: null,
      type: () => undefined,
    };
    const { rig, isOutgoingBound, typeInOutgoing } = await holdUnsentWord(
      `late-key-${label}-${boundary}`.replaceAll(" ", "-"),
      () => tapNextAdoption(boundary, () => reached.type()),
    );
    reached.type = () => {
      reached.bound = isOutgoingBound();
      typeInOutgoing(edit);
      typeInOutgoing(edits.append(0, "vn2e"));
    };
    await rig.computerEdits(
      edits.after(0, "published words vn2a", "vn2b"),
      72,
      "now",
    );
    expect(reached.bound, "the outgoing editor is still bound").toBe(true);
    await expectPlacedOnce(rig, line);
  },
  20_000,
);

it("a word typed right after the adoption lands once when the computer drops before it answers", async () => {
  const { rig, isOutgoingBound, typeInOutgoing } = await holdUnsentWord(
    "late-key-computer-drops",
    () => tapNextAdoption("after the adoption", () => reached.type()),
  );
  const reached = {
    bound: false,
    type: () => {
      reached.bound = isOutgoingBound();
      typeInOutgoing(edits.append(0, "vn2d"));
    },
  };
  rig.computerStopsAnswering();
  await rig.computerEdits(
    edits.after(0, "published words vn2a", "vn2b"),
    72,
    "now",
  );
  expect(reached.bound, "the outgoing editor is still bound").toBe(true);
  expect(rig.computerSaved(), "the computer took c").toEqual([`${LINE} vn2c`]);

  rig.computerAway();
  await rig.drive();
  await rig.computerComesBack(73);
  await expectPlacedOnce(rig, `${LINE} vn2c vn2d`);
}, 20_000);

it("a second edit the pool answered before the move stays unplaced until the copy holds it", async () => {
  const rig = await openReleaseRig({
    name: "late-key-second-answer",
    paragraphs: ["published words"],
    staysOnComputer: false,
    minors: { pool: 5, computer: 5 },
  });
  rig.otherWindowTypesOnPool("vn2a");
  await rig.type(edits.append(0, "vn2b"));
  await rig.poolAnswers(72, undefined);
  await rig.type(edits.append(0, "vn2d"));
  await rig.poolAnswers(73, undefined);
  await rig.poolLeaves();
  await rig.computerSeeds({
    paragraphs: ["published words vn2a"],
    position: 71,
  });
  await rig.type(edits.append(0, "vn2c"));
  await rig.computerEdits(
    edits.after(0, "published words vn2a", "vn2b"),
    72,
    "now",
  );
  await rig.drive();
  expect(rig.snapshot()).toMatchObject({ held: "pool", computerWrites: 0 });

  await rig.computerEdits(edits.after(0, LINE, "vn2d"), 73, "now");
  await rig.reaches({ text: [`${LINE} vn2d vn2c`], order: "exact" });
}, 20_000);

it.each(
  LATE_KEYS.flatMap((late) => MOMENTS.map((moment) => ({ ...late, moment }))),
)(
  "$label and a next word, typed in the outgoing editor at $moment, land once",
  async ({ label, edit, line, moment }) => {
    const { rig, isOutgoingBound, typeInOutgoing } = await holdUnsentWord(
      `late-key-${label.replaceAll(" ", "-")}-${String(moment)}`,
      () => undefined,
    );
    await rig.computerEdits(
      edits.after(0, "published words vn2a", "vn2b"),
      72,
      "frame-only",
    );
    const moved = rig.drive();
    await passMicrotasks(moment);
    expect(isOutgoingBound(), "the outgoing editor is still bound").toBe(true);
    typeInOutgoing(edit);
    typeInOutgoing(edits.append(0, "vn2e"));
    await moved;
    await expectPlacedOnce(rig, line);
  },
  20_000,
);
