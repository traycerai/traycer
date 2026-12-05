import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import {
  edits,
  openReleaseRig,
  prepareHeldBodyReleaseWorld,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import { assertTestFixture } from "@/lib/registries/test-support/epic-session-pool-test-support";
import { registerRecordingBodyEditorHandoff } from "@/lib/registries/test-support/recording-body-editor-handoff";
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

it("retries a thrown worker prepare with a fresh token and commits without new input", async () => {
  const name = "held-body-worker-prepare-fault-retry";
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

  const spawn = getEpicRuntimeWorkerFactoryOverride();
  assertTestFixture(spawn, "expected worker factory");
  const prepareIds = new Map<number, string | undefined>();
  const prepareTokens: string[] = [];
  const cancelledTokens: string[] = [];
  const committedTokens: string[] = [];
  let firstPrepareReplyHeld = false;
  let heldPrepareReply:
    | {
        readonly frame: Extract<WorkerToMainFrame, { frame: "result" }>;
        readonly listener: (event: BridgeMessageEventLike) => void;
        readonly attemptId: string | undefined;
      }
    | undefined;
  let notifyHeldReply: () => void = () => {};
  const heldReplyReady = new Promise<void>((resolve) => {
    notifyHeldReply = resolve;
  });
  __setEpicRuntimeWorkerFactoryForTests(() => {
    const worker = spawn();
    return {
      ...worker,
      postMessage: (message, transfer) => {
        if (
          isMainToWorkerFrame(message) &&
          message.frame === "call" &&
          message.call.kind === "body/accept-carry"
        ) {
          const { admission, attemptId } = message.call.request;
          if (admission === "prepare") {
            prepareIds.set(message.callId, attemptId);
            prepareTokens.push(attemptId);
          } else if (admission === "cancel") cancelledTokens.push(attemptId);
          else if (admission === "commit") committedTokens.push(attemptId);
        }
        worker.postMessage(message, transfer);
      },
      addEventListener: (type, listener) => {
        worker.addEventListener(type, (event: BridgeMessageEventLike) => {
          const frame = event.data;
          if (
            isWorkerToMainFrame(frame) &&
            frame.frame === "result" &&
            prepareIds.has(frame.callId) &&
            !firstPrepareReplyHeld &&
            frame.result.outcome === "ok" &&
            "admitted" in frame.result.value &&
            frame.result.value.admitted
          ) {
            firstPrepareReplyHeld = true;
            heldPrepareReply = {
              frame,
              listener,
              attemptId: prepareIds.get(frame.callId),
            };
            notifyHeldReply();
            return;
          }
          listener(event);
        });
      },
    };
  });

  const seeding = rig.computerSeeds({
    paragraphs: ["synthetic base synthetic peer synthetic acknowledged"],
    position: 72,
  });
  const readHeld = () =>
    __getOpenEpicRegistryForTests().heldArtifactBody(
      `epic-${name}`,
      rig.artifactId,
    );
  await vi.waitFor(() => expect(readHeld()).not.toBeNull());
  const held = readHeld();
  assertTestFixture(held, "expected held body during target admission");
  await heldReplyReady;
  expect(held.source.readOwedBodyCuts?.(rig.artifactId)).toHaveLength(1);
  const handoff = registerRecordingBodyEditorHandoff(
    held.source,
    rig.artifactId,
    () => true,
  );
  const heldReply = heldPrepareReply;
  assertTestFixture(heldReply, "expected the admitted prepare reply");
  const injectedFault: WorkerToMainFrame = {
    ...heldReply.frame,
    result: {
      outcome: "error",
      name: "SyntheticPrepareFault",
      message: "synthetic worker prepare fault",
    },
  };
  heldReply.listener({ data: injectedFault });

  await vi.waitFor(() => {
    expect(cancelledTokens).toHaveLength(1);
    expect(prepareTokens).toHaveLength(2);
  });
  expect(cancelledTokens[0]).toBe(heldReply.attemptId);
  expect(prepareTokens.at(-1)).not.toBe(heldReply.attemptId);
  await vi.waitFor(() => expect(committedTokens).toHaveLength(1));
  expect(committedTokens).toEqual([prepareTokens.at(-1)]);
  await seeding;
  await rig.reaches({
    text: [
      "synthetic base synthetic peer synthetic acknowledged synthetic local",
    ],
    order: "exact",
  });
  expect(rig.snapshot().computerWrites).toBe(1);
  expect(readHeld()).toBeNull();
  expect(handoff.installed()).not.toBeNull();
  handoff.unregister();
});
