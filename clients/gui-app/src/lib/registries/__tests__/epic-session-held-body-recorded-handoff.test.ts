import { afterEach, beforeEach, expect, it, onTestFinished } from "vitest";
import * as Y from "yjs";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import type { HeldArtifactBody } from "@/stores/epics/open-epic/session-registry";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import {
  edits,
  openReleaseRig,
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
  BodyEditorBinding,
  BodyEditorHandoff,
  OpenEpicStoreHandle,
  PreparedBodyEditorInstall,
} from "@/stores/epics/open-epic/store";

let restoreWorld: (() => void) | null = null;

beforeEach(() => {
  restoreWorld = prepareHeldBodyReleaseWorld();
});

afterEach(() => {
  restoreWorld?.();
  restoreWorld = null;
});

function holdNextPrepareReply(): {
  readonly ready: Promise<void>;
  readonly cancelled: Promise<void>;
  requestUpdate(): Uint8Array | null | undefined;
  release(): void;
} {
  const spawn = getEpicRuntimeWorkerFactoryOverride();
  assertTestFixture(spawn, "expected the release rig's worker factory");
  let notifyReady: () => void = () => {};
  const ready = new Promise<void>((resolve) => {
    notifyReady = resolve;
  });
  let notifyCancelled: () => void = () => {};
  const cancelled = new Promise<void>((resolve) => {
    notifyCancelled = resolve;
  });
  let held:
    | {
        readonly event: BridgeMessageEventLike;
        readonly listener: (event: BridgeMessageEventLike) => void;
      }
    | undefined;
  let replyHeld = false;
  let preparedUpdate: Uint8Array | null | undefined;
  __setEpicRuntimeWorkerFactoryForTests(() => {
    const worker = spawn();
    const prepares = new Set<number>();
    return {
      ...worker,
      postMessage: (message, transfer) => {
        worker.postMessage(message, transfer);
        if (!isMainToWorkerFrame(message) || message.frame !== "call") return;
        if (
          message.call.kind === "body/accept-carry" &&
          message.call.request.admission === "cancel"
        )
          notifyCancelled();
        if (
          message.call.kind === "body/accept-carry" &&
          message.call.request.admission === "prepare"
        ) {
          prepares.add(message.callId);
          preparedUpdate = message.call.request.update;
        }
      },
      addEventListener: (type, listener) => {
        worker.addEventListener(type, (event: BridgeMessageEventLike) => {
          if (
            !replyHeld &&
            isWorkerToMainFrame(event.data) &&
            event.data.frame === "result" &&
            prepares.has(event.data.callId)
          ) {
            replyHeld = true;
            prepares.delete(event.data.callId);
            held = { event, listener };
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
    cancelled,
    requestUpdate: () => preparedUpdate,
    release: () => {
      assertTestFixture(held, "prepare reply was not held");
      held.listener(held.event);
      held = undefined;
    },
  };
}

function insertText(fragment: Y.XmlFragment, text: string): void {
  const paragraph = fragment.get(0);
  if (!(paragraph instanceof Y.XmlElement))
    throw new Error("expected body paragraph");
  const line = paragraph.get(0);
  if (!(line instanceof Y.XmlText)) throw new Error("expected paragraph text");
  line.insert(line.length, ` ${text}`);
}

function prepareRecordingHandoff(
  source: OpenEpicStoreHandle,
  artifactId: string,
  options:
    | {
        readonly blockDrain?: boolean;
        readonly blockPrepare?: boolean;
        readonly failInstall?: boolean;
      }
    | undefined,
) {
  const state = source.store.getState();
  const fragment = state.getArtifactFragment(artifactId);
  assertTestFixture(fragment, "expected the outgoing artifact fragment");
  const doc = fragment.doc;
  assertTestFixture(doc, "expected the outgoing fragment's document");
  const awareness = state.getArtifactBodyAwareness(artifactId);
  assertTestFixture(awareness, "expected the outgoing awareness");
  const outgoing: BodyEditorBinding = { doc, fragment, awareness };
  let currentBinding = outgoing;
  let installed: BodyEditorBinding | null = null;
  let fallbacks = 0;
  let disposals = 0;
  let canDrain = options?.blockDrain !== true;
  let canPrepare = options?.blockPrepare !== true;
  let notifyFirstPrepare: () => void = () => {};
  const firstPrepare = new Promise<void>((resolve) => {
    notifyFirstPrepare = resolve;
  });
  let drainCount = 0;
  let notifyFirstDrain = () => {};
  const firstDrain = new Promise<boolean>((resolve) => {
    notifyFirstDrain = () => resolve(canDrain);
  });
  const inputListeners = new Set<() => void>();
  const drainWaiters = new Set<() => void>();
  const handoff: BodyEditorHandoff = {
    drain: () => {
      drainCount += 1;
      if (drainCount === 1) notifyFirstDrain();
      for (const listener of [...drainWaiters]) listener();
      return canDrain;
    },
    onInputSettled: (listener) => {
      inputListeners.add(listener);
      return () => inputListeners.delete(listener);
    },
    ownsBinding: (binding) =>
      binding.doc === currentBinding.doc &&
      binding.fragment === currentBinding.fragment &&
      binding.awareness === currentBinding.awareness,
    prepareInstall: (binding): PreparedBodyEditorInstall | null => {
      notifyFirstPrepare();
      if (!canPrepare) return null;
      return {
        install: () => {
          if (options?.failInstall)
            throw new Error("synthetic editor install fault");
          currentBinding = binding;
          installed = binding;
        },
        fallback: (error) => {
          if (!options?.failInstall) throw error;
          fallbacks += 1;
          currentBinding = binding;
          installed = binding;
        },
        dispose: () => {
          disposals += 1;
        },
      };
    },
  };
  const unregister = source.registerBodyEditorInstall?.(artifactId, handoff);
  assertTestFixture(unregister, "expected store handoff registration");
  return {
    handoff,
    outgoing,
    installed: () => installed,
    fallbacks: () => fallbacks,
    disposals: () => disposals,
    firstDrain,
    firstPrepare,
    pendingInputUpdate: () => {
      const nextDrain = new Promise<void>((resolve) => {
        const listener = () => {
          drainWaiters.delete(listener);
          resolve();
        };
        drainWaiters.add(listener);
      });
      for (const listener of [...inputListeners]) listener();
      return nextDrain;
    },
    settleInput: () => {
      canDrain = true;
      canPrepare = true;
      for (const listener of [...inputListeners]) listener();
    },
    drainCount: () => drainCount,
    unregister,
  };
}

async function heldSource(rig: ReleaseRig, name: string) {
  const registry = __getOpenEpicRegistryForTests();
  const read = () => registry.heldArtifactBody(`epic-${name}`, rig.artifactId);
  const held =
    read() ??
    (await new Promise<HeldArtifactBody>((resolve) => {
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
    }));
  const fragment = held.source.store
    .getState()
    .getArtifactFragment(rig.artifactId);
  assertTestFixture(fragment, "expected outgoing artifact body");
  return { held, fragment };
}

it("installs the recorded successor binding with the late real-store cut", async () => {
  const name = "recorded-handoff-late-key";
  const rig = await openReleaseRig({
    name,
    paragraphs: ["published words"],
    staysOnComputer: false,
    recordMountedEditor: false,
    minors: { pool: 5, computer: 5 },
  });
  rig.otherWindowTypesOnPool("vn2a");
  await rig.type(edits.append(0, "vn2b"));
  await rig.poolAnswers(72, undefined);
  await rig.poolLeaves();
  const prepare = holdNextPrepareReply();
  await rig.computerSeeds({
    paragraphs: ["published words vn2a"],
    position: 71,
  });
  await rig.type(edits.append(0, "vn2c"));

  const { held, fragment } = await heldSource(rig, name);
  const handoff = prepareRecordingHandoff(
    held.source,
    rig.artifactId,
    undefined,
  );
  onTestFinished(handoff.unregister);
  expect(handoff.handoff.ownsBinding(handoff.outgoing)).toBe(true);
  const before = held.source.readOwedBodyCuts?.(rig.artifactId) ?? [];
  expect(before).toHaveLength(1);

  const move = rig.computerEdits(
    edits.after(0, "published words vn2a", "vn2b"),
    72,
    "now",
  );
  await prepare.ready;
  insertText(fragment, "late-tail");
  const after = held.source.readOwedBodyCuts?.(rig.artifactId) ?? [];
  expect(after).toHaveLength(2);
  expect(after[1]?.capture()).not.toBeNull();

  prepare.release();
  await move;
  await rig.reaches({
    text: ["published words vn2a vn2b vn2c late-tail"],
    order: "exact",
  });

  const installed = handoff.installed();
  assertTestFixture(
    installed,
    "expected the handoff to install the successor binding",
  );
  expect(installed).not.toBe(handoff.outgoing);
  expect(handoff.handoff.ownsBinding(installed)).toBe(true);
  expect(handoff.handoff.ownsBinding(handoff.outgoing)).toBe(false);
  expect(JSON.stringify(installed.fragment.toJSON())).toContain("late-tail");
  expect(rig.snapshot().computerWrites).toBe(1);
});

it("wakes a source retirement pin when the editor installs the successor", async () => {
  const name = "recorded-handoff-retirement-wake";
  const rig = await openReleaseRig({
    name,
    paragraphs: ["published words"],
    staysOnComputer: false,
    recordMountedEditor: false,
    minors: { pool: 5, computer: 5 },
  });
  rig.otherWindowTypesOnPool("vn2a");
  await rig.type(edits.append(0, "vn2b"));
  await rig.poolAnswers(72, undefined);
  await rig.poolLeaves();
  const prepare = holdNextPrepareReply();
  await rig.computerSeeds({
    paragraphs: ["published words vn2a"],
    position: 71,
  });
  await rig.type(edits.append(0, "vn2c"));
  const { held } = await heldSource(rig, name);
  const handoff = prepareRecordingHandoff(
    held.source,
    rig.artifactId,
    undefined,
  );
  onTestFinished(handoff.unregister);
  rig.closeTile();

  const abort = new AbortController();
  onTestFinished(() => abort.abort());
  const pin = held.source.pinBodyCarry?.(abort.signal, {
    artifactId: rig.artifactId,
  });
  assertTestFixture(pin, "expected a source retirement pin");
  let resolved = false;
  const result = pin.manifest.then((manifest) => {
    resolved = true;
    return manifest;
  });
  await Promise.resolve();
  expect(resolved).toBe(false);
  const move = rig.computerEdits(
    edits.after(0, "published words vn2a", "vn2b"),
    72,
    "now",
  );
  await prepare.ready;
  prepare.release();
  await move;
  expect(handoff.installed()).not.toBeNull();
  await result;
  expect(resolved).toBe(true);
});

it("retries a mounted handoff when its editor registers after preparation", async () => {
  const name = "recorded-handoff-late-registration";
  const rig = await openReleaseRig({
    name,
    paragraphs: ["published words"],
    staysOnComputer: false,
    recordMountedEditor: false,
    minors: { pool: 5, computer: 5 },
  });
  rig.otherWindowTypesOnPool("vn2a");
  await rig.type(edits.append(0, "vn2b"));
  await rig.poolAnswers(72, undefined);
  await rig.poolLeaves();
  const prepare = holdNextPrepareReply();
  await rig.computerSeeds({
    paragraphs: ["published words vn2a"],
    position: 71,
  });
  await rig.type(edits.append(0, "vn2c"));
  const { held } = await heldSource(rig, name);
  const move = rig.computerEdits(
    edits.after(0, "published words vn2a", "vn2b"),
    72,
    "now",
  );
  await prepare.ready;
  prepare.release();
  await prepare.cancelled;
  expect(
    __getOpenEpicRegistryForTests().heldArtifactBody(
      `epic-${name}`,
      rig.artifactId,
    ),
  ).toBe(held);
  const handoff = prepareRecordingHandoff(
    held.source,
    rig.artifactId,
    undefined,
  );
  onTestFinished(handoff.unregister);
  await move;
  await rig.reaches({
    text: ["published words vn2a vn2b vn2c"],
    order: "exact",
  });
  expect(handoff.installed()).not.toBeNull();
});

it("retries when a mounted tile closes before its handoff registers", async () => {
  const name = "recorded-handoff-close-before-registration";
  const rig = await openReleaseRig({
    name,
    paragraphs: ["published words"],
    staysOnComputer: false,
    recordMountedEditor: false,
    minors: { pool: 5, computer: 5 },
  });
  rig.otherWindowTypesOnPool("vn2a");
  await rig.type(edits.append(0, "vn2b"));
  await rig.poolAnswers(72, undefined);
  await rig.poolLeaves();
  const prepare = holdNextPrepareReply();
  await rig.computerSeeds({
    paragraphs: ["published words vn2a"],
    position: 71,
  });
  await rig.type(edits.append(0, "vn2c"));
  const { held } = await heldSource(rig, name);
  const move = rig.computerEdits(
    edits.after(0, "published words vn2a", "vn2b"),
    72,
    "now",
  );
  await prepare.ready;
  prepare.release();
  await prepare.cancelled;
  expect(
    __getOpenEpicRegistryForTests().heldArtifactBody(
      `epic-${name}`,
      rig.artifactId,
    ),
  ).toBe(held);
  rig.closeTile();
  await move;
  expect(
    __getOpenEpicRegistryForTests().heldArtifactBody(
      `epic-${name}`,
      rig.artifactId,
    ),
  ).toBeNull();
});

it("retries a refused prepare when the successor becomes writable", async () => {
  const name = "recorded-handoff-admission-wake";
  const rig = await openReleaseRig({
    name,
    paragraphs: ["published words"],
    staysOnComputer: false,
    recordMountedEditor: false,
    minors: { pool: 5, computer: 5 },
  });
  rig.otherWindowTypesOnPool("vn2a");
  await rig.type(edits.append(0, "vn2b"));
  await rig.poolAnswers(72, undefined);
  await rig.poolLeaves();
  const prepare = holdNextPrepareReply();
  await rig.computerSeeds({
    paragraphs: ["published words vn2a"],
    position: 71,
  });
  await rig.type(edits.append(0, "vn2c"));
  const { held } = await heldSource(rig, name);
  const handoff = prepareRecordingHandoff(
    held.source,
    rig.artifactId,
    undefined,
  );
  onTestFinished(handoff.unregister);
  const successor = __getOpenEpicRegistryForTests().peek(`epic-${name}`);
  assertTestFixture(successor, "expected the successor store");
  const setReadOnly = (readOnly: boolean) =>
    successor.store.setState((state) => {
      const readOnlyByArtifactId = {
        ...state.artifactRooms.readOnlyByArtifactId,
      };
      if (readOnly) readOnlyByArtifactId[rig.artifactId] = true;
      else delete readOnlyByArtifactId[rig.artifactId];
      return {
        artifactRooms: { ...state.artifactRooms, readOnlyByArtifactId },
      };
    });
  const move = rig.computerEdits(
    edits.after(0, "published words vn2a", "vn2b"),
    72,
    "now",
  );
  await prepare.ready;
  setReadOnly(true);
  prepare.release();
  await prepare.cancelled;
  expect(handoff.installed()).toBeNull();
  expect(
    __getOpenEpicRegistryForTests().heldArtifactBody(
      `epic-${name}`,
      rig.artifactId,
    ),
  ).toBe(held);
  setReadOnly(false);
  await move;
  await rig.reaches({
    text: ["published words vn2a vn2b vn2c"],
    order: "exact",
  });
  expect(handoff.installed()).not.toBeNull();
});

it("keeps the outgoing cut when the prepared successor reconnects and retries when it returns", async () => {
  const name = "recorded-handoff-stale-room";
  const rig = await openReleaseRig({
    name,
    paragraphs: ["published words"],
    staysOnComputer: false,
    recordMountedEditor: false,
    minors: { pool: 5, computer: 5 },
  });
  rig.otherWindowTypesOnPool("vn2a");
  await rig.type(edits.append(0, "vn2b"));
  await rig.poolAnswers(72, undefined);
  await rig.poolLeaves();
  const prepare = holdNextPrepareReply();
  await rig.computerSeeds({
    paragraphs: ["published words vn2a"],
    position: 71,
  });
  await rig.type(edits.append(0, "vn2c"));
  const { held, fragment } = await heldSource(rig, name);
  const handoff = prepareRecordingHandoff(
    held.source,
    rig.artifactId,
    undefined,
  );
  onTestFinished(handoff.unregister);
  const move = rig.computerEdits(
    edits.after(0, "published words vn2a", "vn2b"),
    72,
    "now",
  );
  await prepare.ready;
  insertText(fragment, "late-tail");
  rig.computerAway();
  await rig.send();
  prepare.release();
  await move;
  expect(handoff.installed()).toBeNull();
  expect(handoff.handoff.ownsBinding(handoff.outgoing)).toBe(true);
  expect(
    __getOpenEpicRegistryForTests().heldArtifactBody(
      `epic-${name}`,
      rig.artifactId,
    ),
  ).toBe(held);
  expect(held.source.readOwedBodyCuts?.(rig.artifactId)).toHaveLength(2);
  await rig.computerComesBack(72, undefined);
  await rig.reaches({
    text: ["published words vn2a vn2b vn2c late-tail"],
    order: "exact",
  });
  expect(JSON.stringify(handoff.installed()?.fragment.toJSON())).toContain(
    "late-tail",
  );
  expect(rig.snapshot().computerWrites).toBe(1);
});

it("leaves the outgoing body unchanged on editor preparation refusal and retries on settlement", async () => {
  const name = "recorded-handoff-prepare-refusal";
  const rig = await openReleaseRig({
    name,
    paragraphs: ["published words"],
    staysOnComputer: false,
    recordMountedEditor: false,
    minors: { pool: 5, computer: 5 },
  });
  rig.otherWindowTypesOnPool("vn2a");
  await rig.type(edits.append(0, "vn2b"));
  await rig.poolAnswers(72, undefined);
  await rig.poolLeaves();
  const prepare = holdNextPrepareReply();
  await rig.computerSeeds({
    paragraphs: ["published words vn2a"],
    position: 71,
  });
  await rig.type(edits.append(0, "vn2c"));
  const { held, fragment } = await heldSource(rig, name);
  const firstEditor = prepareRecordingHandoff(
    held.source,
    rig.artifactId,
    undefined,
  );
  onTestFinished(firstEditor.unregister);
  const handoff = prepareRecordingHandoff(held.source, rig.artifactId, {
    blockPrepare: true,
  });
  onTestFinished(handoff.unregister);
  const move = rig.computerEdits(
    edits.after(0, "published words vn2a", "vn2b"),
    72,
    "now",
  );
  await prepare.ready;
  insertText(fragment, "late-tail");
  prepare.release();
  await handoff.firstPrepare;
  expect(handoff.installed()).toBeNull();
  expect(firstEditor.installed()).toBeNull();
  expect(firstEditor.disposals()).toBe(1);
  expect(handoff.handoff.ownsBinding(handoff.outgoing)).toBe(true);
  expect(
    __getOpenEpicRegistryForTests().heldArtifactBody(
      `epic-${name}`,
      rig.artifactId,
    ),
  ).toBe(held);
  expect(held.source.readOwedBodyCuts?.(rig.artifactId)).toHaveLength(2);
  handoff.settleInput();
  await move;
  await rig.reaches({
    text: ["published words vn2a vn2b vn2c late-tail"],
    order: "exact",
  });
  expect(JSON.stringify(handoff.installed()?.fragment.toJSON())).toContain(
    "late-tail",
  );
  expect(firstEditor.installed()?.fragment).toBe(handoff.installed()?.fragment);
  expect(rig.snapshot().computerWrites).toBe(1);
});

it("retains all edits on the successor after an editor install fault", async () => {
  const name = "recorded-handoff-install-fault";
  const rig = await openReleaseRig({
    name,
    paragraphs: ["published words"],
    staysOnComputer: false,
    recordMountedEditor: false,
    minors: { pool: 5, computer: 5 },
  });
  rig.otherWindowTypesOnPool("vn2a");
  await rig.type(edits.append(0, "vn2b"));
  await rig.poolAnswers(72, undefined);
  await rig.poolLeaves();
  const prepare = holdNextPrepareReply();
  await rig.computerSeeds({
    paragraphs: ["published words vn2a"],
    position: 71,
  });
  await rig.type(edits.append(0, "vn2c"));
  const { held, fragment } = await heldSource(rig, name);
  const handoff = prepareRecordingHandoff(held.source, rig.artifactId, {
    failInstall: true,
  });
  onTestFinished(handoff.unregister);
  const move = rig.computerEdits(
    edits.after(0, "published words vn2a", "vn2b"),
    72,
    "now",
  );
  await prepare.ready;
  insertText(fragment, "late-tail");
  prepare.release();
  await move;
  await rig.reaches({
    text: ["published words vn2a vn2b vn2c late-tail"],
    order: "exact",
  });
  expect(handoff.fallbacks()).toBe(1);
  expect(JSON.stringify(handoff.installed()?.fragment.toJSON())).toContain(
    "late-tail",
  );
  expect(rig.snapshot().computerWrites).toBe(1);
});

it("keeps the accepted successor and its edits when a registry subscriber throws", async () => {
  const name = "recorded-handoff-publication-fault";
  const rig = await openReleaseRig({
    name,
    paragraphs: ["published words"],
    staysOnComputer: false,
    recordMountedEditor: false,
    minors: { pool: 5, computer: 5 },
  });
  rig.otherWindowTypesOnPool("vn2a");
  await rig.type(edits.append(0, "vn2b"));
  await rig.poolAnswers(72, undefined);
  await rig.poolLeaves();
  const prepare = holdNextPrepareReply();
  await rig.computerSeeds({
    paragraphs: ["published words vn2a"],
    position: 71,
  });
  await rig.type(edits.append(0, "vn2c"));
  const { held, fragment } = await heldSource(rig, name);
  const handoff = prepareRecordingHandoff(
    held.source,
    rig.artifactId,
    undefined,
  );
  onTestFinished(handoff.unregister);
  const move = rig.computerEdits(
    edits.after(0, "published words vn2a", "vn2b"),
    72,
    "now",
  );
  await prepare.ready;
  insertText(fragment, "late-tail");
  const registry = __getOpenEpicRegistryForTests();
  let threw = false;
  const unsubscribe = registry.subscribe(() => {
    if (handoff.installed() === null || threw) return;
    threw = true;
    throw new Error("synthetic publication fault");
  });
  onTestFinished(unsubscribe);
  prepare.release();
  await move;
  await rig.reaches({
    text: ["published words vn2a vn2b vn2c late-tail"],
    order: "exact",
  });
  expect(threw).toBe(true);
  expect(JSON.stringify(handoff.installed()?.fragment.toJSON())).toContain(
    "late-tail",
  );
  expect(rig.snapshot().computerWrites).toBe(1);
});

it("retries a refused drain on settlement without requiring another body cut", async () => {
  const name = "recorded-handoff-drain-settlement";
  const rig = await openReleaseRig({
    name,
    paragraphs: ["published words"],
    staysOnComputer: false,
    recordMountedEditor: false,
    minors: { pool: 5, computer: 5 },
  });
  rig.otherWindowTypesOnPool("vn2a");
  await rig.type(edits.append(0, "vn2b"));
  await rig.poolAnswers(72, undefined);
  await rig.poolLeaves();
  const prepare = holdNextPrepareReply();
  await rig.computerSeeds({
    paragraphs: ["published words vn2a"],
    position: 71,
  });
  await rig.type(edits.append(0, "vn2c"));
  const { held } = await heldSource(rig, name);
  const handoff = prepareRecordingHandoff(held.source, rig.artifactId, {
    blockDrain: true,
  });
  onTestFinished(handoff.unregister);

  const move = rig.computerEdits(
    edits.after(0, "published words vn2a", "vn2b"),
    72,
    "now",
  );
  await prepare.ready;
  prepare.release();
  await expect(handoff.firstDrain).resolves.toBe(false);
  expect(handoff.drainCount()).toBe(1);
  const cutsBeforeSettlement =
    held.source.readOwedBodyCuts?.(rig.artifactId) ?? [];
  expect(cutsBeforeSettlement).toHaveLength(1);

  await handoff.pendingInputUpdate();
  expect(handoff.drainCount()).toBe(2);
  expect(handoff.installed()).toBeNull();
  expect(held.source.readOwedBodyCuts?.(rig.artifactId)).toHaveLength(1);
  await handoff.pendingInputUpdate();
  expect(handoff.drainCount()).toBe(3);
  expect(handoff.installed()).toBeNull();

  handoff.settleInput();
  await move;
  await rig.reaches({
    text: ["published words vn2a vn2b vn2c"],
    order: "exact",
  });
  expect(handoff.drainCount()).toBeGreaterThan(1);
  const installed = handoff.installed();
  assertTestFixture(
    installed,
    "settled input should install the successor binding",
  );
  expect(JSON.stringify(installed.fragment.toJSON())).toContain("vn2c");
});

it("keeps the resident binding when a reserved equality needs no write", async () => {
  const name = "recorded-handoff-equality-resident";
  const rig = await openReleaseRig({
    name,
    paragraphs: ["published words"],
    staysOnComputer: false,
    recordMountedEditor: false,
    minors: { pool: 5, computer: 5 },
  });
  rig.otherWindowTypesOnPool("vn2a");
  await rig.type(edits.append(0, "vn2b"));
  await rig.poolAnswers(72, undefined);
  await rig.poolLeaves();
  rig.typeWithoutSending((fragment) => {
    const paragraph = fragment.get(0);
    if (!(paragraph instanceof Y.XmlElement))
      throw new Error("expected source paragraph");
    const text = paragraph.get(0);
    if (!(text instanceof Y.XmlText))
      throw new Error("expected source paragraph text");
    const at = text.length;
    text.insert(at, " x");
    text.delete(at, 2);
  });
  await rig.send();
  const prepare = holdNextPrepareReply();
  const seeding = rig.computerSeeds({
    paragraphs: ["published words vn2a vn2b"],
    position: 72,
    receipt: "pool-document",
  });
  const { held } = await heldSource(rig, name);
  const handoff = prepareRecordingHandoff(
    held.source,
    rig.artifactId,
    undefined,
  );
  onTestFinished(handoff.unregister);
  await prepare.ready;
  expect(prepare.requestUpdate()).toBeNull();
  const successor = __getOpenEpicRegistryForTests().peek(`epic-${name}`);
  assertTestFixture(successor, "expected the successor store");
  const resident = successor.store
    .getState()
    .getArtifactFragment(rig.artifactId);
  assertTestFixture(resident, "expected the successor resident fragment");
  prepare.release();
  await seeding;
  await rig.reaches({
    text: ["published words vn2a vn2b"],
    order: "exact",
  });
  expect(handoff.installed()?.fragment).toBe(resident);
  expect(successor.store.getState().getArtifactFragment(rig.artifactId)).toBe(
    resident,
  );
  expect(rig.snapshot().computerWrites).toBe(0);
});

it("recaptures a late tail after an equality-only prepare is cancelled", async () => {
  const name = "recorded-handoff-equality-late-tail";
  const rig = await openReleaseRig({
    name,
    paragraphs: ["published words"],
    staysOnComputer: false,
    recordMountedEditor: false,
    minors: { pool: 5, computer: 5 },
  });
  rig.otherWindowTypesOnPool("vn2a");
  await rig.type(edits.append(0, "vn2b"));
  await rig.poolAnswers(72, undefined);
  await rig.poolLeaves();
  rig.typeWithoutSending((fragment) => {
    const paragraph = fragment.get(0);
    if (!(paragraph instanceof Y.XmlElement))
      throw new Error("expected source paragraph");
    const text = paragraph.get(0);
    if (!(text instanceof Y.XmlText))
      throw new Error("expected source paragraph text");
    const at = text.length;
    text.insert(at, " x");
    text.delete(at, 2);
  });
  await rig.send();
  const prepare = holdNextPrepareReply();
  const seeding = rig.computerSeeds({
    paragraphs: ["published words vn2a vn2b"],
    position: 72,
    receipt: "pool-document",
  });
  const { held, fragment } = await heldSource(rig, name);
  const handoff = prepareRecordingHandoff(
    held.source,
    rig.artifactId,
    undefined,
  );
  onTestFinished(handoff.unregister);
  const before = held.source.readOwedBodyCuts?.(rig.artifactId) ?? [];
  expect(before).toHaveLength(2);

  await prepare.ready;
  expect(prepare.requestUpdate()).toBeNull();
  insertText(fragment, "late-tail");
  expect(held.source.readOwedBodyCuts?.(rig.artifactId)).toHaveLength(3);

  prepare.release();
  await prepare.cancelled;
  expect(held.source.readOwedBodyCuts?.(rig.artifactId)).toHaveLength(3);
  await rig.computerEdits(() => {}, 73, "now");
  await seeding;
  await rig.reaches({
    text: ["published words vn2a vn2b late-tail"],
    order: "exact",
  });
  const installed = handoff.installed();
  assertTestFixture(
    installed,
    "expected recaptured equality reservation to install",
  );
  expect(JSON.stringify(installed.fragment.toJSON())).toContain("late-tail");
  expect(rig.snapshot().computerWrites).toBe(1);
});
