/**
 * The refusal settlement on `onLocalDocUpdate`'s `body/update` call
 * (`store.ts`, `createMainThreadBodyDocStore({ onLocalDocUpdate: ... })`).
 *
 * That callback fires on every LOCAL Yjs edit to a resident artifact body and
 * posts it as `void runtime.port.call("body/update", ...)`. A dropped answer or
 * rejected call is not a failed user action, but it is observable state: the
 * main-thread doc is still the only proven holder and must keep `isDirty`
 * latched until that doc retires. The test also keeps the original
 * unhandled-rejection pin: rethrowing from a `.catch` on a `void`ed chain mints
 * a new rejection nobody awaits. It fires once per keystroke, so one broken
 * worker handler used to produce one unhandled rejection per edit for as long
 * as the person kept typing. The fix logs via `appLogger.error` instead of
 * rethrowing, and leaves the `BridgeDisposedError` early-return (teardown, not
 * a fault) unchanged.
 *
 * Reached through the REAL `createOpenEpicStore`, over a REAL
 * `createMainBridgeEndpoint`/`createFakeBridgePair` pair - not a hand-typed
 * `RuntimeWorkerPort` fake, which cannot express a rejection without either
 * fighting `call`'s generic signature or reimplementing the endpoint's own
 * settle/abort semantics (both of which this repo already has: `abortAll`
 * rejects every outstanding call with `BridgeDisposedError` on `dispose()`,
 * and an `{ outcome: "error" }` result rejects with `BridgeCallError`). Same
 * harness `artifact-body-lease-bridge.test.ts` already drives against this
 * exact bridge pair, pointed at `createOpenEpicStore` instead so the closure
 * under test is `store.ts`'s own, not a reimplementation of it.
 *
 * Getting a LOCAL edit to fire at all requires a resident body doc, which
 * requires an `acquireResidentArtifactBodyLease` round trip through
 * `body/materialize` - there is no lighter seam that reaches the real
 * closure. `installedArm: "lanes"` (pushed via the store's own `projection`
 * handle) is what lets the materialize fixture answer with
 * `docKey === artifactId` and skip fabricating an `artifacts.byId` entry:
 * `getArtifactBodyDocKey` returns the artifact id directly on that arm.
 */
import { describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { createMainBridgeEndpoint } from "@traycer-clients/shared/replica-runtime/worker/bridge-endpoint";
import {
  createFakeBridgePair,
  type FakeBridgePair,
} from "@traycer-clients/shared/replica-runtime/worker/test-support/fake-bridge-pair";
import { stubMainCallHandlers } from "@traycer-clients/shared/replica-runtime/worker/test-support/stub-main-call-handlers";
import { isMainToWorkerFrame } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import {
  createOpenEpicStore,
  type EpicRuntimeBinding,
  type OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import { createProcessBackedAccountingPort } from "@/stores/epics/open-epic/runtime/process-backed-accounting-port";
import { createRendererRuntimeEnvironment } from "@/stores/epics/open-epic/runtime/runtime-environment";
import { appLogger } from "@/lib/logger";

const EPIC_ID = "epic-body-update-refusal";
const ARTIFACT_ID = "artifact-1";

/**
 * Rejections are asserted through Node's own `process` event rather than
 * `window.addEventListener("unhandledrejection")`: `vitest.config.ts` sets
 * `dangerouslyIgnoreUnhandledErrors` and the setup file registers a
 * process-level swallow, so an empty-array assertion taken off the DOM event
 * reads the same whether nothing rejected or nothing fired at all. Mirrors
 * `epic-title-write-settlement.test.ts` / `sidebar-reparent-commit-routing.test.ts`'s
 * helpers of the same names.
 */
function captureUnhandledRejections(): {
  readonly seen: unknown[];
  readonly stop: () => void;
} {
  const seen: unknown[] = [];
  const onUnhandled = (reason: unknown): void => {
    seen.push(reason);
  };
  process.on("unhandledRejection", onUnhandled);
  return {
    seen,
    stop: () => {
      process.off("unhandledRejection", onUnhandled);
    },
  };
}

/** Two macrotasks: one for the `.catch` to run, one for Node to judge it. */
async function drainRejections(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * A hand-written worker side over the fake pair: answers `body/materialize`
 * immediately (granted, empty doc), and hands `body/update` calls to the test
 * so it can choose per-call how the worker answers - the dropped, rejected,
 * and bridge-disposed arms this file pins.
 */
function namedBodyProof(generation: number) {
  return {
    docGuid: `guid-${generation}`,
    attachment: `attachment-${generation}`,
  };
}

interface WorkerSide {
  readonly pendingBodyUpdateCallIds: number[];
  /** Every `body/update` request the worker was sent, in order. */
  readonly bodyUpdateRequests: unknown[];
  setSeedGeneration(generation: number | null): void;
  /** From now on the worker's copy of a body holds one paragraph, `text`. */
  setSeedText(text: string): void;
  respondBodyUpdateDropped(reason: string): void;
  respondBodyUpdateError(name: string, message: string): void;
  unsubscribe(): void;
}

function createWorkerSide(pair: FakeBridgePair): WorkerSide {
  const pendingBodyUpdateCallIds: number[] = [];
  const bodyUpdateRequests: unknown[] = [];
  let generation: number | null = 1;
  let seedText: string | null = null;
  let nextHold = 0;
  const unsubscribe = pair.worker.subscribe((message) => {
    if (!isMainToWorkerFrame(message) || message.frame !== "call") return;
    const { callId, call } = message;
    if (call.kind === "body/materialize") {
      const seed = new Y.Doc();
      if (seedText !== null)
        typeInto(
          seed.getXmlFragment(
            artifactBodyFragmentName(call.request.artifactId),
          ),
          seedText,
        );
      const update = generation === null ? null : Y.encodeStateAsUpdate(seed);
      seed.destroy();
      const proof =
        generation === null ? { docGuid: null } : namedBodyProof(generation);
      pair.worker.post(
        {
          frame: "result",
          callId,
          result: {
            outcome: "ok",
            value: {
              // The "lanes" arm keys a body doc by the artifact id itself -
              // see this file's header.
              docKey: call.request.artifactId,
              update,
              hold: `hold-${++nextHold}`,
              ...proof,
              seedMode: "full",
              hostStateVector: null,
              awarenessFrames: [],
            },
          },
        },
        [],
      );
      return;
    }
    if (call.kind === "body/update") {
      pendingBodyUpdateCallIds.push(callId);
      bodyUpdateRequests.push(call.request);
    }
  });
  return {
    pendingBodyUpdateCallIds,
    bodyUpdateRequests,
    setSeedGeneration: (nextGeneration) => {
      generation = nextGeneration;
    },
    setSeedText: (text) => {
      seedText = text;
    },
    respondBodyUpdateDropped(reason): void {
      const callId = pendingBodyUpdateCallIds.shift();
      if (callId === undefined) {
        throw new Error("no outstanding body/update call to answer");
      }
      pair.worker.post(
        {
          frame: "result",
          callId,
          result: {
            outcome: "ok",
            value: {
              outcome: { kind: "dropped", reason },
              admission: { kind: "refused" },
            },
          },
        },
        [],
      );
    },
    respondBodyUpdateError(name, message): void {
      const callId = pendingBodyUpdateCallIds.shift();
      if (callId === undefined) {
        throw new Error("no outstanding body/update call to answer");
      }
      pair.worker.post(
        {
          frame: "result",
          callId,
          result: { outcome: "error", name, message },
        },
        [],
      );
    },
    unsubscribe,
  };
}

/** One paragraph of text, inserted through the live fragment - a LOCAL edit. */
function typeInto(fragment: Y.XmlFragment, text: string): void {
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.insert(0, [new Y.XmlText(text)]);
  fragment.insert(0, [paragraph]);
}

describe("local body/update refusal settlement (open-epic store.ts)", () => {
  it("logs a non-disposal refusal once and never as an unhandled rejection; a disposed-bridge refusal is silent and also never unhandled", async () => {
    const capture = captureUnhandledRejections();
    const errorSpy = vi.spyOn(appLogger, "error").mockImplementation(() => {});
    const pair = createFakeBridgePair("sync");
    const worker = createWorkerSide(pair);
    const main = createMainBridgeEndpoint(pair.main, stubMainCallHandlers({}));
    const binding: EpicRuntimeBinding = {
      port: main,
      command: () => {},
      awarenessOut: () => {},
      currentUser: () => {},
      detach: () => {},
      dispose: () => {},
    };
    const handle = createOpenEpicStore({
      epicId: EPIC_ID,
      userId: null,
      hostId: "test-host",
      onWakeTransport: () => undefined,
      runtime: binding,
      accounting: createProcessBackedAccountingPort({
        hostId: "test-host",
        epicId: EPIC_ID,
        environment: createRendererRuntimeEnvironment(),
      }),
    });

    try {
      handle.projection.apply({ installedArm: "lanes" }, 1);

      const lease = handle.store
        .getState()
        .acquireResidentArtifactBodyLease(ARTIFACT_ID, "linger");
      await lease.resident;

      const fragment = handle.store.getState().getArtifactFragment(ARTIFACT_ID);
      if (fragment === null) {
        throw new Error("artifact body did not become resident");
      }

      // ── Arm 1: a worker-side dropped answer ────────────────────────────
      typeInto(fragment, "typed");
      worker.respondBodyUpdateDropped("worker holds no replica");
      await drainRejections();

      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(errorSpy).toHaveBeenCalledWith(
        "[open-epic] body update refused by the runtime worker",
        { docKey: ARTIFACT_ID },
        expect.any(Error),
      );
      typeInto(fragment, "fault");
      worker.respondBodyUpdateError("Error", "worker handler blew up");
      await drainRejections();

      // ── Arm 2: a rejected worker-side answer ───────────────────────────
      expect(errorSpy).toHaveBeenCalledTimes(2);
      expect(errorSpy).toHaveBeenCalledWith(
        "[open-epic] body update refused by the runtime worker",
        { docKey: ARTIFACT_ID },
        expect.any(Error),
      );
      // The edit remains visible in main's live doc, but the refusal is now
      // observable as a recovery obligation rather than only as a log.
      expect(handle.store.getState().isDirty).toBe(true);

      // A later worker projection cannot erase the main-only refusal while the
      // doc still exists. This is the class pin: projected `false` is only the
      // worker's verdict, not proof that main's bytes crossed the bridge.
      handle.projection.apply(
        {
          artifactRooms: {
            stateByArtifactId: { [ARTIFACT_ID]: "ready" },
            bodySyncingByArtifactId: {},
          },
          isDirty: false,
        },
        2,
      );
      expect(handle.store.getState().isDirty).toBe(true);

      errorSpy.mockClear();

      // ── Arm 3 (CONTROL): the bridge disposed underneath the call ───────
      // Teardown, not a failure - the edit is already in main's live doc, so
      // this must NOT log. Without this half, an unconditional "always log"
      // would pass arm 1 and read identically to the fix.
      typeInto(fragment, "more");
      // A second, INDEPENDENT body/update call really is outstanding here -
      // this is not "nothing happened, so nothing was logged" wearing the
      // assertion below's clothes. Without this check, a stale fragment or a
      // replaced doc would leave every negative assertion in this arm
      // vacuously true.
      expect(worker.pendingBodyUpdateCallIds).toHaveLength(1);
      main.dispose();
      await drainRejections();

      expect(errorSpy).not.toHaveBeenCalled();
      // Neither rejection ever escaped as an unhandled one, in EITHER arm -
      // the actual defect this fix closes (a rethrow inside a `.catch` on a
      // `void`ed chain mints a fresh, unhandled rejection instead of
      // reaching the logger this test just pinned).
      expect(capture.seen).toEqual([]);

      // Retirement is the proof-based clearing point. `handle.dispose()` drops
      // the main body docs and invokes the sink's `onDocRetired`; because the
      // worker verdict above was false, the latch can now restore false.
      handle.dispose();
      expect(handle.store.getState().isDirty).toBe(false);
    } finally {
      capture.stop();
      errorSpy.mockRestore();
      worker.unsubscribe();
      handle.dispose();
    }
  });

  it.each(["dropped", "error"] as const)(
    "does not let a delayed %s refusal dirty a replacement resident body",
    async (settlement) => {
      const pair = createFakeBridgePair("sync");
      const worker = createWorkerSide(pair);
      const main = createMainBridgeEndpoint(
        pair.main,
        stubMainCallHandlers({}),
      );
      const binding: EpicRuntimeBinding = {
        port: main,
        command: () => {},
        awarenessOut: () => {},
        currentUser: () => {},
        detach: () => {},
        dispose: () => {},
      };
      const handle = createOpenEpicStore({
        epicId: `${EPIC_ID}-lineage-${settlement}`,
        userId: null,
        hostId: "test-host",
        onWakeTransport: () => undefined,
        runtime: binding,
        accounting: createProcessBackedAccountingPort({
          hostId: "test-host",
          epicId: `${EPIC_ID}-lineage-${settlement}`,
          environment: createRendererRuntimeEnvironment(),
        }),
      });

      let revision = 1;
      const replaceResident = async (
        previousDoc: Y.Doc,
      ): Promise<{
        readonly fragment: Y.XmlFragment;
        readonly doc: Y.Doc;
      }> => {
        worker.setSeedGeneration(null);
        handle.projection.apply(
          {
            artifactRooms: {
              stateByArtifactId: { [ARTIFACT_ID]: "unavailable" },
              bodySyncingByArtifactId: {},
            },
          },
          ++revision,
        );
        // A nonready view alone still owes its bytes. Discard fences the
        // old binding while its refusal is parked on the fake worker.
        handle.store.getState().discardUnsyncedEdits();
        expect(handle.hotArtifactRoomIdsForTests()).toEqual([]);

        worker.setSeedGeneration(2);
        const nextSeed = namedBodyProof(2);
        handle.projection.apply(
          {
            artifactRooms: {
              stateByArtifactId: { [ARTIFACT_ID]: "ready" },
              bodySyncingByArtifactId: {},
              docGuidByArtifactId: { [ARTIFACT_ID]: nextSeed.docGuid },
              attachmentByArtifactId: { [ARTIFACT_ID]: nextSeed.attachment },
            },
          },
          ++revision,
        );
        const lease = handle.store
          .getState()
          .acquireResidentArtifactBodyLease(ARTIFACT_ID, "linger");
        await lease.resident;

        const replacement = handle.store
          .getState()
          .getArtifactFragment(ARTIFACT_ID);
        if (replacement === null) {
          throw new Error("replacement artifact body did not become resident");
        }
        const replacementDoc = replacement.doc;
        if (replacementDoc === null) {
          throw new Error("replacement artifact body did not expose its doc");
        }
        expect(replacementDoc).not.toBe(previousDoc);
        expect(handle.hotArtifactRoomIdsForTests()).toEqual([ARTIFACT_ID]);
        return { fragment: replacement, doc: replacementDoc };
      };

      try {
        handle.projection.apply({ installedArm: "lanes" }, revision);
        const initialLease = handle.store
          .getState()
          .acquireResidentArtifactBodyLease(ARTIFACT_ID, "linger");
        await initialLease.resident;
        const initialFragment = handle.store
          .getState()
          .getArtifactFragment(ARTIFACT_ID);
        if (initialFragment === null || initialFragment.doc === null) {
          throw new Error("initial artifact body did not become resident");
        }

        typeInto(initialFragment, `${settlement} predecessor`);
        expect(worker.pendingBodyUpdateCallIds).toHaveLength(1);
        const replacement = await replaceResident(initialFragment.doc);
        expect(handle.store.getState().isDirty).toBe(false);
        expect(worker.pendingBodyUpdateCallIds).toHaveLength(1);

        if (settlement === "dropped") {
          worker.respondBodyUpdateDropped("predecessor retired");
        } else {
          worker.respondBodyUpdateError("Error", "late worker failure");
        }
        await drainRejections();

        // The distinct replacement was resident before settlement, so this is
        // not a vacuous "nothing remained to dirty" assertion. Ablation:
        // without the dispatched-generation fence, each parameterized case
        // independently latches the replacement's same docKey dirty.
        expect(replacement.fragment.doc).toBe(replacement.doc);
        expect(handle.store.getState().isDirty).toBe(false);
      } finally {
        worker.unsubscribe();
        handle.dispose();
      }
    },
  );

  it("latches isDirty the instant a body edit posts, before the worker answers either way", async () => {
    // The cap's data-loss gate reads `isDirty` synchronously on
    // every prune walk, but until this fix `onLocalDocUpdate` only latched it
    // on a PROVEN refusal - the window between posting `body/update` and that
    // answer arriving read `isDirty: false` although the edit exists ONLY in
    // main's live doc and the worker has not yet said it took ownership. The
    // previous `isClean()` transport clause covered this window by accident,
    // by refusing to evict ANY session with a non-`open` transport; the
    // data-loss gate that replaced it does not, so a synchronous session
    // check racing this exact window would have read the epic as evictable
    // and `dispose()`d it - discarding the edit for good.
    const pair = createFakeBridgePair("sync");
    const worker = createWorkerSide(pair);
    const main = createMainBridgeEndpoint(pair.main, stubMainCallHandlers({}));
    const binding: EpicRuntimeBinding = {
      port: main,
      command: () => {},
      awarenessOut: () => {},
      currentUser: () => {},
      detach: () => {},
      dispose: () => {},
    };
    const handle = createOpenEpicStore({
      epicId: `${EPIC_ID}-in-flight`,
      userId: null,
      hostId: "test-host",
      onWakeTransport: () => undefined,
      runtime: binding,
      accounting: createProcessBackedAccountingPort({
        hostId: "test-host",
        epicId: `${EPIC_ID}-in-flight`,
        environment: createRendererRuntimeEnvironment(),
      }),
    });

    try {
      handle.projection.apply({ installedArm: "lanes" }, 1);
      const lease = handle.store
        .getState()
        .acquireResidentArtifactBodyLease(ARTIFACT_ID, "linger");
      await lease.resident;
      const fragment = handle.store.getState().getArtifactFragment(ARTIFACT_ID);
      if (fragment === null) {
        throw new Error("artifact body did not become resident");
      }
      expect(handle.store.getState().isDirty).toBe(false);

      typeInto(fragment, "in flight");
      // The call is genuinely outstanding, not "nothing happened" wearing the
      // assertion below's clothes - the worker has not been told to answer it.
      expect(worker.pendingBodyUpdateCallIds).toHaveLength(1);
      // SYNCHRONOUS: no await, no drain. This is the exact tick a prune walk
      // would read if it ran right now.
      expect(handle.store.getState().isDirty).toBe(true);

      // A worker verdict of `false` cannot clear it while the call it would
      // have to prove is still unanswered - the same rule the refusal arms
      // pin, extended to the window BEFORE the answer is known at all.
      // `artifactRooms: ready` is re-affirmed here for the same reason the
      // refusal arms' own patch carries it: every `applyProjection` call ends
      // by reconciling residency against the CURRENT room state, and this is
      // the first one since materialize - omitting it would drop the body as
      // a room that never announced ready, retiring the doc on an unrelated
      // path and proving nothing about the pending latch this line exists to
      // pin.
      handle.projection.apply(
        {
          artifactRooms: {
            stateByArtifactId: { [ARTIFACT_ID]: "ready" },
            bodySyncingByArtifactId: {},
          },
          isDirty: false,
        },
        2,
      );
      expect(handle.store.getState().isDirty).toBe(true);

      // Settling it - here, as a drop - releases the pending latch; the
      // refusal arms above already pin what happens to `isDirty` from there.
      // The point of this test is everything ABOVE this line: it was already
      // `true` before the worker said anything at all.
      worker.respondBodyUpdateDropped("closing the in-flight window");
      await drainRejections();
      expect(handle.store.getState().isDirty).toBe(true);
    } finally {
      worker.unsubscribe();
      handle.dispose();
    }
  });
});

/** The real store over the fake pair, as the cases above build it. */
function openStore(epicId: string): {
  readonly worker: WorkerSide;
  readonly handle: OpenEpicStoreHandle;
  readonly close: () => void;
} {
  const pair = createFakeBridgePair("sync");
  const worker = createWorkerSide(pair);
  const main = createMainBridgeEndpoint(pair.main, stubMainCallHandlers({}));
  const binding: EpicRuntimeBinding = {
    port: main,
    command: () => {},
    awarenessOut: () => {},
    currentUser: () => {},
    detach: () => {},
    dispose: () => {},
  };
  const handle = createOpenEpicStore({
    epicId,
    userId: null,
    hostId: "test-host",
    onWakeTransport: () => undefined,
    runtime: binding,
    accounting: createProcessBackedAccountingPort({
      hostId: "test-host",
      epicId,
      environment: createRendererRuntimeEnvironment(),
    }),
  });
  return {
    worker,
    handle,
    close: () => {
      worker.unsubscribe();
      handle.dispose();
    },
  };
}

describe("a typed edit with no device copy (open-epic store.ts)", () => {
  it("a first install that fails after its document became resident leaves no document to type into, and the next install keeps what is typed", async () => {
    const errorSpy = vi.spyOn(appLogger, "error").mockImplementation(() => {});
    const { worker, handle, close } = openStore(`${EPIC_ID}-install-fault`);
    try {
      handle.projection.apply({ installedArm: "lanes" }, 1);
      // The fault: one subscriber of the store throws as the body becomes
      // resident, after the document is in place and before it is displayed.
      const before = handle.store.getState().bodyResidencyVersion;
      let faults = 0;
      const unsubscribe = handle.store.subscribe((state) => {
        if (faults > 0 || state.bodyResidencyVersion === before) return;
        faults += 1;
        throw new Error("subscriber fault");
      });
      const lease = handle.store
        .getState()
        .acquireResidentArtifactBodyLease(ARTIFACT_ID, "linger");
      await drainRejections();
      unsubscribe();

      expect(faults).toBe(1);
      expect(errorSpy).toHaveBeenCalledWith(
        "[open-epic] body obligation could not advance",
        { docKey: ARTIFACT_ID },
        expect.any(Error),
      );
      // No display was set, so a word typed into this document would be kept
      // nowhere. There must be no document for an editor to bind.
      expect(
        handle.store.getState().getArtifactFragment(ARTIFACT_ID),
      ).toBeNull();

      handle.store.getState().retryArtifactBody(ARTIFACT_ID);
      await lease.resident;
      const fragment = handle.store.getState().getArtifactFragment(ARTIFACT_ID);
      if (fragment === null) {
        throw new Error("artifact body did not become resident on the retry");
      }
      errorSpy.mockClear();
      typeInto(fragment, "typed");
      expect(worker.bodyUpdateRequests).toEqual([
        expect.objectContaining({ rendererOwned: true }),
      ]);
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
      close();
    }
  });

  it("logs a typed edit that reaches no display on the lanes arm", async () => {
    const errorSpy = vi.spyOn(appLogger, "error").mockImplementation(() => {});
    const { worker, handle, close } = openStore(`${EPIC_ID}-no-display`);
    try {
      // The one way this file has to a resident body with no display: the
      // body is made resident before the arm is known, so through the lease
      // bridge and not through the named bodies.
      const lease = handle.store
        .getState()
        .acquireResidentArtifactBodyLease(ARTIFACT_ID, "linger");
      await lease.resident;
      handle.projection.apply({ installedArm: "lanes" }, 1);
      const fragment = handle.store.getState().getArtifactFragment(ARTIFACT_ID);
      if (fragment === null) {
        throw new Error("artifact body did not become resident");
      }

      typeInto(fragment, "typed");

      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(errorSpy).toHaveBeenCalledWith(
        "[open-epic] typed body edit has no device copy",
        { docKey: ARTIFACT_ID, reason: "no-display" },
        expect.any(Error),
      );
      // Reported, and sent as before: the line changes no behaviour.
      expect(worker.bodyUpdateRequests).toEqual([
        expect.not.objectContaining({ rendererOwned: true }),
      ]);
    } finally {
      errorSpy.mockRestore();
      close();
    }
  });

  it("a document resident before a failing install stays, with the words only the window holds", async () => {
    const errorSpy = vi.spyOn(appLogger, "error").mockImplementation(() => {});
    const { worker, handle, close } = openStore(`${EPIC_ID}-resident-before`);
    try {
      // As above: resident through the lease bridge, with no display.
      handle.store
        .getState()
        .acquireResidentArtifactBodyLease(ARTIFACT_ID, "linger");
      await drainRejections();
      handle.projection.apply({ installedArm: "lanes" }, 1);
      const fragment = handle.store.getState().getArtifactFragment(ARTIFACT_ID);
      if (fragment === null) {
        throw new Error("artifact body did not become resident");
      }
      // The worker held no copy of the body: the window's document is the
      // only holder of the word.
      typeInto(fragment, "typed");
      worker.respondBodyUpdateDropped("no replica");
      await drainRejections();

      // The fault: the named bodies' first install applies the server's words
      // to that document in place, and one of its observers throws.
      worker.setSeedText("from the server");
      const observer = (): void => {
        throw new Error("observer fault");
      };
      fragment.observeDeep(observer);
      errorSpy.mockClear();
      handle.store
        .getState()
        .acquireResidentArtifactBodyLease(ARTIFACT_ID, "linger");
      await drainRejections();
      fragment.unobserveDeep(observer);

      expect(errorSpy).toHaveBeenCalledWith(
        "[open-epic] body obligation could not advance",
        { docKey: ARTIFACT_ID },
        expect.any(Error),
      );
      const kept = handle.store.getState().getArtifactFragment(ARTIFACT_ID);
      expect(kept).toBe(fragment);
      expect(kept?.toJSON()).toContain("typed");
    } finally {
      errorSpy.mockRestore();
      close();
    }
  });
});
