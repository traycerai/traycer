// Counting tests (never times): a held display that keeps typing while the
// successor cannot commit is recaptured once per key. Each attempt stages only
// the key it adds, however many keys are already held.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup } from "@testing-library/react";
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
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import { OwedBodyWork } from "@/stores/epics/open-epic/runtime/worker/owed-body-work";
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
      if (/renderer-body-cut/.test(new Error().stack ?? ""))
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
  passThrough: () => void;
} {
  const spawn = getEpicRuntimeWorkerFactoryOverride();
  assertTestFixture(spawn, "expected an installed worker factory");
  const waiting: ((held: HeldPrepare) => void)[] = [];
  const held: HeldPrepare[] = [];
  let open = false;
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
            !open &&
            isWorkerToMainFrame(frame) &&
            frame.frame === "result" &&
            prepared.has(frame.callId)
          ) {
            const pending: HeldPrepare = { release: () => listener(event) };
            const waiter = waiting.shift();
            if (waiter) waiter(pending);
            else held.push(pending);
            return;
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
    passThrough: () => {
      open = true;
      for (const pending of held.splice(0)) pending.release();
    },
  };
}

const LINE = "published words vn2a vn2b vn2c";
const sizes = [20, 100, 300] as const;

/**
 * A held display types one key at each attempt: the prepare is held, the key
 * lands, the result is let in, and the commit finds the key and waits for a
 * new capture. Returns the work of each attempt after the first.
 */
async function heldKeyRun(n: number): Promise<Counts[]> {
  const place = vi.spyOn(OwedBodyWork.prototype, "place");
  const rig = await openReleaseRig({
    name: `per-key-${n}`,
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
  const gate = holdPrepareResults();
  await rig.computerSeeds({
    paragraphs: ["published words vn2a"],
    position: 71,
    makeBody: makeBodyFromUpdate(lagging),
  });
  await rig.computerEdits(applySavedB, 72, "frame-only");
  const moved = rig.drive();
  const attempts: Counts[] = [];
  const mark = () => {
    counts.places = place.mock.calls.length;
    attempts.push(counts);
    counts = zero();
    place.mockClear();
  };
  counts = zero();
  for (let i = 0; i < n; i++) {
    const prepare = await gate.next();
    mark();
    rig.typeWithoutSending(edits.append(0, `k${i}`));
    prepare.release();
  }
  gate.passThrough();
  await moved;
  const keys = Array.from({ length: n }, (_, i) => `k${i}`);
  await rig.reaches({ text: [`${LINE} ${keys.join(" ")}`], order: "exact" });
  expect(rig.snapshot().unsynced).toBe(false);
  return attempts.slice(1);
}

const metrics = [
  "places",
  "inspections",
  "captures",
  "mergeInBytes",
  "containment",
] as const;

/** Per attempt, over the last 10 attempts: the most any one attempt did. A
 * kept staging stages the one key an attempt adds; restaging every carry
 * would make `places` and the other counts grow with the keys held. */
const limits: Record<(typeof metrics)[number], number> = {
  places: 2,
  inspections: 2,
  captures: 2,
  mergeInBytes: 60,
  containment: 24,
};

it.each(sizes)(
  "each attempt stages only the key it adds with %i keys held",
  async (n) => {
    const last = (await heldKeyRun(n)).slice(-10);
    expect(last).toHaveLength(10);
    for (const key of metrics)
      for (const row of last)
        expect
          .soft(row[key], `${key} at ${n}`)
          .toBeLessThanOrEqual(limits[key]);
  },
  60_000,
);
