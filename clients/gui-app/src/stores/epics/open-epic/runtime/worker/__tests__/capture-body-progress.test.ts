import { OwedBodyWork } from "../owed-body-work";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import { canvasLayoutRootKey } from "@traycer/protocol/persistence/epic/canvas-layout";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import * as Y from "yjs";
import type {
  OpenEpicBodyCarryPlacement,
  OpenEpicStoreHandle,
} from "../../../store";
import { createArtifactRoomTier } from "../../artifact-room-tier";
import { encodeDocStateVectorBase64 } from "../../dirty-watermark";
import { createRendererRuntimeEnvironment } from "../../runtime-environment";
import {
  isUncoveredBodyCarry,
  markBodyCarryCovered,
  type BodyCarryCapture,
} from "../body-carry-coverage";
import { captureBodyProgress } from "../capture-body-progress";
import {
  authoredBodyCut,
  captureRendererBodyCut,
  combineBodyCutCaptures,
  type CapturedBodyCarryManifest,
  type RendererBodyCutRef,
} from "../renderer-body-cut";
import { stageBodyCarries } from "../stage-body-carries";

const artifactId = "artifact";
const target = {
  attachment: "destination-attachment",
  docGuid: "destination-doc",
  hold: "destination-hold",
};

function capturedItem(id: string): BodyCarryCapture {
  return {
    artifactId,
    cutId: id,
    source: {
      sourceDocGuid: id,
      includedLocalSequence: 1,
      baseUpdate: new Uint8Array([0, 0]),
      localUpdate: new Uint8Array([1, 0]),
    },
  };
}

function origin(binding: string, manifest: CapturedBodyCarryManifest) {
  const pinBodyCarry = vi.fn<NonNullable<OpenEpicStoreHandle["pinBodyCarry"]>>(
    () => ({
      binding,
      manifest: Promise.resolve(manifest),
      isBindingCurrent: () => true,
      isCurrent: () => true,
    }),
  );
  return {
    handle: { pinBodyCarry },
    pinBodyCarry,
  };
}

describe("captureBodyProgress", () => {
  it("captures the worker-only origin with the renderer-owned origin and tracks their exact coverage", async () => {
    const cut: RendererBodyCutRef = {
      artifactId,
      binding: "renderer-binding",
      cutId: "renderer-cut",
      attachment: "renderer-attachment",
      sequence: 1,
      capture: () => null,
      isOwed: () => true,
      state: () => "recoverable",
      workerAttachment: () => null,
      retire: vi.fn(),
    };
    const workerOnly = capturedItem("worker-only");
    const rendererItem = {
      ...capturedItem("renderer-cut"),
      rendererCuts: [cut],
    };
    const worker = origin("worker-binding", {
      bodies: [workerOnly],
      bodyComplete: true,
      complete: true,
    });
    const renderer = origin("renderer-binding", {
      bodies: [rendererItem],
      bodyComplete: true,
      complete: true,
    });
    const signal = new AbortController().signal;
    const onCovered = vi.fn();
    const work = new OwedBodyWork();
    const input = {
      work,
      artifactId,
      binding: "destination-binding",
      target,
      cuts: [cut],
      signal,
      onCovered,
      getOrigin: () => renderer.handle,
      retainedSources: [worker.handle, renderer.handle],
      retireCoveredSource: vi.fn(),
    };

    const captured = await captureBodyProgress(input);
    expect(captured.kind).toBe("captured");
    if (captured.kind !== "captured")
      throw new Error("Expected scoped captures");
    expect(worker.pinBodyCarry).toHaveBeenCalledExactlyOnceWith(signal, {
      artifactId,
      cuts: undefined,
    });
    expect(renderer.pinBodyCarry).toHaveBeenCalledExactlyOnceWith(signal, {
      artifactId,
      cuts: [cut],
    });
    expect(captured.placements.map(({ source }) => source)).toEqual([
      workerOnly.source,
      rendererItem.source,
    ]);

    captured.placements[1].covered();
    captured.covered();
    expect(onCovered).toHaveBeenCalledExactlyOnceWith([cut]);
    expect(isUncoveredBodyCarry(work, "worker-binding", workerOnly)).toBe(true);

    const remaining = await captureBodyProgress({ ...input, cuts: [] });
    expect(remaining.kind).toBe("captured");
    if (remaining.kind !== "captured")
      throw new Error("Expected worker custody");
    expect(remaining.placements.map(({ source }) => source)).toEqual([
      workerOnly.source,
    ]);
    remaining.placements[0].covered();
    remaining.covered();
    expect(isUncoveredBodyCarry(work, "worker-binding", workerOnly)).toBe(
      false,
    );
    expect(onCovered).toHaveBeenCalledTimes(1);
  });
});

