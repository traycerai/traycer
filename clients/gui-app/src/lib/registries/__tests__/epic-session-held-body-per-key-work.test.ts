// Counting tests (never times): the work a held display's keys cost the
// successor's staging does not grow with how many keys are already held.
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
import { assertTestFixture } from "@/lib/registries/test-support/epic-session-pool-test-support";
import {
  isMainToWorkerFrame,
  isWorkerToMainFrame,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { BridgeMessageEventLike } from "@traycer-clients/shared/replica-runtime/worker/bridge-transports";

interface Counts {
  inspections: number;
  captures: number;
  /** Merged input bytes of the staging merges only. */
  mergeInBytes: number;
  /** The display's history compaction merges the whole frame chain once per
   * batch of acknowledgements; it is not staging work and is reported apart. */
  compactionInBytes: number;
  containment: number;
}
const zero = (): Counts => ({
  inspections: 0,
  captures: 0,
  mergeInBytes: 0,
  compactionInBytes: 0,
  containment: 0,
});
let counts = zero();

vi.mock("yjs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("yjs")>();
  return {
    ...actual,
    mergeUpdates: (updates: Uint8Array[]) => {
      const bytes = updates.reduce((n, u) => n + u.byteLength, 0);
      if (/renderer-body-cut/.test(new Error().stack ?? ""))
        counts.compactionInBytes += bytes;
      else counts.mergeInBytes += bytes;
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
  cleanup();
  restoreWorld?.();
  restoreWorld = null;
});

/** Keeps the first prepare result until the test lets it through. */
function holdFirstPrepareResult(): {
  ready: Promise<void>;
  release: () => void;
} {
  const spawn = getEpicRuntimeWorkerFactoryOverride();
  assertTestFixture(spawn, "expected an installed worker factory");
  let notify: () => void = () => {};
  const ready = new Promise<void>((resolve) => {
    notify = resolve;
  });
  let held: (() => void) | null = null;
  let used = false;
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
            !used &&
            isWorkerToMainFrame(frame) &&
            frame.frame === "result" &&
            prepared.has(frame.callId)
          ) {
            used = true;
            held = () => listener(event);
            notify();
            return;
          }
          listener(event);
        });
      },
    };
  });
  return {
    ready,
    release: () => {
      assertTestFixture(held, "expected a held prepare result");
      const release = held;
      held = null;
      release();
    },
  };
}

const LINE = "published words vn2a vn2b vn2c";

/**
 * The held display types `n` keys while the successor's prepare is unanswered.
 * The commit that follows drains them, places them on the staged candidate
 * and carries them. Returns the work from the reply to the settled text.
 */
async function heldKeyRun(n: number): Promise<Counts> {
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
  const prepare = holdFirstPrepareResult();
  await rig.computerSeeds({
    paragraphs: ["published words vn2a"],
    position: 71,
    makeBody: makeBodyFromUpdate(lagging),
  });
  await rig.computerEdits(applySavedB, 72, "frame-only");
  const moved = rig.drive();
  await prepare.ready;
  const keys = Array.from({ length: n }, (_, i) => `k${i}`);
  for (const key of keys) rig.typeWithoutSending(edits.append(0, key));
  counts = zero();
  prepare.release();
  await moved;
  await rig.reaches({ text: [`${LINE} ${keys.join(" ")}`], order: "exact" });
  expect(rig.snapshot().unsynced).toBe(false);
  expect(rig.snapshot().computerWrites).toBe(1);
  return counts;
}

const sizes = [20, 100, 300] as const;
const metrics = [
  "inspections",
  "captures",
  "mergeInBytes",
  "containment",
] as const;
const reported = [...metrics, "compactionInBytes"] as const;
const perKey = new Map<number, Counts>();

it.each(sizes)(
  "carries %i keys typed during the attempt in the commit, each once",
  async (n) => {
    const total = await heldKeyRun(n);
    const each = zero();
    for (const key of reported) each[key] = total[key] / n;
    perKey.set(n, each);
  },
  60_000,
);

it("a key typed during the attempt costs the same work however many are typed", () => {
  const at = (n: number): Counts => {
    const row = perKey.get(n);
    assertTestFixture(row, `expected the run of ${n} keys`);
    return row;
  };
  const table = reported.map(
    (key) => `${key}: ${sizes.map((n) => at(n)[key].toFixed(2)).join(" / ")}`,
  );
  console.warn(
    `per key, over the window, at 20 / 100 / 300 keys\n${table.join("\n")}`,
  );
  for (const key of metrics)
    for (const n of [100, 300])
      expect
        .soft(at(n)[key], `${key} at ${n} vs 20`)
        .toBeLessThanOrEqual(1.5 * at(20)[key] + 0.5);
});
