// Counting tests (never times) for keys typed into a held display while the
// successor prepares. The commit that follows places them on the kept
// candidate and carries them, at a cost that does not grow with the keys the
// display already holds. When it cannot place them it waits for a new capture,
// which stages only the keys it adds.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, waitFor } from "@testing-library/react";
import { captureTimeouts } from "@/lib/registries/test-support/captured-timeouts";
import * as Y from "yjs";
import {
  getEpicRuntimeWorkerFactoryOverride,
  __setEpicRuntimeWorkerFactoryForTests,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import {
  edits,
  openReleaseRig,
  makeBodyFromUpdate,
  prepareHeldBodyReleaseWorld,
  type ReleaseRig,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import { OwedBodyWork } from "@/stores/epics/open-epic/runtime/worker/owed-body-work";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import type {
  CapturedRendererBodyCut,
  RendererBodyCutRef,
} from "@/stores/epics/open-epic/runtime/worker/renderer-body-cut";
import { assertTestFixture } from "@/lib/registries/test-support/epic-session-pool-test-support";
import {
  isMainToWorkerFrame,
  isWorkerToMainFrame,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { BridgeMessageEventLike } from "@traycer-clients/shared/replica-runtime/worker/bridge-transports";

interface Counts {
  /** Calls of `OwedBodyWork.place`: one per carry staged. */
  places: number;
  inspections: number;
  captures: number;
  /** Merged input bytes of the staging merges only: placement and replay. */
  mergeInBytes: number;
  /** The display's history compaction merges the whole frame chain once per
   * batch of acknowledgements; it is not staging work and is reported apart. */
  compactionInBytes: number;
  containment: number;
}
const zero = (): Counts => ({
  places: 0,
  inspections: 0,
  captures: 0,
  mergeInBytes: 0,
  compactionInBytes: 0,
  containment: 0,
});
let counts = zero();
// Merges are told apart by who asked, which needs the whole stack.
Error.stackTraceLimit = 60;

vi.mock("yjs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("yjs")>();
  return {
    ...actual,
    mergeUpdates: (updates: Uint8Array[]) => {
      const bytes = updates.reduce((n, u) => n + u.byteLength, 0);
      const stack = new Error().stack ?? "";
      if (
        /owed-body-work|stage-body-carries|stage-artifact-body-replay/.test(
          stack,
        )
      )
        counts.mergeInBytes += bytes;
      else if (/renderer-body-cut/.test(stack))
        counts.compactionInBytes += bytes;
      return actual.mergeUpdates(updates);
    },
    encodeStateAsUpdate: (doc: Y.Doc, sv: Uint8Array | undefined) => {
      const stack = new Error().stack ?? "";
      if (
        /renderer-body-cut/.test(stack) &&
        !/compactRendererBodyBasis/.test(stack)
      )
        counts.captures += 1;
      return actual.encodeStateAsUpdate(doc, sv);
    },
  };
});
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
        counts.containment += 1;
        return actual.snapshotContainsSnapshot(a, b);
      },
      snapshotContainsBodyProof: (
        ...args: Parameters<typeof actual.snapshotContainsBodyProof>
      ) => {
        counts.containment += 1;
        return actual.snapshotContainsBodyProof(...args);
      },
    };
  },
);
vi.mock(
  "@/stores/epics/open-epic/runtime/worker/stage-artifact-body-replay",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/stores/epics/open-epic/runtime/worker/stage-artifact-body-replay")
      >();
    return {
      ...actual,
      readArtifactBodyReplayProof: (
        ...args: Parameters<typeof actual.readArtifactBodyReplayProof>
      ) => {
        counts.inspections += 1;
        return actual.readArtifactBodyReplayProof(...args);
      },
      undeclaredBodyContentInDoc: (
        ...args: Parameters<typeof actual.undeclaredBodyContentInDoc>
      ) => {
        counts.inspections += 1;
        return actual.undeclaredBodyContentInDoc(...args);
      },
    };
  },
);

let restoreWorld: (() => void) | null = null;
beforeEach(() => {
  restoreWorld = prepareHeldBodyReleaseWorld();
});
afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
  restoreWorld?.();
  restoreWorld = null;
});

/** A prepare result the test holds: it lets the result in. */
interface HeldPrepare {
  readonly release: () => void;
}