const bodyKey = artifactBodyFragmentName(artifactId);
const originalText = "Published text";
const firstText = "Published text firstword";
const finalText = "Published text firstword secondword";

function newDoc(clientID: number): Y.Doc {
  const doc = new Y.Doc();
  doc.clientID = clientID;
  onTestFinished(() => doc.destroy());
  return doc;
}

function appendParagraph(doc: Y.Doc, value: string): Y.XmlText {
  const text = new Y.XmlText(value);
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.push([text]);
  doc.getXmlFragment(bodyKey).push([paragraph]);
  return text;
}

function paragraphs(doc: Y.Doc): string[] {
  return doc
    .getXmlFragment(bodyKey)
    .toArray()
    .map((paragraph: unknown) => {
      if (!(paragraph instanceof Y.XmlElement))
        throw new Error("Expected a paragraph");
      const rendered: unknown = paragraph.toJSON();
      if (typeof rendered !== "string")
        throw new Error("Expected serialized paragraph text");
      return rendered;
    });
}

function expectedParagraph(value: string): string {
  return `<paragraph>${value}</paragraph>`;
}

interface AuthoredCuts {
  readonly work: OwedBodyWork;
  readonly doc: Y.Doc;
  readonly cuts: readonly RendererBodyCutRef[];
}

function authoredCuts(
  changes: readonly ((doc: Y.Doc, text: Y.XmlText) => void)[],
  interveningChange: ((doc: Y.Doc) => void) | undefined,
): AuthoredCuts {
  const doc = newDoc(104);
  const text = appendParagraph(doc, originalText);
  const binding = "source-binding";
  const cuts = changes.map((change, index): RendererBodyCutRef => {
    const sequence = index + 1;
    if (index === 1) interveningChange?.(doc);
    const basis = { update: Y.encodeStateAsUpdate(doc), previous: null };
    const before = Y.encodeStateVector(doc);
    change(doc, text);
    const captured = captureRendererBodyCut(
      "source-guid",
      sequence,
      basis,
      Y.encodeStateAsUpdate(doc, before),
    );
    return {
      artifactId,
      binding,
      attachment: "source-attachment",
      cutId: `source-cut-${sequence}`,
      sequence,
      capture: () => captured,
      isOwed: () => true,
      state: () => "recoverable",
      workerAttachment: () => null,
      retire: vi.fn(),
    };
  });
  return { doc, cuts, work: new OwedBodyWork() };
}

