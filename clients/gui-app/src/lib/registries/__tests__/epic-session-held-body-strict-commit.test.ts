/**
 * Keys typed into a held display while the successor's prepare is unanswered
 * are carried by the commit of that same attempt. A key that cannot be placed
 * there keeps the commit from going out without it.
 */
import {
  afterEach,
  beforeEach,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import * as Y from "yjs";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import { createElement } from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { captureTimeouts } from "@/lib/registries/test-support/captured-timeouts";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import {
  edits,
  makeBodyFromUpdate,
  openReleaseRig,
  paragraphTexts,
  prepareHeldBodyReleaseWorld,
  type ReleaseRig,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import { assertTestFixture } from "@/lib/registries/test-support/epic-session-pool-test-support";
import {
  isMainToWorkerFrame,
  isWorkerToMainFrame,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { BridgeMessageEventLike } from "@traycer-clients/shared/replica-runtime/worker/bridge-transports";
import type {
  CapturedRendererBodyCut,
  RendererBodyCutRef,
} from "@/stores/epics/open-epic/runtime/worker/renderer-body-cut";

let containment = 0;
vi.mock(
  "@/stores/epics/open-epic/runtime/body-update-coverage",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/stores/epics/open-epic/runtime/body-update-coverage")
      >();
    return {
      ...actual,
      snapshotContainsSnapshot: (a: Y.Snapshot, b: Y.Snapshot) => {
        containment += 1;
        return actual.snapshotContainsSnapshot(a, b);
      },
      snapshotContainsBodyProof: (
        ...args: Parameters<typeof actual.snapshotContainsBodyProof>
      ) => {
        containment += 1;
        return actual.snapshotContainsBodyProof(...args);
      },
    };
  },
);

const LINE = "published words vn2a vn2b vn2c";

let watching: Attempts | null = null;
let rigInCase: ReleaseRig | null = null;
/** The running case. Its drive loops capture it and stop once it has ended,
 * even after a later case has started. */
let currentCase: { open: boolean } | null = null;
/** Drives not yet finished; teardown waits for them before restoring the
 * world, so no flush runs on a restored fixture. */
const drivesInFlight = new Set<Promise<void>>();
/** `act` warns this way when two of its scopes overlap. Overlapping scopes
 * can leave React's act depth wrong for the rest of the worker process, so
 * a later file's render never commits. */
const overlappingAct = /overlapping act\(\) calls/;
let actWarnings: MockInstance<typeof console.error> | null = null;

async function openRig(name: string): Promise<ReleaseRig> {
  const rig = await openReleaseRig({
    name,
    paragraphs: ["published words"],
    staysOnComputer: false,
    minors: { pool: 5, computer: 5 },
  });
  rigInCase = rig;
  return rig;
}

function drive(rig: ReleaseRig): Promise<void> {
  const running: Promise<void> = rig.drive().finally(() => {
    drivesInFlight.delete(running);
  });
  drivesInFlight.add(running);
  return running;
}

/** Drives the rig until `done`, at most `limit` times, and never once its
 * own case has ended: a loop left running would drive a torn-down world. */
async function driveUntil(
  rig: ReleaseRig,
  done: () => boolean,
  limit: number,
): Promise<void> {
  const owner = currentCase;
  for (let drives = 0; ; drives += 1) {
    if (owner === null || !owner.open)
      throw new Error("the case ended while its drive loop ran");
    if (done()) return;
    if (drives === limit)
      throw new Error(`not done after ${String(limit)} drives`);
    await drive(rig);
  }
}

let restoreWorld: (() => void) | null = null;
beforeEach(() => {
  currentCase = { open: true };
  actWarnings = vi.spyOn(console, "error");
  restoreWorld = prepareHeldBodyReleaseWorld();
});
afterEach(async () => {
  if (currentCase !== null) currentCase.open = false;
  currentCase = null;
  await Promise.allSettled(drivesInFlight);
  const overlaps =
    actWarnings?.mock.calls.filter(([message]) =>
      overlappingAct.test(String(message)),
    ).length ?? 0;
  actWarnings = null;
  const attempts = watching;
  watching = null;
  const settled = rigInCase?.snapshot();
  rigInCase = null;
  vi.restoreAllMocks();
  cleanup();
  restoreWorld?.();
  restoreWorld = null;
  expect(overlaps, "act scopes overlapped during the case").toBe(0);
  expect(attempts?.unanswered() ?? 0, "carry calls still unanswered").toBe(0);
  expect(attempts?.holding() ?? false, "a prepare reply still held").toBe(
    false,
  );
  expect(
    settled?.unsynced ?? false,
    "the window still had keys on their way to the computer",
  ).toBe(false);
  expect(settled?.held ?? null, "the window still held its display").toBe(null);
});

interface Attempts {
  readonly prepares: () => number;
  readonly commits: () => number;
  /** The `update` of each commit sent, in order. */
  readonly commitUpdates: () => readonly (Uint8Array | null)[];
  /** Holds the next prepare result; resolves with the function that lets it in. */
  readonly nextPrepare: () => Promise<() => void>;
  /** Lets prepare results in again; a hold nobody released is dropped. */
  readonly passThrough: () => void;
  /** Carry calls sent to the worker whose result has not reached the store. */
  readonly unanswered: () => number;
  /** Whether a prepare result is held, or a hold is waiting for one. */
  readonly holding: () => boolean;
}

/** Counts the worker's prepare and commit calls and holds each prepare result. */
function watchAttempts(): Attempts {
  const spawn = getEpicRuntimeWorkerFactoryOverride();
  assertTestFixture(spawn, "expected an installed worker factory");
  let prepares = 0;
  let commits = 0;
  const commitUpdates: (Uint8Array | null)[] = [];
  let waiting: ((release: () => void) => void) | null = null;
  let holding = false;
  let held = 0;
  const unanswered = new Set<number>();
  __setEpicRuntimeWorkerFactoryForTests(() => {
    const worker = spawn();
    const prepared = new Set<number>();
    return {
      ...worker,
      postMessage: (message, transfer) => {
        worker.postMessage(message, transfer);
        if (
          !isMainToWorkerFrame(message) ||
          message.frame !== "call" ||
          message.call.kind !== "body/accept-carry"
        )
          return;
        unanswered.add(message.callId);
        if (message.call.request.admission === "prepare") {
          prepares += 1;
          prepared.add(message.callId);
        }
        if (message.call.request.admission === "commit") {
          commits += 1;
          commitUpdates.push(message.call.request.update);
        }
      },
      addEventListener: (type, listener) => {
        worker.addEventListener(type, (event: BridgeMessageEventLike) => {
          const frame = event.data;
          const answered =
            isWorkerToMainFrame(frame) && frame.frame === "result"
              ? frame.callId
              : undefined;
          if (
            holding &&
            waiting !== null &&
            answered !== undefined &&
            prepared.has(answered)
          ) {
            holding = false;
            const notify = waiting;
            waiting = null;
            held += 1;
            notify(() => {
              held -= 1;
              unanswered.delete(answered);
              listener(event);
            });
            return;
          }
          if (answered !== undefined) unanswered.delete(answered);
          listener(event);
        });
      },
    };
  });
  const attempts: Attempts = {
    prepares: () => prepares,
    commits: () => commits,
    commitUpdates: () => commitUpdates,
    nextPrepare: () =>
      new Promise((resolve) => {
        holding = true;
        waiting = resolve;
      }),
    passThrough: () => {
      holding = false;
      waiting = null;
    },
    unanswered: () => unanswered.size,
    holding: () => holding || held > 0,
  };
  watching = attempts;
  return attempts;
}

/** The window's held display has typed b and c; the computer takes the move. */
async function startHeldMove(name: string, heldKeys: number) {
  const rig = await openRig(name);
  rig.otherWindowTypesOnPool("vn2a");
  const lagging = rig.poolSavedUpdate();
  await rig.type(edits.append(0, "vn2b"));
  await rig.poolAnswers(72, undefined);
  const savedB = rig.poolSavedUpdate();
  const applySavedB = edits.applyUpdate(savedB);
  await rig.poolLeaves();
  rig.typeWithoutSending(edits.append(0, "vn2c"));
  for (let key = 0; key < heldKeys; key += 1)
    rig.typeWithoutSending(edits.append(0, `h${String(key)}`));
  const attempts = watchAttempts();
  const stale = attempts.nextPrepare();
  const proofTimeout = captureTimeouts([5_000], "store.ts");
  try {
    await rig.computerSeeds({
      paragraphs: ["published words vn2a"],
      position: 71,
      makeBody: makeBodyFromUpdate(lagging),
    });
    await waitFor(() => expect(proofTimeout.pending(5_000)).toBe(1));
    expect(proofTimeout.fire(5_000)).toBe(1);
  } finally {
    proofTimeout.restore();
  }
  await drive(rig);
  const staleRelease = await stale;
  const second = attempts.nextPrepare();
  await rig.computerEdits(applySavedB, 72, "frame-only");
  await drive(rig);
  // The first attempt prepares the lagging seed and is recaptured when the
  // saved edit arrives; the attempt that commits is the second.
  staleRelease();
  return {
    rig,
    attempts,
    release: await second,
    name,
    seed: [lagging, savedB],
  };
}

function heldCuts(
  rig: ReleaseRig,
  name: string,
): readonly RendererBodyCutRef[] {
  const held = __getOpenEpicRegistryForTests().heldArtifactBody(
    `epic-${name}`,
    rig.artifactId,
  );
  assertTestFixture(held, "expected the held display");
  return held.source.readOwedBodyCuts?.(rig.artifactId) ?? [];
}

/** The text of `seed` with `update` applied, as the destination would show it. */
function afterCommit(
  rig: ReleaseRig,
  seed: readonly Uint8Array[],
  update: Uint8Array | null | undefined,
): string[] {
  assertTestFixture(update, "expected the commit to carry an update");
  const doc = new Y.Doc();
  for (const part of seed) Y.applyUpdate(doc, part);
  Y.applyUpdate(doc, update);
  return paragraphTexts(
    doc.getXmlFragment(artifactBodyFragmentName(rig.artifactId)),
  );
}

it("carries keys typed during the prepare in the attempt's one commit", async () => {
  const { rig, attempts, release, name, seed } = await startHeldMove(
    "strict-commit-late",
    0,
  );
  const before = new Set(heldCuts(rig, name));
  rig.typeWithoutSending(edits.append(0, "vn2d"));
  rig.typeWithoutSending(edits.append(0, "vn2e"));
  const late = heldCuts(rig, name).filter((cut) => !before.has(cut));
  expect(late).toHaveLength(2);
  const retired = [...before, ...late].map((cut) => {
    const retire = vi.spyOn(cut, "retire");
    return { cut, retire };
  });
  release();
  await rig.reaches({ text: [`${LINE} vn2d vn2e`], order: "exact" });
  expect(
    attempts.prepares(),
    "the lagging seed's attempt and the committing one; none sent round",
  ).toBe(2);
  expect(attempts.commits(), "one commit for the attempt").toBe(1);
  expect(
    afterCommit(rig, seed, attempts.commitUpdates()[0]),
    "the commit carries the prefix and the late keys, each once",
  ).toEqual([`${LINE} vn2d vn2e`]);
  expect(rig.snapshot().computerWrites).toBe(1);
  expect(rig.snapshot().unsynced).toBe(false);
  expect(
    late.every((cut) => !cut.isOwed()),
    "the late keys were acknowledged",
  ).toBe(true);
  for (const { retire } of retired)
    expect(retire.mock.calls.length).toBeLessThanOrEqual(1);
  for (const { cut, retire } of retired)
    if (late.includes(cut)) expect(retire).toHaveBeenCalledTimes(1);
});

it("keeps a key typed after the commit owed and carries it in the next commit", async () => {
  const { rig, attempts, release } = await startHeldMove(
    "strict-commit-after",
    0,
  );
  rig.typeWithoutSending(edits.append(0, "vn2d"));
  release();
  await rig.reaches({ text: [`${LINE} vn2d`], order: "exact" });
  expect(attempts.commits()).toBe(1);
  await rig.type(edits.append(0, "vn2e"));
  await rig.reaches({ text: [`${LINE} vn2d vn2e`], order: "exact" });
  expect(rig.snapshot().unsynced).toBe(false);
  expect(rig.snapshot().computerWrites).toBe(2);
});

/** The cut's first capture reads nothing; later ones read as usual. */
function readNothingOnce(cut: RendererBodyCutRef): () => boolean {
  let failed = false;
  const read = (original: () => CapturedRendererBodyCut | null) => {
    if (failed) return original();
    failed = true;
    return null;
  };
  const capture = cut.capture.bind(cut);
  vi.spyOn(cut, "capture").mockImplementation(() => read(capture));
  const captureWith = cut.captureWith?.bind(cut);
  if (captureWith)
    vi.spyOn(cut, "captureWith").mockImplementation((reader) =>
      read(() => captureWith(reader)),
    );
  return () => failed;
}

it("sends no commit for late keys it cannot all read; they stay owed and the next capture carries them", async () => {
  const { rig, attempts, release, name, seed } = await startHeldMove(
    "strict-commit-fallback",
    0,
  );
  const before = new Set(heldCuts(rig, name));
  rig.typeWithoutSending(edits.append(0, "vn2d"));
  rig.typeWithoutSending(edits.append(0, "vn2e"));
  const late = heldCuts(rig, name).filter((cut) => !before.has(cut));
  assertTestFixture(late.length === 2, "expected two late cuts");
  // The first late key reads; the second finds nothing to read once.
  const tried = readNothingOnce(late[1]);
  const recapture = attempts.nextPrepare();
  release();
  const retry = await recapture;
  expect(tried(), "the commit tried to place the late keys").toBe(true);
  expect(attempts.prepares(), "the recapture's prepare is sent").toBe(3);
  expect(attempts.commits(), "nothing is committed before it").toBe(0);
  expect(
    late.every((cut) => cut.isOwed() && heldCuts(rig, name).includes(cut)),
    "the late keys are still owed",
  ).toBe(true);
  retry();
  await rig.reaches({ text: [`${LINE} vn2d vn2e`], order: "exact" });
  expect(attempts.commits(), "only the commit that carries the keys").toBe(1);
  expect(afterCommit(rig, seed, attempts.commitUpdates()[0])).toEqual([
    `${LINE} vn2d vn2e`,
  ]);
  expect(rig.snapshot().computerWrites).toBe(1);
  expect(late.every((cut) => !cut.isOwed())).toBe(true);
  expect(rig.snapshot().unsynced).toBe(false);
});

const heldKeys = 100;

// Staging's containment checks grow with the keys it stages. A late key
// placed on the kept staging costs a few; restaging costs one per held key.
it("restages every held key when the destination's body changed during the prepare", async () => {
  const { rig, attempts, release } = await startHeldMove(
    "strict-commit-changed",
    heldKeys,
  );
  rig.typeWithoutSending(edits.append(0, "vn2d"));
  await rig.computerEdits(edits.append(0, "zz"), 73, "now");
  containment = 0;
  release();
  await driveUntil(
    rig,
    () => attempts.prepares() >= 3 || attempts.commits() >= 1,
    50,
  );
  expect(attempts.prepares(), "the attempt went round").toBe(3);
  expect(containment, "the held keys are staged again").toBeGreaterThanOrEqual(
    heldKeys,
  );
  await rig.reaches({
    text: [
      `published words vn2a vn2b zz vn2c ${Array.from(
        { length: heldKeys },
        (_, key) => `h${String(key)}`,
      ).join(" ")} vn2d`,
    ],
    order: "exact",
  });
  expect(rig.snapshot().unsynced).toBe(false);
});

it.each([1, 5])(
  "commits the captured attempt while %i keys arrive in every window",
  async (perWindow) => {
    const { rig, attempts, release, seed } = await startHeldMove(
      `strict-commit-stream-${String(perWindow)}`,
      0,
    );
    const typed: string[] = [];
    const typeWindow = () => {
      for (let i = 0; i < perWindow; i += 1) {
        const key = `w${String(typed.length)}`;
        typed.push(key);
        rig.typeWithoutSending(edits.append(0, key));
      }
    };
    let letIn = release;
    for (let round = 0; round < 8 && attempts.commits() === 0; round += 1) {
      typeWindow();
      const sent = attempts.prepares();
      const next = attempts.nextPrepare();
      letIn();
      await driveUntil(
        rig,
        () => attempts.commits() > 0 || attempts.prepares() > sent,
        50,
      );
      if (attempts.commits() === 0) letIn = await next;
    }
    attempts.passThrough();
    expect(attempts.commits(), "the first commit went out").toBe(1);
    expect(
      attempts.prepares(),
      "the lagging seed's attempt and the committing one; none sent round",
    ).toBe(2);
    expect(afterCommit(rig, seed, attempts.commitUpdates()[0])).toEqual([
      `${LINE} ${typed.join(" ")}`,
    ]);
    for (const key of ["x0", "x1", "x2"]) {
      typed.push(key);
      await rig.type(edits.append(0, key));
    }
    await rig.reaches({ text: [`${LINE} ${typed.join(" ")}`], order: "exact" });
    expect(rig.snapshot().unsynced).toBe(false);
    expect(attempts.commits(), "the later keys needed no carry commit").toBe(1);
  },
  60_000,
);

it("commits within one extra round when the run it extends was a lone key", async () => {
  const rig = await openRig("strict-commit-lone-key");
  rig.otherWindowTypesOnPool("vn2a");
  const lagging = rig.poolSavedUpdate();
  await rig.type(edits.append(0, "vn2b"));
  await rig.poolAnswers(72, undefined);
  await rig.poolLeaves();
  rig.typeWithoutSending(edits.append(0, "vn2c"));
  const attempts = watchAttempts();
  let held = attempts.nextPrepare();
  // The seed lacks vn2b, which the pool acknowledged: it is carried from the
  // acknowledged record, which has no authored cut, so the one held key
  // after it is a run of its own, and the next key cannot extend that run.
  await rig.computerSeeds({
    paragraphs: ["published words vn2a"],
    position: 71,
    makeBody: makeBodyFromUpdate(lagging),
  });
  await drive(rig);
  const typed: string[] = [];
  for (let round = 0; round < 8 && attempts.commits() === 0; round += 1) {
    const letIn = await held;
    const key = `w${String(typed.length)}`;
    typed.push(key);
    rig.typeWithoutSending(edits.append(0, key));
    held = attempts.nextPrepare();
    const sent = attempts.prepares();
    letIn();
    await driveUntil(
      rig,
      () => attempts.commits() > 0 || attempts.prepares() > sent,
      50,
    );
  }
  attempts.passThrough();
  expect(attempts.commits(), "the first commit went out").toBe(1);
  expect(
    attempts.prepares(),
    "one round sent back for the key the lone run could not take",
  ).toBe(2);
  expect(afterCommit(rig, [lagging], attempts.commitUpdates()[0])).toEqual([
    `${LINE} ${typed.join(" ")}`,
  ]);
  await rig.type(edits.append(0, "x0"));
  await rig.reaches({
    text: [`${LINE} ${typed.join(" ")} x0`],
    order: "exact",
  });
  expect(rig.snapshot().unsynced).toBe(false);
}, 60_000);

// Runs last: a scope these cases left open would keep this render from
// committing, as it kept the next file's renders from committing.
it("leaves React able to render once the cases are done", () => {
  render(createElement("p", null, "rendered after the held carries"));
  expect(screen.getByText("rendered after the held carries")).toBeTruthy();
});