/** Holds every prepare result until the test lets it in. */
function holdPrepareResults(): {
  next: () => Promise<HeldPrepare>;
  /** How many prepare results the gate has seen. */
  seen: () => number;
  passThrough: () => void;
} {
  const spawn = getEpicRuntimeWorkerFactoryOverride();
  assertTestFixture(spawn, "expected an installed worker factory");
  const waiting: ((held: HeldPrepare) => void)[] = [];
  const held: HeldPrepare[] = [];
  let open = false;
  let seen = 0;
  __setEpicRuntimeWorkerFactoryForTests(() => {
    const worker = spawn();
    const prepared = new Set<number>();
    return {
      ...worker,
      postMessage: (message, transfer) => {
        worker.postMessage(message, transfer);
        if (
          isMainToWorkerFrame(message) &&
          message.frame === "call" &&
          message.call.kind === "body/accept-carry" &&
          message.call.request.admission === "prepare"
        )
          prepared.add(message.callId);
      },
      addEventListener: (type, listener) => {
        worker.addEventListener(type, (event: BridgeMessageEventLike) => {
          const frame = event.data;
          if (
            isWorkerToMainFrame(frame) &&
            frame.frame === "result" &&
            prepared.has(frame.callId)
          ) {
            seen += 1;
            if (!open) {
              const pending: HeldPrepare = { release: () => listener(event) };
              const waiter = waiting.shift();
              if (waiter) waiter(pending);
              else held.push(pending);
              return;
            }
          }
          listener(event);
        });
      },
    };
  });
  return {
    next: () => {
      const ready = held.shift();
      if (ready) return Promise.resolve(ready);
      return new Promise((resolve) => waiting.push(resolve));
    },
    seen: () => seen,
    passThrough: () => {
      open = true;
      for (const pending of held.splice(0)) pending.release();
    },
  };
}

const LINE = "published words vn2a vn2b vn2c";
const sizes = [20, 100, 300] as const;

/** A held display with `held` keys at the capture and the move's committing
 * attempt waiting on its prepare. */
async function holdCommittingAttempt(name: string, heldKeys: number) {
  const rig = await openReleaseRig({
    name,
    paragraphs: ["published words"],
    staysOnComputer: false,
    minors: { pool: 5, computer: 5 },
  });
  rig.otherWindowTypesOnPool("vn2a");
  const lagging = rig.poolSavedUpdate();
  await rig.type(edits.append(0, "vn2b"));
  await rig.poolAnswers(72, undefined);
  const applySavedB = edits.applyUpdate(rig.poolSavedUpdate());
  await rig.poolLeaves();
  rig.typeWithoutSending(edits.append(0, "vn2c"));
  const held = Array.from({ length: heldKeys }, (_, i) => `h${i}`);
  for (const key of held) rig.typeWithoutSending(edits.append(0, key));
  const gate = holdPrepareResults();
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
  const moved = rig.drive();
  const stale = await gate.next();
  await moved;
  await rig.computerEdits(applySavedB, 72, "frame-only");
  await rig.drive();
  // The first attempt prepares the lagging seed; the second can commit.
  stale.release();
  const committing = await gate.next();
  return { rig, gate, committing, held, name };
}

function heldCuts(
  rig: ReleaseRig,
  name: string,
): readonly RendererBodyCutRef[] {
  const source = __getOpenEpicRegistryForTests().heldArtifactBody(
    `epic-${name}`,
    rig.artifactId,
  );
  assertTestFixture(source, "expected the held display");
  return source.source.readOwedBodyCuts?.(rig.artifactId) ?? [];
}

/** Type `count` keys while the committing attempt's prepare is unanswered. */
function typeTail(
  rig: ReleaseRig,
  name: string,
  count: number,
): { keys: string[]; cuts: RendererBodyCutRef[] } {
  const owed = new Set(heldCuts(rig, name));
  const keys = Array.from({ length: count }, (_, i) => `t${i}`);
  for (const key of keys) rig.typeWithoutSending(edits.append(0, key));
  return { keys, cuts: heldCuts(rig, name).filter((cut) => !owed.has(cut)) };
}

async function expectCommitted(
  rig: ReleaseRig,
  keys: readonly string[],
): Promise<void> {
  await rig.reaches({ text: [`${LINE} ${keys.join(" ")}`], order: "exact" });
  expect(rig.snapshot().computerWrites).toBe(1);
  expect(rig.snapshot().unsynced).toBe(false);
}

/**
 * The keys typed during the committing attempt's prepare are placed by that
 * attempt's commit. Returns the work from the release to the settled text.
 */