async function captureAuthored(
  { cuts, work }: AuthoredCuts,
  authority: "one-origin" | "separate-origins" | "covered-gap",
) {
  const bodies = combineBodyCutCaptures(
    { bodies: [], bodyComplete: true, complete: true },
    cuts,
  ).bodies;
  expect(bodies.map(({ cutId }) => cutId)).toEqual(
    cuts.map(({ cutId }) => cutId),
  );

  const skipped = capturedItem("covered-worker-item");
  const sources =
    authority === "separate-origins"
      ? bodies.map((body) =>
          origin("source-binding", {
            bodies: [body],
            bodyComplete: true,
            complete: true,
          }),
        )
      : [
          origin("source-binding", {
            bodies:
              authority === "covered-gap"
                ? [bodies[0], skipped, ...bodies.slice(1)]
                : bodies,
            bodyComplete: true,
            complete: true,
          }),
        ];
  if (authority === "covered-gap")
    markBodyCarryCovered(work, "source-binding", skipped);

  const onCovered = vi.fn();
  const result = await captureBodyProgress({
    work,
    artifactId,
    binding: "destination-binding",
    target,
    cuts,
    signal: new AbortController().signal,
    onCovered,
    getOrigin: (cut) =>
      sources[authority === "separate-origins" ? cuts.indexOf(cut) : 0].handle,
    retainedSources: sources.map(({ handle }) => handle),
    retireCoveredSource: vi.fn(),
  });
  if (result.kind !== "captured") throw new Error("Expected the authored cuts");
  expect(result.placements).toHaveLength(cuts.length);
  return { result, onCovered };
}

function placeOnAuthority(
  authority: Y.Doc,
  placements: readonly OpenEpicBodyCarryPlacement[],
) {
  const detached = new Y.Doc();
  onTestFinished(() => detached.destroy());
  Y.applyUpdate(detached, Y.encodeStateAsUpdate(authority));
  const staged = stageBodyCarries(artifactId, detached, placements);
  expect(staged.unplacedCarries).toEqual([]);
  expect(staged.placedCarries).toEqual(placements);
  if (staged.update !== null) Y.applyUpdate(authority, staged.update);
  return staged;
}

function independentAuthority(seed: Y.Doc): Y.Doc {
  const authority = newDoc(107);
  Y.applyUpdate(authority, Y.encodeStateAsUpdate(seed));
  return authority;
}

function addFirstWord(_doc: Y.Doc, text: Y.XmlText): void {
  text.insert(text.length, " firstword");
}

function addSecondWord(_doc: Y.Doc, text: Y.XmlText): void {
  text.insert(text.length, " secondword");
}

