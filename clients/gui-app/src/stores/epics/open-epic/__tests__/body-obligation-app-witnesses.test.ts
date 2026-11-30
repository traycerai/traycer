import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createFakeBridgePair } from "@traycer-clients/shared/replica-runtime/worker/test-support/fake-bridge-pair";
import {
  bodyTextInDoc,
  bodyUpdateWithText,
  createBodyObligationWorker,
  openBodyObligationStore,
  type BodyStoreHandle,
  type BodyObligationWorker,
} from "../test-support/body-obligation-worker";

const ARTIFACT_ID = "artifact-body-obligation";

interface Rig {
  readonly handle: BodyStoreHandle;
  readonly worker: BodyObligationWorker;
  readonly dispose: () => void;
}

const activeRigs: Rig[] = [];
let nextEpicId = 0;

afterEach(() => {
  for (const rig of activeRigs.splice(0)) rig.dispose();
});

function createRig(): Rig {
  const pair = createFakeBridgePair("sync");
  const worker = createBodyObligationWorker(pair);
  worker.queueMaterialize({
    docGuid: "guid-body-obligation",
    attachment: "attachment-1",
    update: bodyUpdateWithText(ARTIFACT_ID, "base"),
  });
  const { handle } = openBodyObligationStore(
    pair,
    `epic-body-obligation-${++nextEpicId}`,
  );
  const rig: Rig = {
    handle,
    worker,
    dispose: () => {
      handle.dispose();
      worker.destroy();
    },
  };
  activeRigs.push(rig);
  applyProjection(handle, 1, {
    installedArm: "lanes",
    state: "ready",
    attachment: "attachment-1",
    isDirty: false,
  });
  return rig;
}

function applyProjection(
  handle: BodyStoreHandle,
  revision: number,
  options: {
    readonly installedArm?: "lanes";
    readonly state?: "ready" | "unavailable";
    readonly attachment?: string;
    readonly docGuid?: string;
    readonly isDirty?: boolean;
  },
): void {
  handle.projection.apply(
    {
      ...(options.installedArm === undefined
        ? {}
        : { installedArm: options.installedArm }),
      ...(options.state === undefined
        ? {}
        : {
            artifactRooms: {
              stateByArtifactId: { [ARTIFACT_ID]: options.state },
              bodySyncingByArtifactId: {},
              ...(options.attachment === undefined
                ? {}
                : {
                    attachmentByArtifactId: {
                      [ARTIFACT_ID]: options.attachment,
                    },
                    docGuidByArtifactId: {
                      [ARTIFACT_ID]: options.docGuid ?? "guid-body-obligation",
                    },
                  }),
            },
          }),
      ...(options.isDirty === undefined ? {} : { isDirty: options.isDirty }),
    },
    revision,
  );
}

async function mountBody(handle: BodyStoreHandle): Promise<{
  readonly fragment: Y.XmlFragment;
  release(): void;
}> {
  const lease = handle.store
    .getState()
    .acquireResidentArtifactBodyLease(ARTIFACT_ID, "immediate");
  await lease.resident;
  const fragment = handle.store.getState().getArtifactFragment(ARTIFACT_ID);
  if (fragment === null) throw new Error("body did not become resident");
  return { fragment, release: lease.release };
}

function appendText(fragment: Y.XmlFragment, value: string): void {
  const paragraph = fragment.get(0);
  if (!(paragraph instanceof Y.XmlElement)) {
    throw new Error("expected the seeded paragraph");
  }
  const text = paragraph.get(0);
  if (!(text instanceof Y.XmlText)) {
    throw new Error("expected the seeded paragraph text");
  }
  text.insert(text.length, value);
}