async function extensionRun(n: number, tailKeys: number): Promise<Counts> {
  const place = vi.spyOn(OwedBodyWork.prototype, "place");
  const { rig, gate, committing, held, name } = await holdCommittingAttempt(
    `extension-${n}-${tailKeys}`,
    n,
  );
  const tail = typeTail(rig, name, tailKeys);
  counts = zero();
  place.mockClear();
  committing.release();
  gate.passThrough();
  await expectCommitted(rig, [...held, ...tail.keys]);
  // The lagging seed's attempt and the committing one: none sent round.
  expect(gate.seen(), "no attempt was sent round for a new capture").toBe(2);
  counts.places = place.mock.calls.length;
  const window = counts;
  counts = zero();
  return window;
}

/**
 * The commit's own capture of the first tail key reads nothing once, so the
 * commit cannot carry the tail and waits for a new capture, which adds only
 * the tail. Returns the work from the release to the next prepare.
 */
async function recaptureRun(n: number, tailKeys: number): Promise<Counts> {
  const place = vi.spyOn(OwedBodyWork.prototype, "place");
  const { rig, gate, committing, held, name } = await holdCommittingAttempt(
    `recapture-${n}`,
    n - tailKeys,
  );
  const tail = typeTail(rig, name, tailKeys);
  const [first] = tail.cuts;
  assertTestFixture(first, "expected the first tail key's cut");
  let unread = true;
  const readOnce = (original: () => CapturedRendererBodyCut | null) => {
    if (!unread) return original();
    unread = false;
    return null;
  };
  const capture = first.capture.bind(first);
  vi.spyOn(first, "capture").mockImplementation(() => readOnce(capture));
  const captureWith = first.captureWith?.bind(first);
  if (captureWith)
    vi.spyOn(first, "captureWith").mockImplementation((reader) =>
      readOnce(() => captureWith(reader)),
    );
  counts = zero();
  place.mockClear();
  committing.release();
  const recaptured = await gate.next();
  counts.places = place.mock.calls.length;
  const window = counts;
  counts = zero();
  expect(unread, "the commit tried to place the tail").toBe(false);
  gate.passThrough();
  recaptured.release();
  await expectCommitted(rig, [...held, ...tail.keys]);
  return window;
}

/** Merged bytes per tail key, with a fixed part for the commit. */
const mergeBytesPerKey = 25;
const mergeBytesSlack = 30;
/** The tail continues the held keys' run: one check per tail key and a few
 * per commit, with no part that grows with the held keys. */
const containmentPerKey = 2;
const containmentSlack = 10;

describe("keys typed during the committing attempt's prepare", () => {
  const cases = sizes.flatMap((n) =>
    [1, 10].map((tailKeys) => ({ n, tailKeys })),
  );
  it.each(cases)(
    "the commit places $tailKeys of them without growing with $n held keys",
    async ({ n, tailKeys }) => {
      const work = await extensionRun(n, tailKeys);
      expect.soft(work.places, `places at ${n}`).toBeLessThanOrEqual(tailKeys);
      expect.soft(work.captures, `captures at ${n}`).toBe(tailKeys);
      expect
        .soft(work.inspections, `inspections at ${n}`)
        .toBeLessThanOrEqual(1);
      expect
        .soft(work.mergeInBytes, `merge bytes at ${n}`)
        .toBeLessThanOrEqual(mergeBytesPerKey * tailKeys + mergeBytesSlack);
      expect
        .soft(work.containment, `containment at ${n}`)
        .toBeLessThanOrEqual(containmentPerKey * tailKeys + containmentSlack);
    },
    60_000,
  );
});

describe("a commit that cannot place the keys typed during its prepare", () => {
  const tailKeys = 10;
  it.each(sizes)(
    "recaptures and stages only the keys it adds with %i keys held",
    async (n) => {
      const work = await recaptureRun(n, tailKeys);
      expect.soft(work.places, `places at ${n}`).toBeLessThanOrEqual(tailKeys);
      expect.soft(work.captures, `captures at ${n}`).toBe(tailKeys);
      // The real position-72 update already qualified the seed before this tail recapture.
      expect.soft(work.inspections, `inspections at ${n}`).toBe(0);
      expect
        .soft(work.mergeInBytes, `merge bytes at ${n}`)
        .toBeLessThanOrEqual(mergeBytesPerKey * tailKeys + mergeBytesSlack);
      expect
        .soft(work.containment, `containment at ${n}`)
        .toBeLessThanOrEqual(containmentPerKey * tailKeys + containmentSlack);
    },
    60_000,
  );
});