describe("staging two authored carry cuts", () => {
  it("does not replay a committed terminal paragraph and still settles its original cuts", async () => {
    const authored = authoredCuts([addFirstWord, addSecondWord], undefined);
    const first = await captureAuthored(authored, "one-origin");
    const authority = newDoc(105);
    appendParagraph(authority, originalText);
    expect(
      placeOnAuthority(authority, first.result.placements).update,
    ).not.toBeNull();
    expect(paragraphs(authority)).toEqual([expectedParagraph(finalText)]);
    expect(first.onCovered).not.toHaveBeenCalled();

    const returned = await captureAuthored(authored, "one-origin");
    const returnSeed = independentAuthority(authority);
    const staged = placeOnAuthority(returnSeed, returned.result.placements);
    expect(staged.update).toBeNull();
    expect(paragraphs(returnSeed)).toEqual([expectedParagraph(finalText)]);
    expect(returned.onCovered).not.toHaveBeenCalled();

    for (const carry of staged.placedCarries) carry.covered();
    returned.result.covered();
    expect(returned.onCovered).toHaveBeenCalledExactlyOnceWith(authored.cuts);
  });

  it("reuses an unacknowledged translation after a second speculative staging", async () => {
    const authored = authoredCuts([addFirstWord], undefined);
    const { result } = await captureAuthored(authored, "one-origin");
    const authority = newDoc(105);
    appendParagraph(authority, originalText);
    const stale = independentAuthority(authority);
    const landed = placeOnAuthority(authority, result.placements);
    expect(landed.update).not.toBeNull();
    placeOnAuthority(stale, result.placements);
    expect(
      placeOnAuthority(independentAuthority(authority), result.placements)
        .update,
    ).toBeNull();
    expect(paragraphs(authority)).toEqual([expectedParagraph(firstText)]);
  });

  it.each([
    {
      name: "a committed prefix",
      second: addSecondWord,
      expected: finalText,
    },
    {
      name: "an undo of the committed prefix",
      second: (_doc: Y.Doc, text: Y.XmlText) =>
        text.delete(originalText.length, " firstword".length),
      expected: originalText,
    },
  ])("retains ordinary staging for $name", async ({ second, expected }) => {
    const authored = authoredCuts([addFirstWord, second], undefined);
    const { result } = await captureAuthored(authored, "one-origin");
    const authority = newDoc(105);
    appendParagraph(authority, originalText);
    placeOnAuthority(authority, result.placements.slice(0, 1));
    expect(paragraphs(authority)).toEqual([expectedParagraph(firstText)]);

    const returned = independentAuthority(authority);
    expect(placeOnAuthority(returned, result.placements).update).not.toBeNull();
    expect(paragraphs(returned)).toEqual([expectedParagraph(expected)]);
  });

  it.each(["separate-origins", "covered-gap"] as const)(
    "does not infer authored adjacency across %s",
    async (boundary) => {
      const authored = authoredCuts([addFirstWord, addSecondWord], undefined);
      const { result } = await captureAuthored(authored, boundary);
      const seed = newDoc(105);
      appendParagraph(seed, finalText);
      expect(placeOnAuthority(seed, result.placements).update).not.toBeNull();
      expect(paragraphs(seed)).toEqual(
        [finalText, finalText].map(expectedParagraph),
      );
    },
  );

  it("preserves a peer paragraph which differs from the terminal authored seed", async () => {
    const authored = authoredCuts([addFirstWord, addSecondWord], undefined);
    const { result } = await captureAuthored(authored, "one-origin");
    const peerText = "peer paragraph";
    const seed = newDoc(105);
    appendParagraph(seed, finalText);
    appendParagraph(seed, peerText);
    const previousBehavior = independentAuthority(seed);
    placeOnAuthority(
      previousBehavior,
      result.placements.map((carry) => ({
        ...carry,
        authored: undefined,
      })),
    );
    placeOnAuthority(seed, result.placements);
    expect(paragraphs(seed)).toEqual(paragraphs(previousBehavior));
    expect(paragraphs(seed)).toContain(expectedParagraph(peerText));
  });

  it("credits individually covered native cuts across a peer deletion with unchanged clocks", async () => {
    const authored = authoredCuts([addFirstWord, addSecondWord], (doc) => {
      const peer = independentAuthority(doc);
      const paragraph = peer.getXmlFragment(bodyKey).get(0);
      if (!(paragraph instanceof Y.XmlElement))
        throw new Error("Expected a peer paragraph");
      const peerText = paragraph.get(0);
      if (!(peerText instanceof Y.XmlText))
        throw new Error("Expected peer text");
      const before = Y.encodeStateVector(peer);
      peerText.delete(0, "Published ".length);
      expect(Y.encodeStateVector(peer)).toEqual(before);
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer, before));
    });
    const { result } = await captureAuthored(authored, "one-origin");
    const seed = independentAuthority(authored.doc);
    expect(placeOnAuthority(seed, result.placements).update).toBeNull();
    expect(paragraphs(seed)).toEqual([
      expectedParagraph(finalText.slice("Published ".length)),
    ]);
  });

  it("keeps intentional identical paragraphs in a terminal return seed", async () => {
    const repeated = "intentional repeat";
    const addRepeat = (doc: Y.Doc) => {
      appendParagraph(doc, repeated);
    };
    const authored = authoredCuts([addRepeat, addRepeat], undefined);
    const { result } = await captureAuthored(authored, "one-origin");
    const seed = independentAuthority(authored.doc);
    expect(placeOnAuthority(seed, result.placements).update).toBeNull();
    expect(paragraphs(seed)).toEqual(
      [originalText, repeated, repeated].map(expectedParagraph),
    );
  });

  it("keeps a seed that also contains canvas state on the ordinary path", async () => {
    const authored = authoredCuts([addFirstWord, addSecondWord], undefined);
    const { result } = await captureAuthored(authored, "one-origin");
    const seed = newDoc(105);
    appendParagraph(seed, finalText);
    const canvas = seed.getMap(canvasLayoutRootKey(artifactId));
    canvas.set("peer", true);
    expect(placeOnAuthority(seed, result.placements).update).not.toBeNull();
    expect(canvas.get("peer")).toBe(true);
  });

  it("cannot credit a locally visible terminal chain from only a later unrelated write", async () => {
    const authored = authoredCuts([addFirstWord, addSecondWord], undefined);
    const { result: chain, onCovered } = await captureAuthored(
      authored,
      "one-origin",
    );
    const unrelatedText = "unrelated worker paragraph";
    const unrelated = authoredCuts(
      [
        (doc) => {
          appendParagraph(doc, unrelatedText);
        },
      ],
      undefined,
    );
    const { result: other } = await captureAuthored(unrelated, "one-origin");

    const authority = newDoc(105);
    appendParagraph(authority, originalText);
    const tier = createArtifactRoomTier({
      environment: createRendererRuntimeEnvironment(),
      session: {
        transportStatus: () => "open",
        permissionRole: () => "owner",
        writeGateRole: () => "owner",
        isWritableRole: () => true,
        hasFreshRootSnapshotForOpenCycle: () => true,
        canSendBodyWrites: () => true,
        degradedReason: () => null,
      },
      send: () => ({ kind: "sent" }),
      onDivergenceChanged: () => undefined,
      isDisposed: () => false,
      budget: null,
    });
    onTestFinished(() => tier.dispose());
    tier.acquireSync(artifactId);
    tier.applySnapshot({
      artifactRoomId: artifactId,
      snapshotBytes: Y.encodeStateAsUpdate(authority),
      hostStateVectorBase64: encodeDocStateVectorBase64(authority),
      seed: "full",
      docGuid: target.docGuid,
    });

    const visible = independentAuthority(authority);
    const paragraph = visible.getXmlFragment(bodyKey).get(0);
    if (!(paragraph instanceof Y.XmlElement))
      throw new Error("Expected the locally visible paragraph");
    const visibleText = paragraph.get(0);
    if (!(visibleText instanceof Y.XmlText))
      throw new Error("Expected the locally visible text");
    addFirstWord(visible, visibleText);
    addSecondWord(visible, visibleText);
    expect(paragraphs(visible)).toEqual([expectedParagraph(finalText)]);
    expect(paragraphs(authority)).toEqual([expectedParagraph(originalText)]);

    // Replay just the unrelated update on a detached candidate using the
    // same writer ID. The authority can contain those exact bytes without
    // knowing anything about the terminal text visible only to the renderer.
    const onlyOther = newDoc(109);
    Y.applyUpdate(onlyOther, Y.encodeStateAsUpdate(visible));
    const otherWrite = stageBodyCarries(
      artifactId,
      onlyOther,
      other.placements,
    );
    if (otherWrite.update === null) throw new Error("Expected unrelated bytes");
    const unrelatedAuthority = independentAuthority(authority);
    Y.applyUpdate(unrelatedAuthority, otherWrite.update);
    expect(paragraphs(unrelatedAuthority)).toEqual(
      [originalText, unrelatedText].map(expectedParagraph),
    );

    const candidate = newDoc(109);
    Y.applyUpdate(candidate, Y.encodeStateAsUpdate(visible));
    const staged = stageBodyCarries(artifactId, candidate, [
      ...chain.placements,
      ...other.placements,
    ]);
    const covered = tier.acceptExternalCarry(
      {
        artifactId,
        docGuid: target.docGuid,
        binding: "destination-binding",
        target,
        generation: 1,
        update: staged.update,
        seedSnapshot: staged.seedSnapshot,
      },
      () => true,
    );
    const finished = vi.fn();
    const settlement = covered.then((accepted) => {
      finished(accepted);
      if (!accepted) return;
      for (const carry of staged.placedCarries) carry.covered();
      chain.covered();
    });
    tier.applyCoverage(
      artifactId,
      encodeDocStateVectorBase64(candidate),
      "superseded-guid",
      undefined,
    );
    await Promise.resolve();
    expect(finished).not.toHaveBeenCalled();
    tier.applyCoverage(
      artifactId,
      encodeDocStateVectorBase64(unrelatedAuthority),
      target.docGuid,
      undefined,
    );
    await Promise.resolve();
    expect(finished).not.toHaveBeenCalled();
    expect(onCovered).not.toHaveBeenCalled();

    if (staged.update === null) throw new Error("Expected the mixed placement");
    Y.applyUpdate(authority, staged.update);
    tier.applyCoverage(
      artifactId,
      encodeDocStateVectorBase64(authority),
      target.docGuid,
      undefined,
    );
    await settlement;
    expect(finished).toHaveBeenCalledExactlyOnceWith(true);
    expect(onCovered).toHaveBeenCalledExactlyOnceWith(authored.cuts);
  });
});

