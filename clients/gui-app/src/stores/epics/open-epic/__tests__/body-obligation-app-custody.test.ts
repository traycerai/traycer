import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createFakeBridgePair } from "@traycer-clients/shared/replica-runtime/worker/test-support/fake-bridge-pair";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import type {
  AttachmentId,
  ArtifactBodyCarryManifest,
  ArtifactBodyReplaySource,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import {
  combineBodyCutCaptures,
  type RendererBodyCutEvent,
  type RendererBodyCutRef,
} from "../runtime/worker/renderer-body-cut";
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

function createRig(initialUpdate: Uint8Array | undefined): Rig {
  const pair = createFakeBridgePair("sync");
  const worker = createBodyObligationWorker(pair);
  worker.queueMaterialize({
    docGuid: "guid-body-obligation",
    attachment: "attachment-1",
    update: initialUpdate ?? bodyUpdateWithText(ARTIFACT_ID, "base"),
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

function createMultiParagraphBodyUpdate(
  artifactId: string,
  paragraphs: readonly string[],
): Uint8Array {
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment(artifactBodyFragmentName(artifactId));
  fragment.insert(
    0,
    paragraphs.map((value) => {
      const paragraph = new Y.XmlElement("paragraph");
      paragraph.insert(0, [new Y.XmlText(value)]);
      return paragraph;
    }),
  );
  const update = Y.encodeStateAsUpdate(doc);
  doc.destroy();
  return update;
}

function requireBodyCutApi(handle: BodyStoreHandle): {
  readonly observe: (
    observer: (event: RendererBodyCutEvent) => void,
  ) => () => void;
  readonly read: (
    artifactId: string | undefined,
  ) => readonly RendererBodyCutRef[];
} {
  if (
    handle.observeBodyCuts === undefined ||
    handle.readOwedBodyCuts === undefined
  ) {
    throw new Error("store does not expose renderer body-cut inventory");
  }
  return {
    observe: handle.observeBodyCuts,
    read: handle.readOwedBodyCuts,
  };
}

function publishBodyCutCoverage(
  handle: BodyStoreHandle,
  binding: RendererBodyCutRef["binding"],
  sequences: readonly number[],
): void {
  const publish = handle.body.onBodyCutCoverage;
  if (publish === undefined) {
    throw new Error("store does not accept attributed body-cut coverage");
  }
  publish({ docKey: ARTIFACT_ID, binding, sequences });
}

function publishExactWorkerCoverage(
  handle: BodyStoreHandle,
  attachment: AttachmentId,
): void {
  const cuts = requireBodyCutApi(handle)
    .read(ARTIFACT_ID)
    .filter((cut) => cut.workerAttachment() === attachment);
  expect(cuts.length).toBeGreaterThan(0);
  for (const cut of cuts) {
    publishBodyCutCoverage(handle, cut.binding, [cut.sequence]);
  }
}

function editParagraphAsIndependentClient(
  source: Y.Doc,
  baseUpdate: Uint8Array,
  paragraphIndex: number,
  suffix: string,
): { readonly update: Uint8Array; readonly localUpdate: Uint8Array } {
  const donor = new Y.Doc();
  Y.applyUpdate(donor, baseUpdate);
  const before = Y.encodeStateVector(donor);
  const fragment = donor.getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID));
  const paragraph = fragment.get(paragraphIndex);
  if (!(paragraph instanceof Y.XmlElement)) {
    throw new Error("expected the selected seeded paragraph");
  }
  const text = paragraph.get(0);
  if (!(text instanceof Y.XmlText)) {
    throw new Error("expected the selected seeded paragraph text");
  }
  text.insert(text.length, suffix);
  const update = Y.encodeStateAsUpdate(donor, before);
  Y.applyUpdate(source, update);
  const localUpdate = Y.encodeStateAsUpdate(donor);
  donor.destroy();
  return { update, localUpdate };
}

function replaySource(
  sourceDocGuid: string,
  includedLocalSequence: number,
  baseUpdate: Uint8Array,
  localUpdate: Uint8Array,
): ArtifactBodyReplaySource {
  return {
    sourceDocGuid,
    includedLocalSequence,
    baseUpdate,
    localUpdate,
  };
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
  it("publishes and pins the exact basis before dispatch and keeps it after admission and worker loss", async () => {
    const { handle, worker } = createRig(undefined);
    const tile = await mountBody(handle);
    const sourceDoc = tile.fragment.doc;
    if (sourceDoc === null) throw new Error("expected source Y.Doc");
    const cuts = requireBodyCutApi(handle);
    const events: RendererBodyCutEvent[] = [];
    const publishedCaptures: {
      readonly cut: RendererBodyCutRef;
      readonly capture: ArtifactBodyReplaySource;
    }[] = [];
    const stopObserving = cuts.observe((event) => {
      events.push(event);
      if (event.kind !== "owed") return;
      // Owed publication is synchronous and precedes the worker dispatch.
      expect(worker.bodyUpdateCalls).toHaveLength(0);
      const capture = event.cut.capture();
      expect(capture).not.toBeNull();
      if (capture === null) {
        throw new Error("expected the owed cut to have a pinned capture");
      }
      publishedCaptures.push({ cut: event.cut, capture });
      expect(cuts.read(ARTIFACT_ID)).toContain(event.cut);
    });
    // Subscribe before the initial inventory read to close the registration
    // race; either this inventory or the owed event accounts for every cut.
    expect(cuts.read(ARTIFACT_ID)).toHaveLength(0);

    appendText(tile.fragment, " admitted");
    await flushMicrotasks();
    expect(publishedCaptures).toHaveLength(1);
    const publishedCapture = publishedCaptures[0];
    const { cut: published, capture: captureAtPublish } = publishedCapture;
    expect(worker.bodyUpdateCalls).toHaveLength(1);
    expect(captureAtPublish.sourceDocGuid).toBe("guid-body-obligation");
    expect(captureAtPublish.includedLocalSequence).toBe(published.sequence);
    const basisDoc = new Y.Doc();
    const capturedDoc = new Y.Doc();
    Y.applyUpdate(basisDoc, captureAtPublish.baseUpdate);
    Y.applyUpdate(capturedDoc, captureAtPublish.localUpdate);
    expect(bodyTextInDoc(basisDoc, ARTIFACT_ID)).toContain("base");
    expect(bodyTextInDoc(basisDoc, ARTIFACT_ID)).not.toContain("admitted");
    expect(
      bodyTextInDoc(capturedDoc, ARTIFACT_ID).match(/admitted/g),
    ).toHaveLength(1);

    worker.respondBodyUpdate(0, {
      outcome: { kind: "queued", reason: "worker accepted the update" },
      admission: { kind: "worker-owned", dirtyRevision: 2 },
    });
    await flushMicrotasks();
    applyProjection(handle, 2, { isDirty: true });
    expect(published.state()).toBe("worker-owned");
    expect(published.isOwed()).toBe(true);
    expect(cuts.read(ARTIFACT_ID)).toContain(published);
    expect(events.some((event) => event.kind === "covered")).toBe(false);

    tile.release();
    await flushMicrotasks();
    handle.body.onWorkerLost?.();
    expect(published.state()).toBe("recoverable");
    expect(cuts.read(ARTIFACT_ID)).toContain(published);

    const pinBodyCarry = handle.pinBodyCarry;
    if (pinBodyCarry === undefined) {
      throw new Error("store does not expose pinned body carry");
    }
    const pin = pinBodyCarry(new AbortController().signal, {
      artifactId: ARTIFACT_ID,
      cuts: [published],
    });
    const manifest = await pin.manifest;
    expect(manifest.bodies).toHaveLength(1);
    expect(manifest.bodies[0]?.rendererCuts).toEqual([published]);
    expect(Array.from(manifest.bodies[0]?.source.baseUpdate ?? [])).toEqual(
      Array.from(captureAtPublish.baseUpdate),
    );
    expect(manifest.bodies[0]?.source.localUpdate).toEqual(
      captureAtPublish.localUpdate,
    );

    const recoveredDoc = new Y.Doc();
    const carried = manifest.bodies[0];
    Y.applyUpdate(recoveredDoc, carried.source.localUpdate);
    expect(
      bodyTextInDoc(recoveredDoc, ARTIFACT_ID).match(/admitted/g),
    ).toHaveLength(1);
    recoveredDoc.destroy();
    capturedDoc.destroy();
    basisDoc.destroy();
    stopObserving();
  });

  it("combines admitted A and C around renderer-owned B without duplicating edits", async () => {
    const baseUpdate = createMultiParagraphBodyUpdate(ARTIFACT_ID, [
      "base-A",
      "base-B",
      "base-C",
    ]);
    const { handle, worker } = createRig(baseUpdate);
    const tile = await mountBody(handle);
    const sourceDoc = tile.fragment.doc;
    if (sourceDoc === null) throw new Error("expected source Y.Doc");
    const cutsApi = requireBodyCutApi(handle);
    const observed: RendererBodyCutRef[] = [];
    const stopObserving = cutsApi.observe((event) => {
      if (event.kind === "owed") observed.push(event.cut);
    });

    const editA = editParagraphAsIndependentClient(
      sourceDoc,
      baseUpdate,
      0,
      " worker-A-token",
    );
    await flushMicrotasks();
    editParagraphAsIndependentClient(
      sourceDoc,
      baseUpdate,
      1,
      " renderer-B-token",
    );
    await flushMicrotasks();
    const editC = editParagraphAsIndependentClient(
      sourceDoc,
      baseUpdate,
      2,
      " worker-C-token",
    );
    await flushMicrotasks();
    expect(worker.bodyUpdateCalls).toHaveLength(3);
    expect(observed).toHaveLength(3);
    const [cutA, cutB, cutC] = observed;
    expect([
      cutA.workerAttachment(),
      cutB.workerAttachment(),
      cutC.workerAttachment(),
    ]).toEqual([null, null, null]);
    expect([cutA.attachment, cutB.attachment, cutC.attachment]).toEqual([
      "attachment-1",
      "attachment-1",
      "attachment-1",
    ]);
    expect([cutA.sequence, cutB.sequence, cutC.sequence]).toEqual(
      [...observed]
        .map((cut) => cut.sequence)
        .sort((left, right) => left - right),
    );

    // A and C are independently admissible. B's exact renderer call is
    // refused, so the worker manifest contains the surrounding cuts only.
    worker.applyUpdateToTarget(0);
    worker.applyUpdateToTarget(2);
    worker.respondBodyUpdate(0, {
      outcome: { kind: "queued", reason: "A admitted" },
      admission: { kind: "worker-owned", dirtyRevision: 2 },
    });
    worker.respondBodyUpdate(2, {
      outcome: { kind: "queued", reason: "C admitted" },
      admission: { kind: "worker-owned", dirtyRevision: 4 },
    });
    worker.respondBodyUpdate(1, {
      outcome: { kind: "dropped", reason: "B remained renderer-owned" },
      admission: { kind: "refused" },
    });
    await flushMicrotasks();
    applyProjection(handle, 2, { isDirty: true });
    expect(cutA.state()).toBe("worker-owned");
    expect(cutC.state()).toBe("worker-owned");
    expect(cutB.state()).toBe("recoverable");
    expect([
      cutA.workerAttachment(),
      cutB.workerAttachment(),
      cutC.workerAttachment(),
    ]).toEqual(["attachment-1", null, "attachment-1"]);
    expect(cutsApi.read(ARTIFACT_ID)).toEqual([cutA, cutB, cutC]);

    // Model the worker's exact A/C cuts, whose basis excludes B. The
    // renderer B source is inserted between them by original sequence.
    const workerBaseForC = new Y.Doc();
    Y.applyUpdate(workerBaseForC, editA.localUpdate);
    const baseForC = Y.encodeStateAsUpdate(workerBaseForC);
    Y.applyUpdate(workerBaseForC, editC.update);
    const workerLocalForC = Y.encodeStateAsUpdate(workerBaseForC);
    const manifest: ArtifactBodyCarryManifest = {
      complete: true,
      bodyComplete: true,
      bodies: [
        {
          artifactId: ARTIFACT_ID,
          cutId: "worker-cut-A",
          source: replaySource(
            "guid-body-obligation",
            cutA.sequence,
            baseUpdate,
            editA.localUpdate,
          ),
        },
        {
          artifactId: ARTIFACT_ID,
          cutId: "worker-cut-C",
          source: replaySource(
            "guid-body-obligation",
            cutC.sequence,
            baseForC,
            workerLocalForC,
          ),
        },
      ],
    };
    const combined = combineBodyCutCaptures(manifest, [cutA, cutB, cutC]);
    expect(
      combined.bodies
        .flatMap((body) => body.rendererCuts ?? [])
        .map((cut) => cut.sequence),
    ).toEqual([cutA.sequence, cutB.sequence, cutC.sequence]);
    const destination = new Y.Doc();
    for (const body of combined.bodies) {
      Y.applyUpdate(destination, body.source.localUpdate);
    }
    const destinationText = bodyTextInDoc(destination, ARTIFACT_ID);
    expect(destinationText.match(/worker-A-token/g)).toHaveLength(1);
    expect(destinationText.match(/renderer-B-token/g)).toHaveLength(1);
    expect(destinationText.match(/worker-C-token/g)).toHaveLength(1);

    const publishCoverage = handle.body.onBodyCutCoverage;
    if (publishCoverage === undefined) {
      throw new Error("store does not accept attributed body-cut coverage");
    }
    publishCoverage({
      docKey: ARTIFACT_ID,
      binding: cutA.binding,
      sequences: [cutA.sequence, cutC.sequence],
    });
    expect(cutA.isOwed()).toBe(false);
    expect(cutC.isOwed()).toBe(false);
    expect(cutB.isOwed()).toBe(true);

    const coveredEventsBeforeDuplicates = observed.filter(
      (cut) => !cut.isOwed(),
    ).length;
    publishCoverage({
      docKey: ARTIFACT_ID,
      binding: cutA.binding,
      sequences: [cutA.sequence, cutC.sequence],
    });
    publishCoverage({
      docKey: ARTIFACT_ID,
      binding: `${cutA.binding}:stale`,
      sequences: [cutB.sequence],
    });
    expect(cutB.isOwed()).toBe(true);
    expect(observed.filter((cut) => !cut.isOwed()).length).toBe(
      coveredEventsBeforeDuplicates,
    );
    publishCoverage({
      docKey: ARTIFACT_ID,
      binding: cutB.binding,
      sequences: [cutB.sequence],
    });
    expect(cutsApi.read(ARTIFACT_ID)).toHaveLength(0);

    destination.destroy();
    workerBaseForC.destroy();
    stopObserving();
    tile.release();
  });

  it("fences discarded cuts and ignores old-binding coverage after a same-GUID regrant", async () => {
    const oldRig = createRig(undefined);
    const oldTile = await mountBody(oldRig.handle);
    const oldCuts = requireBodyCutApi(oldRig.handle);
    const oldEvents: RendererBodyCutEvent[] = [];
    const stopOldObserver = oldCuts.observe((event) => oldEvents.push(event));
    appendText(oldTile.fragment, " discarded");
    await flushMicrotasks();
    expect(oldCuts.read(ARTIFACT_ID)).toHaveLength(1);
    const oldCut = oldCuts.read(ARTIFACT_ID)[0];

    oldRig.handle.store.getState().discardUnsyncedEdits();
    await flushMicrotasks();
    expect(
      oldEvents.some(
        (event) => event.kind === "fenced" && event.binding === oldCut.binding,
      ),
    ).toBe(true);
    expect(oldCut.isOwed()).toBe(false);
    expect(oldCuts.read(ARTIFACT_ID)).toHaveLength(0);
    oldTile.release();

    // T16's writable regrant uses the same logical body identity, but a new
    // handle binding. A delayed acknowledgement from the discarded binding
    // cannot retire a new cut with the same local sequence number.
    const nextRig = createRig(undefined);
    const nextTile = await mountBody(nextRig.handle);
    const nextCuts = requireBodyCutApi(nextRig.handle);
    appendText(nextTile.fragment, " regranted");
    await flushMicrotasks();
    expect(nextCuts.read(ARTIFACT_ID)).toHaveLength(1);
    const nextCut = nextCuts.read(ARTIFACT_ID)[0];
    expect(nextCut.artifactId).toBe(oldCut.artifactId);
    expect(nextCut.binding).not.toBe(oldCut.binding);

    publishBodyCutCoverage(nextRig.handle, oldCut.binding, [nextCut.sequence]);
    publishBodyCutCoverage(nextRig.handle, oldCut.binding, [oldCut.sequence]);
    expect(nextCut.isOwed()).toBe(true);
    expect(nextCuts.read(ARTIFACT_ID)).toEqual([nextCut]);
    publishBodyCutCoverage(nextRig.handle, nextCut.binding, [nextCut.sequence]);
    expect(nextCut.isOwed()).toBe(false);
    expect(nextCuts.read(ARTIFACT_ID)).toHaveLength(0);

    stopOldObserver();
    nextTile.release();
  });

  it("does not retire a successor cut on duplicate coverage for an older cut", async () => {
    const { handle } = createRig(undefined);
    const tile = await mountBody(handle);
    const cuts = requireBodyCutApi(handle);
    const covered: RendererBodyCutRef[] = [];
    const stopObserving = cuts.observe((event) => {
      if (event.kind === "covered") covered.push(event.cut);
    });

    appendText(tile.fragment, " first");
    await flushMicrotasks();
    expect(cuts.read(ARTIFACT_ID)).toHaveLength(1);
    const first = cuts.read(ARTIFACT_ID)[0];
    publishBodyCutCoverage(handle, first.binding, [first.sequence]);
    expect(first.isOwed()).toBe(false);
    expect(covered).toEqual([first]);

    appendText(tile.fragment, " successor");
    await flushMicrotasks();
    expect(cuts.read(ARTIFACT_ID)).toHaveLength(1);
    const successor = cuts.read(ARTIFACT_ID)[0];
    expect(successor.binding).toBe(first.binding);
    expect(successor.sequence).toBeGreaterThan(first.sequence);

    // Delayed duplicate and old-sequence coverage arrive after the successor
    // exists. Neither is authority evidence for that newer cut.
    publishBodyCutCoverage(handle, first.binding, [first.sequence]);
    publishBodyCutCoverage(handle, first.binding, [first.sequence]);
    expect(successor.isOwed()).toBe(true);
    expect(cuts.read(ARTIFACT_ID)).toEqual([successor]);
    expect(covered).toEqual([first]);

    publishBodyCutCoverage(handle, successor.binding, [successor.sequence]);
    expect(successor.isOwed()).toBe(false);
    expect(covered).toEqual([first, successor]);
    stopObserving();
    tile.release();
  });

  it("retries a refused replay on Tile Reload and clears its exact cut only on coverage", async () => {
    const { handle, worker } = createRig(undefined);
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
      update: baseUpdate,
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
      update: baseUpdate,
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
    expect(handle.store.getState().isDirty).toBe(true);
    publishExactWorkerCoverage(handle, "attachment-2");
    expect(requireBodyCutApi(handle).read(ARTIFACT_ID)).toHaveLength(0);
    expect(handle.store.getState().isDirty).toBe(false);
    expect(handle.isClean()).toBe(true);
    tile.release();
  });

  it("keeps the refused app edit through nonready and covers it on a recovered seed", async () => {
    const { handle, worker } = createRig(undefined);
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
      update: baseUpdate,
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
    expect(handle.store.getState().isDirty).toBe(true);
    publishExactWorkerCoverage(handle, "attachment-2");
    expect(requireBodyCutApi(handle).read(ARTIFACT_ID)).toHaveLength(0);
    expect(handle.store.getState().isDirty).toBe(false);
    expect(handle.isClean()).toBe(true);
    recoveredTile.release();
  });

  it("keeps an app-only close guard when the later sequence is accepted first", async () => {
    const { handle, worker } = createRig(undefined);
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
      update: baseUpdate,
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
    const packet = updateRequest(worker, 2).request;
    const completion = packet.completion as {
      readonly rendererSequences: readonly number[];
      readonly target: { readonly attachment: string };
    };
    expect(completion.target.attachment).toBe("attachment-2");
    expect(completion.rendererSequences).toEqual([1, 2]);
    const rebuilt = new Y.Doc();
    Y.applyUpdate(rebuilt, baseUpdate);
    Y.applyUpdate(rebuilt, packet.update as Uint8Array);
    worker.applyUpdateToTarget(2);
    const target = worker.targetsByAttachment.get("attachment-2");
    if (target === undefined) throw new Error("expected attachment-2 target");
    const targetText = bodyTextInDoc(target, ARTIFACT_ID);
    expect(targetText).toEqual(bodyTextInDoc(sourceDoc, ARTIFACT_ID));
    expect(bodyTextInDoc(rebuilt, ARTIFACT_ID)).toEqual(targetText);
    expect(targetText.match(/base first second/g)).toHaveLength(1);
    rebuilt.destroy();
    worker.respondBodyUpdate(2, {
      outcome: { kind: "queued", reason: "exact cut now owned" },
      admission: { kind: "worker-owned", dirtyRevision: 8 },
    });
    await flushMicrotasks();
    expect(handle.isClean()).toBe(false);
    applyProjection(handle, 8, { isDirty: true });
    applyProjection(handle, 9, { isDirty: false });
    expect(handle.store.getState().isDirty).toBe(true);
    const cuts = requireBodyCutApi(handle);
    expect(
      cuts
        .read(ARTIFACT_ID)
        .map((cut) => [cut.sequence, cut.state(), cut.workerAttachment()]),
    ).toEqual([
      [1, "worker-owned", "attachment-2"],
      [2, "worker-owned", "attachment-2"],
    ]);
    const [cut1, cut2] = cuts.read(ARTIFACT_ID);
    publishBodyCutCoverage(handle, cut1.binding, [1]);
    expect(
      cuts
        .read(ARTIFACT_ID)
        .map((cut) => [cut.sequence, cut.workerAttachment()]),
    ).toEqual([[2, "attachment-2"]]);
    expect(handle.store.getState().isDirty).toBe(true);
    expect(handle.isClean()).toBe(false);
    publishBodyCutCoverage(handle, cut2.binding, [2]);
    expect(requireBodyCutApi(handle).read(ARTIFACT_ID)).toHaveLength(0);
    expect(handle.store.getState().isDirty).toBe(false);
    expect(handle.isClean()).toBe(true);
  });

  it("does not clear dirty from an unrelated projection while the dirty proof is ordered", async () => {
    const { handle, worker } = createRig(undefined);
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
    expect(handle.store.getState().isDirty).toBe(true);
    publishExactWorkerCoverage(handle, "attachment-1");
    expect(requireBodyCutApi(handle).read(ARTIFACT_ID)).toHaveLength(0);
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
