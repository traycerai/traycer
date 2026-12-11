/**
 * A document edit that lands while an exit seal is held.
 *
 * The seal holds only the send. The edit is owed at once, so the session shows
 * it as unsynced and a replacement or a takeover of the body still finds it,
 * and the held edits go out in the order they were made once the seal lets go.
 */
import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createMainBridgeEndpoint } from "@traycer-clients/shared/replica-runtime/worker/bridge-endpoint";
import { createFakeBridgePair } from "@traycer-clients/shared/replica-runtime/worker/test-support/fake-bridge-pair";
import { stubMainCallHandlers } from "@traycer-clients/shared/replica-runtime/worker/test-support/stub-main-call-handlers";
import { isMainToWorkerFrame } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import {
  holdUnsyncedExitFence,
  releaseUnsyncedExitFence,
} from "@/lib/windows/unsynced-exit-fence";
import {
  createOpenEpicStore,
  type EpicRuntimeBinding,
} from "@/stores/epics/open-epic/store";
import { createProcessBackedAccountingPort } from "@/stores/epics/open-epic/runtime/process-backed-accounting-port";
import { createRendererRuntimeEnvironment } from "@/stores/epics/open-epic/runtime/runtime-environment";

const EPIC_ID = "epic-held-body-edit";
const ARTIFACT_ID = "artifact-1";
const FENCE_ID = "fence-1";

function typeInto(fragment: Y.XmlFragment, text: string): void {
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.insert(0, [new Y.XmlText(text)]);
  fragment.insert(0, [paragraph]);
}

/** A store whose body is resident, over a worker that never answers an edit. */
async function openBody() {
  const sentSequences: number[] = [];
  const pair = createFakeBridgePair("sync");
  pair.worker.subscribe((message) => {
    if (!isMainToWorkerFrame(message) || message.frame !== "call") return;
    const { callId, call } = message;
    if (call.kind === "body/update") {
      sentSequences.push(call.request.localSequence);
      return;
    }
    if (call.kind !== "body/materialize") return;
    const seed = new Y.Doc();
    const update = Y.encodeStateAsUpdate(seed);
    seed.destroy();
    pair.worker.post(
      {
        frame: "result",
        callId,
        result: {
          outcome: "ok",
          value: {
            docKey: call.request.artifactId,
            update,
            docGuid: "guid-1",
            hold: "hold-1",
            attachment: "attachment-1",
            seedMode: "full",
            hostStateVector: null,
            awarenessFrames: [],
          },
        },
      },
      [],
    );
  });
  const binding: EpicRuntimeBinding = {
    port: createMainBridgeEndpoint(pair.main, stubMainCallHandlers({})),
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
  handle.projection.apply({ installedArm: "lanes" }, 1);
  const lease = handle.store
    .getState()
    .acquireResidentArtifactBodyLease(ARTIFACT_ID, "linger");
  await lease.resident;
  const fragment = handle.store.getState().getArtifactFragment(ARTIFACT_ID);
  if (fragment === null) throw new Error("the body did not become resident");
  return { handle, fragment, sentSequences };
}

describe("a document edit while an exit seal is held", () => {
  afterEach(() => {
    releaseUnsyncedExitFence(FENCE_ID);
  });

  it("is unsynced work at once, is not sent, and goes out in order when the seal lets go", async () => {
    const { handle, fragment, sentSequences } = await openBody();
    const before = handle.store.getState().localBodyEditRevision;
    expect(handle.store.getState().isDirty).toBe(false);

    holdUnsyncedExitFence(FENCE_ID);
    typeInto(fragment, "first");
    typeInto(fragment, "second");

    expect(sentSequences).toEqual([]);
    expect(handle.store.getState().isDirty).toBe(true);
    expect(handle.store.getState().localBodyEditRevision).toBe(before + 2);

    releaseUnsyncedExitFence(FENCE_ID);
    await expect.poll(() => sentSequences.length).toBe(2);
    expect(sentSequences[0]).toBeLessThan(sentSequences[1]);
    handle.dispose();
  });

  it("can be carried by a replacement or a takeover before the seal lets go", async () => {
    const { handle, fragment } = await openBody();

    holdUnsyncedExitFence(FENCE_ID);
    typeInto(fragment, "held");

    const cuts = handle.readOwedBodyCuts?.(ARTIFACT_ID) ?? [];
    expect(cuts).toHaveLength(1);
    const stagedPrefix = cuts[0].capture();
    expect(stagedPrefix).not.toBeNull();

    // A later renderer edit must remain readable against its authored basis
    // while the already captured prefix is being prepared for a replacement.
    typeInto(fragment, "typed while prepare is pending");
    const latestCuts = handle.readOwedBodyCuts?.(ARTIFACT_ID) ?? [];
    expect(latestCuts).toHaveLength(2);
    const lateTail = latestCuts[1]?.capture();
    expect(lateTail).not.toBeNull();
    expect(lateTail?.sourceDocGuid).toBe(stagedPrefix?.sourceDocGuid);
    expect(lateTail?.includedLocalSequence).toBeGreaterThan(
      stagedPrefix?.includedLocalSequence ?? 0,
    );
    const authoredView = new Y.Doc();
    if (lateTail !== null) Y.applyUpdate(authoredView, lateTail.localUpdate);
    const authoredText = JSON.stringify(
      authoredView.getXmlFragment(`artifact-body:${ARTIFACT_ID}`).toJSON(),
    );
    expect(authoredText).toContain("held");
    expect(authoredText).toContain("typed while prepare is pending");
    authoredView.destroy();
    expect(latestCuts.every((cut) => cut.isOwed())).toBe(true);
    handle.dispose();
  });
});