function workerRepresentation(cut: RendererBodyCutRef): BodyCarryCapture {
  const captured = cut.capture();
  if (captured === null) throw new Error("Expected original renderer capture");
  const { sourceDocGuid, includedLocalSequence, baseUpdate, localUpdate } =
    captured;
  return {
    artifactId: cut.artifactId,
    cutId: "worker-lineage:2:2",
    source: {
      sourceDocGuid,
      includedLocalSequence,
      baseUpdate,
      localUpdate,
    },
  };
}

function withMoreWorkerHistory(
  update: Uint8Array,
  edit: (doc: Y.Doc) => void,
): Uint8Array {
  const doc = newDoc(242);
  Y.applyUpdate(doc, update);
  edit(doc);
  return Y.encodeStateAsUpdate(doc);
}

function rendererAndWorkerCuts(
  worker: BodyCarryCapture,
  refs: readonly RendererBodyCutRef[],
): CapturedBodyCarryManifest {
  return combineBodyCutCaptures(
    { bodies: [worker], bodyComplete: true, complete: true },
    refs,
  );
}

describe("worker and renderer cuts retain separate owners", () => {
  it("keeps equal worker bytes separate from the renderer receipt and preserves ACK coverage", async () => {
    const chain = authoredCuts([addFirstWord, addSecondWord], undefined);
    const [first, second] = chain.cuts;
    const worker = workerRepresentation(second);
    const manifest = rendererAndWorkerCuts(worker, chain.cuts);
    expect(manifest.bodies.map(({ cutId }) => cutId)).toEqual([
      first.cutId,
      worker.cutId,
      second.cutId,
    ]);
    const represented = manifest.bodies[1];
    expect(represented.source).toBe(worker.source);
    expect(represented.rendererCuts).toBeUndefined();
    expect(manifest.bodies[2]?.rendererCuts).toEqual([second]);
    expect(manifest.bodies[1]?.source.localUpdate).toEqual(
      manifest.bodies[2]?.source.localUpdate,
    );
    expect(authoredBodyCut(represented, "unrelated-binding")).toBeUndefined();

    const retained = origin(first.binding, manifest);
    const onCovered = vi.fn();
    const work = new OwedBodyWork();
    const capture = await captureBodyProgress({
      work,
      artifactId,
      binding: "destination-binding",
      target,
      cuts: chain.cuts,
      signal: new AbortController().signal,
      onCovered,
      getOrigin: () => retained.handle,
      retainedSources: [retained.handle],
      retireCoveredSource: vi.fn(),
    });
    if (capture.kind !== "captured") throw new Error("Expected both cuts");
    const seed = independentAuthority(chain.doc);
    const final = placeOnAuthority(seed, capture.placements);
    expect(final.update).toBeNull();
    expect(isUncoveredBodyCarry(work, first.binding, worker)).toBe(true);
    expect(onCovered).not.toHaveBeenCalled();
    for (const placement of final.placedCarries) placement.covered();
    capture.covered();
    expect(isUncoveredBodyCarry(work, first.binding, worker)).toBe(false);
    expect(onCovered).toHaveBeenCalledExactlyOnceWith([first, second]);
  });

  it.each([
    "worker-only",
    "aggregate",
    "extra-worker-edit",
    "extra-delete",
    "different-base",
    "advanced-cutoff",
    "incomplete-history",
    "missing-worker-cut-id",
    "wrong-guid",
  ] as const)("does not infer an authored leaf from %s", (kind) => {
    const chain = authoredCuts([addFirstWord, addSecondWord], undefined);
    const [first, second] = chain.cuts;
    const worker = workerRepresentation(second);
    const base = workerRepresentation(first).source.baseUpdate;
    const local = worker.source.localUpdate;
    let selected: readonly RendererBodyCutRef[] = [second];
    let body = worker;
    switch (kind) {
      case "worker-only":
        selected = [];
        break;
      case "aggregate":
        selected = chain.cuts;
        body = { ...worker, source: { ...worker.source, baseUpdate: base } };
        break;
      case "extra-worker-edit":
        body = {
          ...worker,
          source: {
            ...worker.source,
            localUpdate: withMoreWorkerHistory(local, (doc) => {
              appendParagraph(doc, "extra worker edit");
            }),
          },
        };
        break;
      case "extra-delete":
        body = {
          ...worker,
          source: {
            ...worker.source,
            localUpdate: withMoreWorkerHistory(local, (doc) => {
              const paragraph = doc.getXmlFragment(bodyKey).get(0);
              if (!(paragraph instanceof Y.XmlElement))
                throw new Error("Expected a paragraph");
              const text = paragraph.get(0);
              if (!(text instanceof Y.XmlText))
                throw new Error("Expected paragraph text");
              const before = Y.encodeStateVector(doc);
              text.delete(0, "Published ".length);
              expect(Y.encodeStateVector(doc)).toEqual(before);
            }),
          },
        };
        break;
      case "different-base":
        body = { ...worker, source: { ...worker.source, baseUpdate: base } };
        break;
      case "advanced-cutoff":
        body = {
          ...worker,
          source: {
            ...worker.source,
            includedLocalSequence: second.sequence + 1,
          },
        };
        break;
      case "incomplete-history": {
        const peer = newDoc(247);
        const text = peer.getText("other");
        text.insert(0, "absent prefix");
        const before = Y.encodeStateVector(peer);
        text.insert(text.length, "detached tail");
        const pending = Y.encodeStateAsUpdate(peer, before);
        body = {
          ...worker,
          source: {
            ...worker.source,
            localUpdate: Y.mergeUpdates([local, pending]),
          },
        };
        break;
      }
      case "missing-worker-cut-id":
        body = { artifactId: worker.artifactId, source: worker.source };
        break;
      case "wrong-guid":
        body = {
          ...worker,
          source: { ...worker.source, sourceDocGuid: "other-guid" },
        };
        break;
    }

    const { bodies } = rendererAndWorkerCuts(body, selected);
    const represented = bodies.find((item) => item.source === body.source);
    if (represented === undefined)
      throw new Error("Missing original worker item");
    expect(represented.rendererCuts).toBeUndefined();
    expect(
      bodies
        .filter((item) => item.rendererCuts !== undefined)
        .flatMap((item) => item.rendererCuts ?? []),
    ).toEqual(selected);
    expect(authoredBodyCut(represented, second.binding)).toBeUndefined();
  });
});
