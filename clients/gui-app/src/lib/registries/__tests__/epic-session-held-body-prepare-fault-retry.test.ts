import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { act } from "@testing-library/react";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import {
  edits,
  makeBodyFromUpdate,
  openReleaseRig,
  prepareHeldBodyReleaseWorld,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import { assertTestFixture } from "@/lib/registries/test-support/epic-session-pool-test-support";
import { registerRecordingBodyEditorHandoff } from "@/lib/registries/test-support/recording-body-editor-handoff";
import {
  isMainToWorkerFrame,
  isWorkerToMainFrame,
  type BodyTarget,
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

async function openHeldRig(name: string) {
  const rig = await openReleaseRig({
    name,
    paragraphs: ["synthetic base"],
    staysOnComputer: false,
    minors: { pool: 5, computer: 5 },
  });
  rig.otherWindowTypesOnPool("synthetic peer");
  await rig.type(edits.append(0, "synthetic acknowledged"));
  await rig.poolAnswers(72, undefined);
  await rig.poolLeaves();
  rig.typeWithoutSending(edits.append(0, "synthetic local"));
  return rig;
}

interface PrepareCall {
  readonly callId: number;
  readonly attemptId: string;
  readonly target: BodyTarget;
  readonly generation: number;
}

type PrepareResult = Extract<WorkerToMainFrame, { frame: "result" }>["result"];

async function holdPrepareReplies(name: string, count: number) {
  const rig = await openHeldRig(name);
  const spawn = getEpicRuntimeWorkerFactoryOverride();
  assertTestFixture(spawn, "expected worker factory");
  const prepares: PrepareCall[] = [];
  const cancellations: string[] = [];
  const commits: string[] = [];
  const replies: {
    readonly call: PrepareCall;
    readonly deliver: (result: PrepareResult) => Promise<void>;
    readonly result: PrepareResult;
  }[] = [];

  __setEpicRuntimeWorkerFactoryForTests(() => {
    const worker = spawn();
    const calls = new Map<number, PrepareCall>();
    return {
      ...worker,
      postMessage(message, transfer) {
        if (
          isMainToWorkerFrame(message) &&
          message.frame === "call" &&
          message.call.kind === "body/accept-carry"
        ) {
          const request = message.call.request;
          if (request.admission === "prepare") {
            const call = { ...request, callId: message.callId };
            calls.set(message.callId, call);
            prepares.push(call);
          } else if (request.admission === "commit")
            commits.push(request.attemptId);
          else if (request.admission === "cancel")
            cancellations.push(request.attemptId);
        }
        worker.postMessage(message, transfer);
      },
      addEventListener(type, listener) {
        worker.addEventListener(type, (event: BridgeMessageEventLike) => {
          const frame = event.data;
          if (
            replies.length < count &&
            isWorkerToMainFrame(frame) &&
            frame.frame === "result"
          ) {
            const call = calls.get(frame.callId);
            if (
              call !== undefined &&
              frame.result.outcome === "ok" &&
              "admitted" in frame.result.value &&
              frame.result.value.admitted === true
            ) {
              replies.push({
                call,
                result: frame.result,
                deliver: async (result) => {
                  await act(async () => {
                    listener({ data: { ...frame, result } });
                    await Promise.resolve();
                  });
                },
              });
              return;
            }
          }
          listener(event);
        });
      },
    };
  });
  const reply = async (index: number) => {
    await vi.waitFor(() => expect(replies.length).toBeGreaterThan(index), {
      timeout: 7_500,
    });
    const received = replies.at(index);
    assertTestFixture(received, "expected an admitted prepare");
    return received;
  };
  const registry = __getOpenEpicRegistryForTests();
  const epicId = `epic-${name}`;
  await rig.computerSeeds({
    paragraphs: [],
    makeBody: makeBodyFromUpdate(rig.poolSavedUpdate()),
    position: 72,
  });
  const first = await reply(0);
  const held = registry.heldArtifactBody(epicId, rig.artifactId);
  assertTestFixture(
    held,
    "expected the source to remain mounted during prepare",
  );
  const owed = held.source.readOwedBodyCuts?.(rig.artifactId)[0];
  assertTestFixture(owed, "expected the source to own the unpublished cut");
  const handoff = registerRecordingBodyEditorHandoff(
    held.source,
    rig.artifactId,
    () => true,
  );
  onTestFinished(() => handoff.unregister());

  const settled = async (text: string) => {
    await rig.reaches({ text: [text], order: "exact" });
    expect(owed.isOwed()).toBe(false);
    expect(rig.snapshot().computerWrites).toBe(1);
    const active = registry
      .peek(epicId)
      ?.store.getState()
      .getArtifactFragment(rig.artifactId);
    assertTestFixture(active, "expected the active artifact fragment");
    expect(handoff.installed()?.doc).toBe(active.doc);
  };
  return {
    rig,
    first,
    reply,
    prepares,
    cancellations,
    commits,
    owed,
    handoff,
    settled,
  };
}

const savedText =
  "synthetic base synthetic peer synthetic acknowledged synthetic local";

it("retries a thrown worker prepare with a fresh token and commits without new input", async () => {
  const t = await holdPrepareReplies("held-body-worker-prepare-fault-retry", 1);
  await t.first.deliver({
    outcome: "error",
    name: "SyntheticPrepareFault",
    message: "synthetic worker prepare fault",
  });
  await vi.waitFor(() => expect(t.prepares).toHaveLength(2));
  expect(t.cancellations).toEqual([t.first.call.attemptId]);
  const fresh = t.prepares.at(-1);
  assertTestFixture(fresh, "expected a fresh prepare");
  expect(fresh.attemptId).not.toBe(t.first.call.attemptId);
  await t.settled(savedText);
  expect(t.commits).toEqual([fresh.attemptId]);
});

it("parks a factual worker refusal until same-target coverage", async () => {
  const t = await holdPrepareReplies("held-body-worker-factual-no", 1);
  await t.first.deliver({ outcome: "ok", value: { covered: false } });
  await vi.waitFor(() =>
    expect(t.cancellations).toEqual([t.first.call.attemptId]),
  );
  vi.useFakeTimers();
  try {
    await vi.advanceTimersByTimeAsync(10_000);
    expect(t.prepares).toHaveLength(1);
    expect(t.owed.isOwed()).toBe(true);
    expect(t.handoff.installed()).toBeNull();
    expect(t.commits).toHaveLength(0);
  } finally {
    vi.useRealTimers();
  }
  await t.rig.computerEdits(
    edits.append(0, "synthetic authority coverage"),
    73,
    "now",
  );
  await t.settled(
    "synthetic base synthetic peer synthetic acknowledged synthetic authority coverage synthetic local",
  );
  expect(t.prepares).toHaveLength(2);
  expect(t.commits).toEqual([t.prepares[1]?.attemptId]);
});

it("discards a late prepare after its target attachment and generation change", async () => {
  const t = await holdPrepareReplies("held-body-worker-stale-prepare", 2);
  t.rig.computerAway();
  await t.rig.computerComesBack(72, true);
  const fresh = await t.reply(1);
  expect(fresh.call.target.attachment).not.toBe(t.first.call.target.attachment);
  expect(fresh.call.generation).not.toBe(t.first.call.generation);
  expect(fresh.call.attemptId).not.toBe(t.first.call.attemptId);
  await t.first.deliver(t.first.result);
  await vi.waitFor(() =>
    expect(t.cancellations).toContain(t.first.call.attemptId),
  );
  expect(t.owed.isOwed()).toBe(true);
  expect(t.handoff.installed()).toBeNull();
  expect(t.commits).toHaveLength(0);
  await fresh.deliver(fresh.result);
  await t.settled(savedText);
  expect(t.commits).toEqual([fresh.call.attemptId]);
});

it("recovers a lost prepare reply with the same reservation and ignores its late delivery", async () => {
  const t = await holdPrepareReplies("held-body-lost-prepare-reply", 2);
  const recovered = await t.reply(1);
  expect(recovered.call.callId).toBe(t.first.call.callId);
  expect(recovered.call.attemptId).toBe(t.first.call.attemptId);
  expect(t.owed.isOwed()).toBe(true);
  expect(t.commits).toHaveLength(0);
  await recovered.deliver(recovered.result);
  await t.settled(savedText);
  await t.first.deliver(t.first.result);
  await t.rig.flushComputerWorker();
  expect(t.prepares).toHaveLength(2);
  expect(t.cancellations).toHaveLength(0);
  expect(t.commits).toEqual([t.first.call.attemptId]);
  expect(t.rig.snapshot().computerWrites).toBe(1);
}, 12_000);
