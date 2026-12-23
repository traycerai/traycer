import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import {
  isMainToWorkerFrame,
  isWorkerToMainFrame,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { BridgeMessageEventLike } from "@traycer-clients/shared/replica-runtime/worker/bridge-transports";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import {
  openReleaseRig,
  prepareHeldBodyReleaseWorld,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";

let reset: (() => void) | null = null;
beforeEach(() => {
  reset = prepareHeldBodyReleaseWorld();
});
afterEach(() => {
  reset?.();
  reset = null;
});

function paragraphText(fragment: Y.XmlFragment, index: number): Y.XmlText {
  const paragraph = fragment.get(index);
  if (!(paragraph instanceof Y.XmlElement)) throw Error("expected paragraph");
  const leaf = paragraph.get(0);
  if (!(leaf instanceof Y.XmlText)) throw Error("expected text");
  return leaf;
}

it("delivers an independent bravo Yjs edit before an admitted carry reply with no tail", async () => {
  const rig = await openReleaseRig({
    name: "shifted-peer-before-install",
    paragraphs: ["anchor", "alpha", "bravo"],
    staysOnComputer: false,
    minors: { pool: 7, computer: 7 },
  });
  rig.typeWithoutSending((root) => {
    const alpha = paragraphText(root, 1),
      bravo = paragraphText(root, 2);
    const newBlock = new Y.XmlElement("paragraph");
    newBlock.insert(0, [new Y.XmlText("new")]);
    root.doc?.transact(() => {
      root.insert(0, [newBlock]);
      alpha.insert(2, "A");
      bravo.insert(2, "B");
    });
  });
  await rig.send();
  await rig.poolAnswers(72, 0);
  rig.serversRecordWhatArrived("answered");

  const gates: { release?: () => void; attempt?: string } = {};
  const writes: Uint8Array[] = [];
  const trace: { phase: string; attempt: string | undefined }[] = [];
  const spawn = getEpicRuntimeWorkerFactoryOverride();
  if (spawn === null) throw Error("expected worker factory");
  let heldReply = false;
  __setEpicRuntimeWorkerFactoryForTests(() => {
    const worker = spawn();
    const requests = new Map<number, string | undefined>();
    return {
      ...worker,
      postMessage: (message, transfer) => {
        if (
          isMainToWorkerFrame(message) &&
          message.frame === "call" &&
          message.call.kind === "body/accept-carry"
        ) {
          const { admission, attemptId } = message.call.request;
          trace.push({ phase: admission ?? "plain", attempt: attemptId });
          if (admission === "prepare") {
            requests.set(message.callId, attemptId);
            const bytes = message.call.request.update;
            if (bytes !== null) writes.push(bytes.slice());
          }
        }
        worker.postMessage(message, transfer);
      },
      addEventListener: (type, listener) => {
        worker.addEventListener(type, (event: BridgeMessageEventLike) => {
          const frame = event.data;
          if (
            isWorkerToMainFrame(frame) &&
            frame.frame === "result" &&
            requests.has(frame.callId)
          ) {
            const attempt = requests.get(frame.callId);
            requests.delete(frame.callId);
            if (
              frame.result.outcome === "ok" &&
              "admitted" in frame.result.value &&
              frame.result.value.admitted
            ) {
              trace.push({ phase: "admitted", attempt });
              if (!heldReply) {
                heldReply = true;
                gates.release = () => listener(event);
                gates.attempt = attempt;
                return;
              }
            }
          }
          listener(event);
        });
      },
    };
  });

  await rig.poolLeaves();
  await rig.computerSeeds({
    paragraphs: ["anchor", "alpha", "bravo"],
    position: 71,
  });
  await rig.computerEdits(() => {}, 72, "now");
  await vi.waitFor(async () => {
    await rig.drive();
    expect(gates.release).toBeTypeOf("function");
  });
  expect(rig.snapshot().held).not.toBeNull();
  expect(trace.some((entry) => entry.phase === "commit")).toBe(false);

  await rig.computerEdits(
    (root) => {
      if (root.doc === null) throw Error("expected served doc");
      const peer = new Y.Doc();
      try {
        Y.applyUpdate(peer, Y.encodeStateAsUpdate(root.doc));
        paragraphText(
          peer.getXmlFragment(artifactBodyFragmentName(rig.artifactId)),
          2,
        ).insert(1, "PEER");
        Y.applyUpdate(
          root.doc,
          Y.encodeStateAsUpdate(peer, Y.encodeStateVector(root.doc)),
        );
      } finally {
        peer.destroy();
      }
    },
    73,
    "now",
  );

  const during = rig.snapshot();
  expect(during.computer).toEqual(["anchor", "alpha", "bPEERravo"]);
  expect(trace.some((entry) => entry.phase === "commit")).toBe(false);
  const release = gates.release;
  if (release === undefined)
    throw Error("expected held admitted prepare reply");
  release();
  await vi.waitFor(async () => {
    await rig.drive();
    expect(rig.snapshot().held).toBeNull();
  });
  const final = rig.snapshot();
  expect(gates.attempt).toEqual(expect.any(String));
  const commits = trace.filter(({ phase }) => phase === "commit");
  expect(commits).toHaveLength(1);
  const committedAttempt = commits[0].attempt;
  expect(committedAttempt).toEqual(expect.any(String));
  expect(committedAttempt).not.toBe(gates.attempt);
  expect(trace).toEqual([
    { phase: "prepare", attempt: gates.attempt },
    { phase: "admitted", attempt: gates.attempt },
    { phase: "cancel", attempt: gates.attempt },
    { phase: "prepare", attempt: committedAttempt },
    { phase: "admitted", attempt: committedAttempt },
    { phase: "commit", attempt: committedAttempt },
  ]);
  expect(final.shown).toEqual(final.computer);
  expect(final.computer).toEqual(["new", "anchor", "alApha", "bPEERrBavo"]);
  expect(writes).toHaveLength(2);
  expect(writes[1]).not.toEqual(writes[0]);
}, 20_000);