function textInFragment(fragment: Y.XmlFragment): string {
  return JSON.stringify(fragment.toJSON());
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

async function retryArtifactBody(handle: BodyStoreHandle): Promise<void> {
  const state = handle.store.getState();
  if (
    !("retryArtifactBody" in state) ||
    typeof state.retryArtifactBody !== "function"
  ) {
    throw new Error("store does not expose Tile Reload for artifact bodies");
  }
  state.retryArtifactBody(ARTIFACT_ID);
  await flushMicrotasks();
}

function updateRequest(
  worker: BodyObligationWorker,
  index: number,
): {
  readonly request: Record<string, unknown>;
} {
  const call = worker.bodyUpdateCalls.at(index);
  if (call === undefined) throw new Error(`missing body/update ${index}`);
  return { request: call.request as Record<string, unknown> };
}

describe("named body custody in the app", () => {
  it("retries a refused replay on Tile Reload and clears its exact cut only on coverage", async () => {
    const { handle, worker } = createRig();
    const tile = await mountBody(handle);
    const sourceDoc = tile.fragment.doc;
    if (sourceDoc === null) throw new Error("expected source Y.Doc");
    const baseUpdate = Y.encodeStateAsUpdate(sourceDoc);
    appendText(tile.fragment, " owed");
    expect(worker.bodyUpdateCalls).toHaveLength(1);

    worker.respondBodyUpdate(0, {
      outcome: { kind: "dropped", reason: "not admitted" },
      admission: { kind: "refused" },
    });
    await flushMicrotasks();
    expect(handle.store.getState().isDirty).toBe(true);

    worker.queueMaterialize({
      docGuid: "guid-body-obligation",
      attachment: "attachment-2",
      update: bodyUpdateWithText(ARTIFACT_ID, "base"),
      sources: [
        {
          cutId: "cut-refused-edit",
          sourceAttachment: "attachment-1",
          sourceDocGuid: "guid-body-obligation",
          baseUpdate,
          localUpdate: baseUpdate,
          includedLocalSequence: 0,
        },
      ],
    });
    applyProjection(handle, 2, {
      state: "ready",
      attachment: "attachment-2",
      docGuid: "guid-body-obligation",
      isDirty: false,
    });
    await retryArtifactBody(handle);
    expect(worker.bodyUpdateCalls).toHaveLength(2);
    const firstReplay = updateRequest(worker, 1).request;
    const firstCompletion = firstReplay.completion as {
      readonly id: string;
      readonly sources: readonly { readonly cutId: string }[];
    };
    expect(firstCompletion.id).toBeTruthy();
    expect(firstCompletion.sources).toHaveLength(1);
    worker.respondBodyUpdate(1, {
      outcome: { kind: "dropped", reason: "replay refused" },
      admission: { kind: "refused" },
    });
    await flushMicrotasks();
    expect(handle.store.getState().isDirty).toBe(true);

    worker.queueMaterialize({
      docGuid: "guid-body-obligation",
      attachment: "attachment-2",
      update: bodyUpdateWithText(ARTIFACT_ID, "base"),
      sources: [
        {
          cutId: "cut-refused-edit",
          sourceAttachment: "attachment-1",
          sourceDocGuid: "guid-body-obligation",
          baseUpdate,
          localUpdate: baseUpdate,
          includedLocalSequence: 0,
        },
      ],
    });
    await retryArtifactBody(handle);
    expect(worker.bodyUpdateCalls).toHaveLength(3);
    const acceptedReplay = updateRequest(worker, 2).request;
    const acceptedCompletion = acceptedReplay.completion as {
      readonly id: string;
      readonly sources: readonly { readonly cutId: string }[];
    };
    expect(acceptedCompletion.id).toBe(firstCompletion.id);
    expect(acceptedCompletion.sources).toEqual(firstCompletion.sources);
    expect(acceptedReplay.update).toEqual(firstReplay.update);

    worker.applyUpdateToTarget(2);
    worker.respondBodyUpdate(2, {
      outcome: { kind: "queued", reason: "host coverage pending" },
      admission: { kind: "worker-owned", dirtyRevision: 3 },
    });
    await flushMicrotasks();
    const target = worker.targetsByAttachment.get("attachment-2");
    if (target === undefined) throw new Error("expected the B target");
    expect(bodyTextInDoc(target, ARTIFACT_ID).match(/owed/g)).toHaveLength(1);
    expect(handle.store.getState().isDirty).toBe(true);

    applyProjection(handle, 3, { isDirty: true });
    expect(handle.isClean()).toBe(false);
    applyProjection(handle, 4, { isDirty: false });
    expect(handle.store.getState().isDirty).toBe(false);
    expect(handle.isClean()).toBe(true);
    tile.release();
  });

  it("keeps the refused app edit through nonready and covers it on a recovered seed", async () => {
    const { handle, worker } = createRig();
    const firstTile = await mountBody(handle);
    const sourceDoc = firstTile.fragment.doc;
    if (sourceDoc === null) throw new Error("expected source Y.Doc");
    const baseUpdate = Y.encodeStateAsUpdate(sourceDoc);
    appendText(firstTile.fragment, " retained");
    worker.respondBodyUpdate(0, {
      outcome: { kind: "dropped", reason: "worker unavailable" },
      admission: { kind: "refused" },
    });
    await flushMicrotasks();

    applyProjection(handle, 2, { state: "unavailable" });
    expect(handle.store.getState().isDirty).toBe(true);
    firstTile.release();
    await flushMicrotasks();
    const release = worker.endCalls.find((call) => call.kind === "body/demote");
    if (release !== undefined) {
      worker.respondEnd(worker.endCalls.indexOf(release), {
        accepted: false,
        settledBytes: 0,
        reason: "pinned",
      });
      await flushMicrotasks();
    }
    expect(handle.isClean()).toBe(false);

    worker.queueMaterialize({
      docGuid: "guid-body-obligation",
      attachment: "attachment-2",
      update: bodyUpdateWithText(ARTIFACT_ID, "base"),
      sources: [
        {
          cutId: "cut-nonready-refusal",
          sourceAttachment: "attachment-1",
          sourceDocGuid: "guid-body-obligation",
          baseUpdate,
          localUpdate: baseUpdate,
          includedLocalSequence: 0,
        },
      ],
    });
    applyProjection(handle, 3, {
      state: "ready",
      attachment: "attachment-2",
    });
    const recoveredTile = await mountBody(handle);
    expect(worker.bodyUpdateCalls).toHaveLength(2);
    const replay = updateRequest(worker, 1).request.completion as {
      readonly sources: readonly { readonly cutId: string }[];
    };
    expect(replay.sources).toHaveLength(1);
    worker.applyUpdateToTarget(1);
    worker.respondBodyUpdate(1, {
      outcome: { kind: "queued", reason: "coverage pending" },
      admission: { kind: "worker-owned", dirtyRevision: 4 },
    });
    await flushMicrotasks();
    const recovered = worker.targetsByAttachment.get("attachment-2");
    if (recovered === undefined) throw new Error("expected recovered target");
    expect(
      bodyTextInDoc(recovered, ARTIFACT_ID).match(/retained/g),
    ).toHaveLength(1);
    expect(handle.store.getState().isDirty).toBe(true);

    applyProjection(handle, 4, { isDirty: true });
    applyProjection(handle, 5, { isDirty: false });
    expect(handle.store.getState().isDirty).toBe(false);
    expect(handle.isClean()).toBe(true);
    recoveredTile.release();
  });

  it("keeps an app-only close guard when the later sequence is accepted first", async () => {
    const { handle, worker } = createRig();
    const tile = await mountBody(handle);
    const sourceDoc = tile.fragment.doc;
    if (sourceDoc === null) throw new Error("expected source Y.Doc");
    const baseUpdate = Y.encodeStateAsUpdate(sourceDoc);
    appendText(tile.fragment, " first");
    const acceptedLocalUpdate = Y.encodeStateAsUpdate(sourceDoc);
    appendText(tile.fragment, " second");
    expect(worker.bodyUpdateCalls).toHaveLength(2);
    tile.release();
    await flushMicrotasks();

    worker.respondBodyUpdate(1, {
      outcome: { kind: "queued", reason: "accepted by worker" },
      admission: { kind: "worker-owned", dirtyRevision: 5 },
    });
    await flushMicrotasks();
    expect(handle.isClean()).toBe(false);
    applyProjection(handle, 5, { isDirty: true });

    worker.respondBodyUpdate(0, {
      outcome: { kind: "dropped", reason: "earlier exact sequence refused" },
      admission: { kind: "refused" },
    });
    await flushMicrotasks();
    expect(handle.store.getState().isDirty).toBe(true);
    expect(handle.isClean()).toBe(false);

    worker.queueMaterialize({
      docGuid: "guid-body-obligation",
      attachment: "attachment-2",
      update: bodyUpdateWithText(ARTIFACT_ID, "base"),
      sources: [
        {
          cutId: "cut-later-sequence-refusal",
          sourceAttachment: "attachment-1",
          sourceDocGuid: "guid-body-obligation",
          baseUpdate,
          localUpdate: acceptedLocalUpdate,
          includedLocalSequence: 1,
        },
      ],
    });
    applyProjection(handle, 7, {
      state: "ready",
      attachment: "attachment-2",
    });
    await retryArtifactBody(handle);
    expect(worker.bodyUpdateCalls).toHaveLength(3);
    const retry = updateRequest(worker, 2).request.completion as {
      readonly sources: readonly { readonly cutId: string }[];
    };
    expect(retry.sources).toHaveLength(1);
    worker.applyUpdateToTarget(2);
    worker.respondBodyUpdate(2, {
      outcome: { kind: "queued", reason: "exact cut now owned" },
      admission: { kind: "worker-owned", dirtyRevision: 8 },
    });
    await flushMicrotasks();
    expect(handle.isClean()).toBe(false);
    applyProjection(handle, 8, { isDirty: true });
    applyProjection(handle, 9, { isDirty: false });
    expect(handle.store.getState().isDirty).toBe(false);
    expect(handle.isClean()).toBe(true);
  });

  it("does not clear dirty from an unrelated projection while the dirty proof is ordered", async () => {
    const { handle, worker } = createRig();
    const tile = await mountBody(handle);
    appendText(tile.fragment, " dirty proof");
    worker.respondBodyUpdate(0, {
      outcome: { kind: "queued", reason: "accepted by worker" },
      admission: { kind: "worker-owned", dirtyRevision: 2 },
    });
    await flushMicrotasks();
    expect(handle.store.getState().isDirty).toBe(true);

    applyProjection(handle, 2, { state: "ready", isDirty: true });
    expect(handle.store.getState().isDirty).toBe(true);
    applyProjection(handle, 3, { state: "ready" });
    expect(handle.store.getState().isDirty).toBe(true);
    expect(handle.isClean()).toBe(false);

    applyProjection(handle, 4, { isDirty: false });
    expect(handle.store.getState().isDirty).toBe(false);
    expect(handle.isClean()).toBe(true);
    tile.release();
  });
});

describe("materialize proof recovery", () => {
  it("rejects a changed-attachment reply before install and advances to the saved proof", async () => {
    const pair = createFakeBridgePair("sync");
    const worker = createBodyObligationWorker(pair);
    worker.queueMaterialize({
      docGuid: "guid-old",
      attachment: "attachment-old",
      update: bodyUpdateWithText(ARTIFACT_ID, "old"),
      defer: true,
    });
    worker.queueMaterialize({
      docGuid: "guid-new",
      attachment: "attachment-new",
      update: bodyUpdateWithText(ARTIFACT_ID, "new"),
      defer: true,
    });
    const { handle } = openBodyObligationStore(pair, "epic-changed-attachment");
    activeRigs.push({
      handle,
      worker,
      dispose: () => {
        handle.dispose();
        worker.destroy();
      },
    });
    applyProjection(handle, 1, {
      installedArm: "lanes",
      state: "ready",
      attachment: "attachment-old",
      docGuid: "guid-old",
      isDirty: false,
    });
    const lease = handle.store
      .getState()
      .acquireResidentArtifactBodyLease(ARTIFACT_ID, "immediate");
    expect(worker.materializeCalls).toHaveLength(1);

    applyProjection(handle, 2, {
      state: "ready",
      attachment: "attachment-new",
      docGuid: "guid-new",
      isDirty: false,
    });
    worker.replyMaterialize(0);
    await flushMicrotasks();
    expect(worker.materializeCalls).toHaveLength(2);
    const beforeNewProof = handle.store
      .getState()
      .getArtifactFragment(ARTIFACT_ID);
    expect(beforeNewProof).toBeNull();
    worker.replyMaterialize(0);
    await lease.resident;
    await flushMicrotasks();

    const fragment = handle.store.getState().getArtifactFragment(ARTIFACT_ID);
    if (fragment === null) throw new Error("expected installed newer body");
    expect(textInFragment(fragment)).toContain("new");
    expect(textInFragment(fragment)).not.toContain("old");
  });

  it("retries a malformed install after a matching proof arrives while held", async () => {
    const pair = createFakeBridgePair("sync");
    const worker = createBodyObligationWorker(pair);
    worker.queueMaterialize({
      docGuid: "guid-current",
      attachment: "attachment-current",
      update: Uint8Array.from([255]),
      defer: true,
      recordTarget: false,
    });
    worker.queueMaterialize({
      docGuid: "guid-current",
      attachment: "attachment-current",
      update: bodyUpdateWithText(ARTIFACT_ID, "recovered"),
    });
    const { handle } = openBodyObligationStore(pair, "epic-install-retry");
    activeRigs.push({
      handle,
      worker,
      dispose: () => {
        handle.dispose();
        worker.destroy();
      },
    });
    applyProjection(handle, 1, {
      installedArm: "lanes",
    });
    const lease = handle.store
      .getState()
      .acquireResidentArtifactBodyLease(ARTIFACT_ID, "immediate");
    expect(worker.materializeCalls).toHaveLength(1);

    applyProjection(handle, 2, {
      state: "ready",
      attachment: "attachment-current",
      docGuid: "guid-current",
      isDirty: false,
    });
    expect(worker.materializeCalls).toHaveLength(1);

    worker.replyMaterialize(0);
    await flushMicrotasks();
    expect(worker.materializeCalls).toHaveLength(2);
    await lease.resident;
    await flushMicrotasks();

    expect(worker.materializeCalls).toHaveLength(2);
    const fragment = handle.store.getState().getArtifactFragment(ARTIFACT_ID);
    if (fragment === null) throw new Error("expected recovered body");
    expect(textInFragment(fragment)).toContain("recovered");
  });
});
