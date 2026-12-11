import { afterEach, beforeEach, expect, it, onTestFinished } from "vitest";
import * as Y from "yjs";
import type { HeldArtifactBody } from "@/stores/epics/open-epic/session-registry";
import type {
  BodyEditorBinding,
  BodyEditorHandoff,
  OpenEpicStoreHandle,
  PreparedBodyEditorInstall,
} from "@/stores/epics/open-epic/store";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import {
  edits,
  openReleaseRig,
  makeBodyFromUpdate,
  prepareHeldBodyReleaseWorld,
  type ReleaseRig,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import { assertTestFixture } from "@/lib/registries/test-support/epic-session-pool-test-support";
import { registerRecordingBodyEditorHandoff } from "@/lib/registries/test-support/recording-body-editor-handoff";
import { waitFor } from "@testing-library/react";
import {
  isMainToWorkerFrame,
  isWorkerToMainFrame,
  type WorkerToMainFrame,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { BridgeMessageEventLike } from "@traycer-clients/shared/replica-runtime/worker/bridge-transports";

let restoreWorld: (() => void) | null = null;

beforeEach(() => {
  restoreWorld = prepareHeldBodyReleaseWorld();
});

afterEach(() => {
  restoreWorld?.();
  restoreWorld = null;
});

interface RecordedCarryCall {
  readonly admission: string;
  readonly updateIsNull: boolean;
}

function holdNullPrepareReply(): {
  readonly ready: Promise<void>;
  readonly calls: RecordedCarryCall[];
  readonly admitted: () => boolean;
  release(): void;
} {
  const spawn = getEpicRuntimeWorkerFactoryOverride();
  assertTestFixture(spawn, "expected the release rig's worker factory");
  let notifyReady: () => void = () => {};
  const ready = new Promise<void>((resolve) => {
    notifyReady = resolve;
  });
  const calls: RecordedCarryCall[] = [];
  let held:
    | {
        readonly event: BridgeMessageEventLike;
        readonly listener: (event: BridgeMessageEventLike) => void;
      }
    | undefined;
  let heldAdmitted = false;
  let replyHeld = false;
  __setEpicRuntimeWorkerFactoryForTests(() => {
    const worker = spawn();
    const prepareIds = new Set<number>();
    return {
      ...worker,
      postMessage: (message, transfer) => {
        if (
          isMainToWorkerFrame(message) &&
          message.frame === "call" &&
          message.call.kind === "body/accept-carry"
        ) {
          const { admission, update } = message.call.request;
          calls.push({
            admission: admission ?? "unmanaged",
            updateIsNull: update === null,
          });
          if (admission === "prepare" && update === null)
            prepareIds.add(message.callId);
        }
        worker.postMessage(message, transfer);
      },
      addEventListener: (type, listener) => {
        worker.addEventListener(type, (event: BridgeMessageEventLike) => {
          if (
            !replyHeld &&
            isWorkerToMainFrame(event.data) &&
            event.data.frame === "result" &&
            prepareIds.has(event.data.callId)
          ) {
            replyHeld = true;
            prepareIds.delete(event.data.callId);
            held = { event, listener };
            if (event.data.result.outcome === "ok") {
              heldAdmitted =
                "admitted" in event.data.result.value &&
                event.data.result.value.admitted === true;
            }
            notifyReady();
            return;
          }
          listener(event);
        });
      },
    };
  });
  return {
    ready,
    calls,
    admitted: () => heldAdmitted,
    release: () => {
      assertTestFixture(held, "expected the equality prepare reply to be held");
      held.listener(held.event);
      held = undefined;
    },
  };
}

function falsifyNextNullCommitCoverage(): {
  readonly calls: RecordedCarryCall[];
  readonly falseReply: Promise<void>;
  readonly falseReplies: () => number;
  readonly nullCommitCount: () => number;
  readonly takeoverSeedCount: () => number;
  readonly bodyDocIn: () => readonly {
    readonly artifactMatches: boolean;
    readonly docGuidMatches: boolean;
    readonly attachmentMatches: boolean;
  }[];
  observeTarget(
    artifactId: string,
    read: () => {
      readonly docGuid: string | null;
      readonly attachment: string | null;
    } | null,
  ): void;
} {
  const spawn = getEpicRuntimeWorkerFactoryOverride();
  assertTestFixture(spawn, "expected the release rig's worker factory");
  let notifyFalseReply: () => void = () => {};
  const falseReply = new Promise<void>((resolve) => {
    notifyFalseReply = resolve;
  });
  const calls: RecordedCarryCall[] = [];
  const bodyDocIn: {
    readonly artifactMatches: boolean;
    readonly docGuidMatches: boolean;
    readonly attachmentMatches: boolean;
  }[] = [];
  let falseReplies = 0;
  let takeoverSeedCalls = 0;
  let artifactId = "";
  let readTargetIdentity: () => {
    readonly docGuid: string | null;
    readonly attachment: string | null;
  } | null = () => null;
  __setEpicRuntimeWorkerFactoryForTests(() => {
    const worker = spawn();
    const nullCommitIds = new Set<number>();
    return {
      ...worker,
      postMessage: (message, transfer) => {
        if (
          isMainToWorkerFrame(message) &&
          message.frame === "call" &&
          message.call.kind === "body/accept-carry"
        ) {
          const { admission, update } = message.call.request;
          calls.push({
            admission: admission ?? "unmanaged",
            updateIsNull: update === null,
          });
          if (admission === "commit" && update === null)
            nullCommitIds.add(message.callId);
        }
        if (
          isMainToWorkerFrame(message) &&
          message.frame === "call" &&
          message.call.kind === "body/takeover-seed"
        )
          takeoverSeedCalls += 1;
        worker.postMessage(message, transfer);
      },
      addEventListener: (type, listener) => {
        worker.addEventListener(type, (event: BridgeMessageEventLike) => {
          if (
            isWorkerToMainFrame(event.data) &&
            event.data.frame === "event" &&
            event.data.event.kind === "body/doc-in"
          ) {
            const expected = readTargetIdentity();
            bodyDocIn.push({
              artifactMatches: event.data.event.docKey === artifactId,
              docGuidMatches:
                expected !== null &&
                event.data.event.docGuid === expected.docGuid,
              attachmentMatches:
                expected !== null &&
                event.data.event.attachment === expected.attachment,
            });
          }
          if (
            falseReplies === 0 &&
            isWorkerToMainFrame(event.data) &&
            event.data.frame === "result" &&
            nullCommitIds.delete(event.data.callId) &&
            event.data.result.outcome === "ok" &&
            "covered" in event.data.result.value &&
            event.data.result.value.covered
          ) {
            falseReplies += 1;
            notifyFalseReply();
            const rewritten: WorkerToMainFrame = {
              ...event.data,
              result: {
                outcome: "ok",
                value: { ...event.data.result.value, covered: false },
              },
            };
            listener({ data: rewritten });
            return;
          }
          listener(event);
        });
      },
    };
  });
  return {
    calls,
    bodyDocIn: () => bodyDocIn,
    falseReply,
    falseReplies: () => falseReplies,
    takeoverSeedCount: () => takeoverSeedCalls,
    nullCommitCount: () =>
      calls.filter((call) => call.admission === "commit" && call.updateIsNull)
        .length,
    observeTarget: (nextArtifactId, read) => {
      artifactId = nextArtifactId;
      readTargetIdentity = read;
    },
  };
}

function registerFirstPrepareRefusal(
  source: OpenEpicStoreHandle,
  artifactId: string,
): {
  readonly firstRefusal: Promise<void>;
  readonly installed: () => BodyEditorBinding | null;
  readonly prepareCount: () => number;
  notifyInputSettled(): void;
  unregister(): void;
} {
  const state = source.store.getState();
  const fragment = state.getArtifactFragment(artifactId);
  assertTestFixture(fragment, "expected the outgoing artifact fragment");
  const doc = fragment.doc;
  assertTestFixture(doc, "expected the outgoing body document");
  const awareness = state.getArtifactBodyAwareness(artifactId);
  assertTestFixture(awareness, "expected outgoing body awareness");
  const outgoing: BodyEditorBinding = { doc, fragment, awareness };
  let currentBinding = outgoing;
  let installed: BodyEditorBinding | null = null;
  let prepareCount = 0;
  let notifyFirstRefusal: () => void = () => {};
  const firstRefusal = new Promise<void>((resolve) => {
    notifyFirstRefusal = resolve;
  });
  const inputListeners = new Set<() => void>();
  const handoff: BodyEditorHandoff = {
    drain: () => true,
    composing: () => false,
    onInputSettled: (listener) => {
      inputListeners.add(listener);
      return () => inputListeners.delete(listener);
    },
    ownsBinding: (binding) =>
      binding.doc === currentBinding.doc &&
      binding.fragment === currentBinding.fragment &&
      binding.awareness === currentBinding.awareness,
    prepareInstall: (binding): PreparedBodyEditorInstall | null => {
      prepareCount += 1;
      if (prepareCount === 1) {
        notifyFirstRefusal();
        return null;
      }
      return {
        install: () => {
          currentBinding = binding;
          installed = binding;
        },
        fallback: (error) => {
          throw error;
        },
        dispose: () => undefined,
      };
    },
  };
  const unregister = source.registerBodyEditorInstall?.(artifactId, handoff);
  assertTestFixture(unregister, "expected outgoing handoff registration");
  return {
    firstRefusal,
    installed: () => installed,
    prepareCount: () => prepareCount,
    notifyInputSettled: () => {
      for (const listener of [...inputListeners]) listener();
    },
    unregister,
  };
}

async function openEqualityRig(name: string) {
  const rig = await openReleaseRig({
    name,
    paragraphs: ["synthetic base"],
    staysOnComputer: false,
    recordMountedEditor: false,
    minors: { pool: 5, computer: 5 },
  });
  rig.otherWindowTypesOnPool("synthetic peer");
  await rig.type(edits.append(0, "synthetic acknowledged"));
  await rig.poolAnswers(72, undefined);
  await rig.poolLeaves();
  const current = __getOpenEpicRegistryForTests().peek(`epic-${name}`);
  assertTestFixture(current, "expected the source session");
  const fragment = current.store.getState().getArtifactFragment(rig.artifactId);
  assertTestFixture(fragment, "expected the source body fragment");
  assertTestFixture(fragment.doc, "expected the source body document");
  const beforeLocal = Y.encodeStateVector(fragment.doc);
  rig.typeWithoutSending(edits.append(0, "synthetic local"));
  const authored = Y.encodeStateAsUpdate(fragment.doc, beforeLocal);
  const makeBody = makeBodyFromUpdate(
    Y.mergeUpdates([rig.poolSavedUpdate(), authored]),
  );
  return { rig, makeBody };
}

async function heldSource(rig: ReleaseRig, name: string) {
  const registry = __getOpenEpicRegistryForTests();
  const read = () => registry.heldArtifactBody(`epic-${name}`, rig.artifactId);
  let held = read();
  if (held === null) {
    held = await new Promise<HeldArtifactBody>((resolve) => {
      const unsubscribe = registry.subscribe(() => {
        const current = read();
        if (current === null) return;
        unsubscribe();
        resolve(current);
      });
      const current = read();
      if (current !== null) {
        unsubscribe();
        resolve(current);
      }
    });
  }
  const fragment = held.source.store
    .getState()
    .getArtifactFragment(rig.artifactId);
  assertTestFixture(fragment, "expected outgoing artifact body");
  return { held, fragment };
}

it("wakes a refused reserved equality from editor input settlement", async () => {
  const name = "refusal-wakes-equality-preflight";
  const { rig, makeBody } = await openEqualityRig(name);
  const prepare = holdNullPrepareReply();
  const seeding = rig.computerSeeds({
    paragraphs: [
      "synthetic base synthetic peer synthetic acknowledged synthetic local",
    ],
    position: 72,
    makeBody,
  });
  const { held } = await heldSource(rig, name);
  const handoff = registerFirstPrepareRefusal(held.source, rig.artifactId);
  onTestFinished(() => handoff.unregister());
  await prepare.ready;

  expect(prepare.admitted()).toBe(true);
  expect(
    prepare.calls.some(
      (call) => call.admission === "prepare" && call.updateIsNull,
    ),
  ).toBe(true);
  expect(held.source.readOwedBodyCuts?.(rig.artifactId)).toHaveLength(1);
  prepare.release();
  await handoff.firstRefusal;
  expect(handoff.prepareCount()).toBe(1);
  expect(
    __getOpenEpicRegistryForTests().heldArtifactBody(
      `epic-${name}`,
      rig.artifactId,
    )?.source,
  ).toBe(held.source);
  expect(held.source.readOwedBodyCuts?.(rig.artifactId)).toHaveLength(1);

  handoff.notifyInputSettled();
  await seeding;
  await rig.reaches({
    text: [
      "synthetic base synthetic peer synthetic acknowledged synthetic local",
    ],
    order: "exact",
  });
  expect(handoff.prepareCount()).toBe(2);
  expect(handoff.installed()).not.toBeNull();
  expect(rig.snapshot().computerWrites).toBe(0);
});

it("keeps a null-update cut owed after false worker coverage and retries on same-target authority coverage", async () => {
  const name = "refusal-wakes-false-null-coverage";
  const { rig, makeBody } = await openEqualityRig(name);
  const coverage = falsifyNextNullCommitCoverage();
  const seeding = rig.computerSeeds({
    paragraphs: [
      "synthetic base synthetic peer synthetic acknowledged synthetic local",
    ],
    position: 72,
    makeBody,
  });
  const { held } = await heldSource(rig, name);
  const handoff = registerRecordingBodyEditorHandoff(
    held.source,
    rig.artifactId,
    () => true,
  );
  onTestFinished(() => handoff.unregister());
  await coverage.falseReply;

  expect(
    coverage.calls.some(
      (call) => call.admission === "commit" && call.updateIsNull,
    ),
  ).toBe(true);
  expect(coverage.falseReplies()).toBe(1);
  expect(held.source.readOwedBodyCuts?.(rig.artifactId)).toHaveLength(1);
  expect(coverage.nullCommitCount()).toBe(1);
  expect(
    __getOpenEpicRegistryForTests()
      .bodyCarrySources(`epic-${name}`)
      .includes(held.source),
  ).toBe(true);
  expect(handoff.installed()).not.toBeNull();

  await seeding;
  const current = __getOpenEpicRegistryForTests().peek(`epic-${name}`);
  assertTestFixture(current, "expected current successor handle");
  coverage.observeTarget(rig.artifactId, () => {
    const rooms = current.store.getState().artifactRooms;
    const docGuid = rooms.docGuidByArtifactId?.[rig.artifactId];
    const attachment = rooms.attachmentByArtifactId?.[rig.artifactId];
    return docGuid === undefined || attachment === undefined
      ? null
      : { docGuid, attachment };
  });
  const bodyDocInBefore = coverage.bodyDocIn().length;
  const takeoverSeedBeforePeerProof = coverage.takeoverSeedCount();
  await rig.computerEdits(
    edits.append(0, "synthetic proof edge"),
    73,
    "frame-only",
  );
  const bodyDocIn = coverage.bodyDocIn().slice(bodyDocInBefore);
  expect(
    bodyDocIn.some(
      (event) =>
        event.artifactMatches &&
        event.docGuidMatches &&
        event.attachmentMatches,
    ),
  ).toBe(true);
  expect(coverage.nullCommitCount()).toBe(1);
  await waitFor(() =>
    expect(coverage.takeoverSeedCount()).toBeGreaterThan(
      takeoverSeedBeforePeerProof,
    ),
  );
  await rig.reaches({
    text: [
      "synthetic base synthetic peer synthetic acknowledged synthetic local synthetic proof edge",
    ],
    order: "exact",
  });
  expect(coverage.falseReplies()).toBe(1);
  expect(held.source.readOwedBodyCuts?.(rig.artifactId)).toHaveLength(0);
  expect(
    __getOpenEpicRegistryForTests().heldArtifactBody(
      `epic-${name}`,
      rig.artifactId,
    ),
  ).toBeNull();
});
