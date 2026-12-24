import { expect, it, onTestFinished } from "vitest";
import * as Y from "yjs";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import type { OwedSource } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import {
  AcknowledgedBodyCutReader,
  authoredBodyCut,
  captureRendererBodyCut,
  combineBodyCutCaptures,
  type RendererBodyCutRef,
} from "../renderer-body-cut";
import { stageBodyObligation } from "../stage-artifact-body-replay";
import type { StagedBodySettlement } from "../named-body-obligations";
import {
  BodyCarryAttempt,
  OwedBodyWork,
  completeSnapshot,
} from "../owed-body-work";
import { stageBodyCarries } from "../stage-body-carries";

import { createArtifactBodyTier } from "../../artifact-body-tier";
import { snapshotContainsSnapshot } from "../../body-update-coverage";
import { encodeDocStateVectorBase64 } from "../../dirty-watermark";
import { createRendererRuntimeEnvironment } from "../../runtime-environment";

const artifactId = "held-first-write";
const bodyName = artifactBodyFragmentName(artifactId);
const history = "destination";
const noWrite = new Uint8Array();

function paragraph(value: string): Y.XmlElement {
  const node = new Y.XmlElement("paragraph");
  node.insert(0, [new Y.XmlText(value)]);
  return node;
}

function replica(
  client: number,
  seed: Uint8Array | readonly string[] | null,
): Y.Doc {
  const doc = new Y.Doc({ guid: history });
  doc.clientID = client;
  onTestFinished(() => doc.destroy());
  if (seed instanceof Uint8Array) Y.applyUpdate(doc, seed);
  else
    doc
      .getXmlFragment(bodyName)
      .insert(0, (seed ?? ["base", "peer"]).map(paragraph));
  return doc;
}

function leaf(doc: Y.Doc, index: number): Y.XmlText {
  const p = doc.getXmlFragment(bodyName).get(index);
  if (!(p instanceof Y.XmlElement)) throw new Error("expected paragraph");
  const text = p.get(0);
  if (!(text instanceof Y.XmlText)) throw new Error("expected text");
  return text;
}

function ids(doc: Y.Doc): Y.ID[] {
  return doc
    .getXmlFragment(bodyName)
    .toArray()
    .map((p) => {
      const id = Y.createRelativePositionFromTypeIndex(p, 0, -1).type;
      if (id === null) throw new Error("expected paragraph identity");
      return id;
    });
}

function changes(doc: Y.Doc, write: () => void): Uint8Array {
  const before = Y.encodeStateVector(doc);
  write();
  return Y.encodeStateAsUpdate(doc, before);
}

function authored(edit: "append" | "delete") {
  const doc = replica(101, null);
  const base = Y.encodeStateAsUpdate(doc);
  const raw = changes(doc, () => {
    const text = leaf(doc, 0);
    if (edit === "append") text.insert(4, " key");
    else text.delete(1, 2);
  });
  const source = {
    ...captureRendererBodyCut(
      "source",
      1,
      { previous: null, update: base },
      raw,
    ),
    cutId: "cut-one",
    sourceAttachment: "source-attachment",
  };
  const cut: RendererBodyCutRef = {
    artifactId,
    cutId: source.cutId,
    binding: "source-binding",
    sequence: 1,
    attachment: source.sourceAttachment,
    capture: () => source,
    state: () => "recoverable",
    isOwed: () => true,
    workerAttachment: () => null,
    retire: () => {},
  };
  const evidence = authoredBodyCut(
    { artifactId, cutId: source.cutId, source, rendererCuts: [cut] },
    cut.binding,
  );
  if (evidence === undefined)
    throw new Error("expected original renderer custody");
  return {
    source,
    authored: evidence,
    cut,
    raw,
    base,
    doc,
    work: new OwedBodyWork(),
  };
}

function named(
  doc: Y.Doc,
  source: OwedSource,
  attachment: string,
  options: {
    readonly previous: StagedBodySettlement | null;
    readonly work: OwedBodyWork;
    readonly docGuid?: string;
  },
) {
  const result = stageBodyObligation({
    key: artifactId,
    target: {
      docGuid: options.docGuid ?? history,
      attachment,
      hold: attachment,
    },
    fresh: doc,
    sources: [source],
    edits: [],
    previous: options.previous,
    work: options.work,
    records: new Map([[source.sourceDocGuid, [Y.emptySnapshot]]]),
  });
  if (result === null) throw new Error("expected a named settlement");
  return result;
}

function requireWrite(bytes: Uint8Array | null): Uint8Array {
  if (bytes === null || bytes.byteLength === 0)
    throw new Error("expected carry bytes");
  return bytes;
}

function clockRanges(update: Uint8Array) {
  return Y.decodeUpdate(update).structs.map(({ id, length }) => [
    id.client,
    id.clock,
    length,
  ]);
}

function deleteRanges(update: Uint8Array) {
  return [...Y.decodeUpdate(update).ds.clients].map(([client, items]) => [
    client,
    items.map(({ clock, len }) => [clock, len]),
  ]);
}

function deliveredInBothOrders(
  seed: Uint8Array,
  first: Uint8Array,
  retry: Uint8Array | null,
) {
  return [
    [first, retry],
    [retry, first],
  ].map((order, index) => {
    const hosted = replica(880 + index, seed);
    for (const bytes of order)
      if (bytes !== null && bytes.byteLength > 0) Y.applyUpdate(hosted, bytes);
    expect(hosted.store.pendingStructs).toBeNull();
    expect(hosted.store.pendingDs).toBeNull();
    return hosted;
  });
}

it("retains an authority-proved carry across a cancelled prepare and recapture", () => {
  const { source, work } = authored("append");
  const authority = replica(201, source.localUpdate);
  const stage = (capture: typeof source, client: number) =>
    stageBodyCarries(
      artifactId,
      {
        candidate: replica(client, Y.encodeStateAsUpdate(authority)),
        authority: Y.snapshot(authority),
        attempt: new BodyCarryAttempt(),
      },
      [{ source: capture, work, sourceBinding: "source-binding" }],
    );

  const first = stage(source, 301);
  expect(first.placedCarries).toHaveLength(1);
  expect(first.update).toBeNull();

  // Abandon the prepare and recapture the same edit with a new upstream basis.
  const workerBase = replica(401, source.baseUpdate);
  leaf(workerBase, 1).insert(4, " upstream");
  const workerLocal = replica(402, Y.encodeStateAsUpdate(workerBase));
  Y.applyUpdate(workerLocal, source.localUpdate);
  leaf(authority, 1).insert(4, " downstream");
  const retry = stage(
    {
      ...source,
      baseUpdate: Y.encodeStateAsUpdate(workerBase),
      localUpdate: Y.encodeStateAsUpdate(workerLocal),
    },
    302,
  );
  expect(retry.placedCarries).toHaveLength(1);
  expect(retry.update).toBeNull();
});

it("keeps an offered write when a lost answer is retried against a changed same-GUID seed", () => {
  const placement = authored("append");
  const authority = replica(201, null);
  function stage(client: number, attempt: BodyCarryAttempt) {
    return stageBodyCarries(
      artifactId,
      {
        candidate: replica(client, Y.encodeStateAsUpdate(authority)),
        authority: Y.snapshot(authority),
        attempt,
      },
      [placement],
    );
  }
  const first = new BodyCarryAttempt();
  const bytes = requireWrite(stage(301, first).update);
  first.offered();

  leaf(authority, 0).insert(1, "peer");
  expect(stage(302, new BodyCarryAttempt()).update).toEqual(bytes);

  Y.applyUpdate(authority, bytes);
  const proved = stage(303, new BodyCarryAttempt());
  expect(proved.placedCarries).toEqual([placement]);
  expect(proved.update).toBeNull();
});

it.each(["named-regrant", "named-restart", "held-after-named"] as const)(
  "submits one operation through %s even if W1 reaches authority first or last",
  (site) => {
    const placement = authored("append");
    const basis = replica(201, null);
    const originalIds = ids(basis);
    const seed = Y.encodeStateAsUpdate(basis);
    const first = named(replica(301, seed), placement.source, "old-hold", {
      previous: null,
      work: placement.work,
    });
    const w1 = requireWrite(first.update);

    const advanced = replica(401, seed);
    leaf(advanced, 1).insert(4, " changed");
    const advancedSeed = Y.encodeStateAsUpdate(advanced);
    const next = replica(302, advancedSeed);
    const w2 =
      site === "held-after-named"
        ? stageBodyCarries(artifactId, next, [placement]).update
        : named(next, placement.source, "new-hold", {
            previous: site === "named-regrant" ? first : null,
            work: placement.work,
          }).update;

    const outcomes = deliveredInBothOrders(advancedSeed, w1, w2).map((doc) => ({
      text: [leaf(doc, 0).toJSON(), leaf(doc, 1).toJSON()],
      ids: ids(doc),
    }));
    expect(outcomes).toEqual(
      [0, 1].map(() => ({
        text: ["base key", "peer changed"],
        ids: originalIds,
      })),
    );
    expect(requireWrite(w2)).toEqual(w1);
  },
);

it.each(["saved-w1", "peer-lookalike"] as const)(
  "uses exact W1 clock coverage at held placement (%s)",
  (seedKind) => {
    const placement = authored("append");
    const basis = replica(201, null);
    const seed = Y.encodeStateAsUpdate(basis);
    const w1 = requireWrite(
      named(replica(301, seed), placement.source, "old-hold", {
        previous: null,
        work: placement.work,
      }).update,
    );

    const authority = replica(401, seed);
    if (seedKind === "saved-w1") Y.applyUpdate(authority, w1);
    else leaf(authority, 0).insert(4, " key");
    expect(leaf(authority, 0).toJSON()).toBe("base key");
    const retained = Y.encodeStateAsUpdate(authority);
    const retry = stageBodyCarries(artifactId, replica(302, retained), [
      placement,
    ]);
    if (seedKind === "saved-w1") {
      expect(retry.update).toBeNull();
      expect(retry.placedCarries).toEqual([placement]);
    } else {
      expect(clockRanges(requireWrite(retry.update))).toEqual(clockRanges(w1));
    }
    const expected = seedKind === "saved-w1" ? "base key" : "base key key";
    for (const hosted of deliveredInBothOrders(retained, w1, retry.update)) {
      expect(leaf(hosted, 0).toJSON()).toBe(expected);
      expect(ids(hosted)).toEqual(ids(basis));
    }
  },
);

it.each(["saved-delete", "equal-vector-without-delete"] as const)(
  "requires actual delete ranges to credit an otherwise clock-equal seed (%s)",
  (seedKind) => {
    const placement = authored("delete");
    const basis = replica(201, null);
    const seed = Y.encodeStateAsUpdate(basis);
    const w1 = requireWrite(
      named(replica(301, seed), placement.source, "old-hold", {
        previous: null,
        work: placement.work,
      }).update,
    );
    expect(clockRanges(w1)).toEqual([]);
    expect(deleteRanges(w1)).toEqual([[201, [[3, 2]]]]);

    const authority = replica(401, seed);
    if (seedKind === "saved-delete") Y.applyUpdate(authority, w1);
    expect(Y.encodeStateVector(authority)).toEqual(Y.encodeStateVector(basis));
    const bytes = Y.encodeStateAsUpdate(authority);
    const retry = stageBodyCarries(artifactId, replica(302, bytes), [
      placement,
    ]);
    if (seedKind === "saved-delete") {
      expect(retry.update).toBeNull();
      expect(retry.placedCarries).toEqual([placement]);
    } else {
      expect(deleteRanges(requireWrite(retry.update))).toEqual(
        deleteRanges(w1),
      );
    }
    for (const hosted of deliveredInBothOrders(bytes, w1, retry.update)) {
      expect(leaf(hosted, 0).toJSON()).toBe("be");
      expect(ids(hosted)).toEqual(ids(basis));
    }
  },
);

it.each(["native", "native-regrant", "independent"] as const)(
  "admits an edit against the %s history with the correct Yjs contributors",
  (historyKind) => {
    const original = authored("append");
    const target =
      historyKind === "independent"
        ? replica(201, null)
        : replica(201, original.base);
    const seed = Y.encodeStateAsUpdate(target);
    const fresh = replica(302, seed);
    if (historyKind !== "independent")
      fresh.guid = original.source.sourceDocGuid;
    const staged =
      historyKind !== "native"
        ? named(fresh, original.source, "new-attachment", {
            previous: null,
            work: original.work,
            ...(historyKind === "native-regrant"
              ? { docGuid: original.source.sourceDocGuid }
              : {}),
          })
        : stageBodyObligation({
            key: artifactId,
            fresh,
            work: original.work,
            target: {
              docGuid: original.source.sourceDocGuid,
              attachment: original.cut.attachment,
              hold: "new-hold",
            },
            sources: [],
            edits: [
              {
                source: {
                  docGuid: original.source.sourceDocGuid,
                  attachment: original.cut.attachment,
                },
                sequence: 1,
                update: original.raw,
              },
            ],
            previous: null,
          });
    const update = requireWrite(staged?.update ?? noWrite);
    const peer = replica(401, seed);
    const independentWrite = changes(peer, () =>
      leaf(peer, 1).insert(4, " changed"),
    );
    for (const hosted of deliveredInBothOrders(
      seed,
      update,
      independentWrite,
    )) {
      expect([leaf(hosted, 0).toJSON(), leaf(hosted, 1).toJSON()]).toEqual([
        "base key",
        "peer changed",
      ]);
      expect(ids(hosted)).toEqual(ids(target));
    }
    if (historyKind !== "independent")
      expect(clockRanges(update)).toEqual(clockRanges(original.raw));
    else
      expect(clockRanges(update).every(([client]) => client !== 101)).toBe(
        true,
      );
  },
);

it.each(["saved-prefix", "delayed-prefix"] as const)(
  "replays only the new suffix when a worker manifest regroups an authored prefix (%s)",
  (arrival) => {
    const placement = authored("append");
    const basis = replica(201, null);
    const seed = Y.encodeStateAsUpdate(basis);
    const w1 = requireWrite(
      named(replica(301, seed), placement.source, "old-hold", {
        previous: null,
        work: placement.work,
      }).update,
    );
    const authority = replica(401, seed);
    if (arrival === "saved-prefix") Y.applyUpdate(authority, w1);
    const authoritySeed = Y.encodeStateAsUpdate(authority);

    const tail = changes(placement.doc, () =>
      leaf(placement.doc, 0).insert(8, " tail"),
    );
    const extended: OwedSource = {
      ...captureRendererBodyCut(
        placement.source.sourceDocGuid,
        2,
        { previous: null, update: placement.base },
        Y.mergeUpdates([placement.raw, tail]),
      ),
      cutId: "rotated-worker-aggregate",
      sourceAttachment: placement.cut.attachment,
    };
    const aggregate = { source: extended, work: placement.work };
    const staged = stageBodyCarries(artifactId, replica(302, authoritySeed), [
      aggregate,
    ]);
    expect(staged.placedCarries).toEqual([aggregate]);
    const retry = requireWrite(staged.update);
    for (const hosted of deliveredInBothOrders(authoritySeed, w1, retry)) {
      expect(leaf(hosted, 0).toJSON()).toBe("base key tail");
      expect(ids(hosted)).toEqual(ids(basis));
    }
    const prefixStructs = clockRanges(w1);
    expect(
      clockRanges(retry).filter(([client]) =>
        prefixStructs.some(([prefixClient]) => client === prefixClient),
      ),
    ).toEqual(arrival === "saved-prefix" ? [] : prefixStructs);
  },
);

it("does not revive a target paragraph deleted while its first write was in flight", () => {
  const placement = authored("append");
  const basis = replica(201, null);
  const seed = Y.encodeStateAsUpdate(basis);
  const w1 = requireWrite(
    named(replica(301, seed), placement.source, "old-hold", {
      previous: null,
      work: placement.work,
    }).update,
  );
  const peer = replica(401, seed);
  peer.getXmlFragment(bodyName).delete(0, 1);
  const peerSeed = Y.encodeStateAsUpdate(peer);
  const staged = stageBodyCarries(artifactId, replica(302, peerSeed), [
    placement,
  ]);
  expect(requireWrite(staged.update)).toEqual(w1);
  for (const hosted of deliveredInBothOrders(peerSeed, w1, staged.update)) {
    expect(hosted.getXmlFragment(bodyName).toJSON()).toBe(
      "<paragraph>peer</paragraph>",
    );
    expect(ids(hosted)).toEqual(ids(basis).slice(1));
    const deletes = deleteRanges(Y.encodeStateAsUpdate(hosted));
    expect(deletes).toContainEqual([201, [[0, 6]]]);
    for (const [client, clock, length] of clockRanges(w1))
      expect(deletes).toContainEqual([client, [[clock, length]]]);
  }
});

it.each(["saved-suffix", "delayed-suffix"] as const)(
  "retains the earlier gap when a regrouped source includes an already offered suffix (%s)",
  (arrival) => {
    const original = authored("append");
    const middle = Y.encodeStateAsUpdate(original.doc);
    const tail = changes(original.doc, () =>
      leaf(original.doc, 1).insert(4, " suffix"),
    );
    const suffix: OwedSource = {
      ...captureRendererBodyCut(
        original.source.sourceDocGuid,
        2,
        { previous: null, update: middle },
        tail,
      ),
      cutId: "suffix-cut",
      sourceAttachment: original.cut.attachment,
    };
    const authority = replica(201, null);
    const seed = Y.encodeStateAsUpdate(authority);
    const first = named(replica(301, seed), suffix, "old-hold", {
      previous: null,
      work: original.work,
    });
    const w1 = requireWrite(first.update);
    if (arrival === "saved-suffix") Y.applyUpdate(authority, w1);
    const actualSeed = Y.encodeStateAsUpdate(authority);

    const regrouped = {
      source: { ...suffix, cutId: "regrouped", baseUpdate: original.base },
      work: original.work,
    };
    const next = stageBodyCarries(artifactId, replica(302, actualSeed), [
      regrouped,
    ]);
    const retry = next.update;
    const outcomes = deliveredInBothOrders(actualSeed, w1, retry).map(
      (hosted) => ({
        text: [leaf(hosted, 0).toJSON(), leaf(hosted, 1).toJSON()],
        ids: ids(hosted),
      }),
    );
    const expected = { text: ["base key", "peer suffix"], ids: ids(authority) };
    expect(outcomes).toEqual([expected, expected]);
    expect(next.placedCarries).toEqual([regrouped]);
    expect(clockRanges(requireWrite(retry))).not.toEqual(clockRanges(w1));
  },
);

it("translates an independently authored paragraph when only an untouched anchor shares history", () => {
  const anchor = Y.encodeStateAsUpdate(replica(211, ["anchor"]));
  const author = replica(212, anchor);
  author.getXmlFragment(bodyName).insert(0, [paragraph("base")]);
  const base = Y.encodeStateAsUpdate(author);
  const delta = changes(author, () => leaf(author, 0).insert(4, " key"));
  const source: OwedSource = {
    ...captureRendererBodyCut(
      "source",
      1,
      { previous: null, update: base },
      delta,
    ),
    cutId: "edited-independent-paragraph",
  };
  const authority = replica(213, anchor);
  authority.getXmlFragment(bodyName).insert(0, [paragraph("base")]);
  const expectedIds = ids(authority);
  expect(ids(author)[1]).toEqual(expectedIds[1]);
  expect(ids(author)[0]).not.toEqual(expectedIds[0]);
  const seed = Y.encodeStateAsUpdate(authority);
  const peer = replica(401, seed);
  const peerWrite = changes(peer, () => leaf(peer, 1).insert(6, " changed"));
  const placement = { source, work: new OwedBodyWork() };
  const staged = stageBodyCarries(artifactId, replica(302, seed), [placement]);
  expect(staged.unplacedCarries).toEqual([]);
  const update = requireWrite(staged.update);
  expect(clockRanges(update).every(([client]) => client !== 212)).toBe(true);
  for (const hosted of deliveredInBothOrders(seed, update, peerWrite)) {
    expect([leaf(hosted, 0).toJSON(), leaf(hosted, 1).toJSON()]).toEqual([
      "base key",
      "anchor changed",
    ]);
    expect(ids(hosted)).toEqual(expectedIds);
  }
});

it.each(["partial-overlap", "zero-overlap"] as const)(
  "places a carry before a previously offered write’s missing parent arrives (%s)",
  (overlap) => {
    const original = authored("append");
    const middle = Y.encodeStateAsUpdate(original.doc);
    const tail = changes(original.doc, () =>
      leaf(original.doc, 1).insert(4, " suffix"),
    );
    const suffix: OwedSource = {
      ...captureRendererBodyCut(
        original.source.sourceDocGuid,
        2,
        { previous: null, update: middle },
        tail,
      ),
      cutId: "suffix-cut",
      sourceAttachment: original.cut.attachment,
    };
    const host = replica(221, ["base"]);
    const partial = overlap === "partial-overlap";
    const candidate = replica(
      302,
      partial ? Y.encodeStateAsUpdate(host) : ["unrelated"],
    );
    expect(candidate.guid).toBe(host.guid);
    const lagging = Y.encodeStateAsUpdate(candidate);
    const before = Y.encodeStateVector(candidate);
    host.getXmlFragment(bodyName).push([paragraph("peer")]);
    const missing = Y.encodeStateAsUpdate(host, before);
    const advancedSeed = Y.encodeStateAsUpdate(host);
    const first = named(replica(301, advancedSeed), suffix, "old-hold", {
      previous: null,
      work: original.work,
    });
    const w1 = requireWrite(first.update);
    const waitingOnParent = replica(510, lagging);
    Y.applyUpdate(waitingOnParent, w1);
    expect(waitingOnParent.store.pendingStructs).not.toBeNull();
    expect(waitingOnParent.store.pendingDs).toBeNull();
    Y.applyUpdate(waitingOnParent, missing);
    expect(waitingOnParent.store.pendingStructs).toBeNull();

    const placement = { source: suffix, work: original.work };
    const staged = stageBodyCarries(artifactId, candidate, [placement]);
    expect(staged).toMatchObject({
      placedCarries: [placement],
      unplacedCarries: [],
    });
    const retry = requireWrite(staged.update);
    expect(candidate.store.pendingStructs).toBeNull();
    expect(candidate.store.pendingDs).toBeNull();
    expect(Y.encodeStateAsUpdate(candidate)).not.toEqual(lagging);

    const want = partial
      ? ["base", "peer suffix"]
      : ["unrelated", "peer suffix"];
    const texts = candidate
      .getXmlFragment(bodyName)
      .toArray()
      .map((_, index) => leaf(candidate, index).toJSON());
    expect(texts).toEqual(want);
    expect(clockRanges(retry).every(([client]) => client !== 101)).toBe(true);
    expect(Y.decodeUpdate(retry).ds.clients.has(101)).toBe(false);
  },
);

it.each(["old-first", "old-last"] as const)(
  "reuses the shared middle operation in partially overlapping source intervals (%s)",
  (order) => {
    const sourceGuid = "overlap-source";
    const sourceAttachment = "overlap-attachment";
    const sourceDoc = replica(101, ["alpha", "bravo", "charlie"]);
    const s0 = Y.encodeStateAsUpdate(sourceDoc);
    const head = changes(sourceDoc, () =>
      leaf(sourceDoc, 0).insert(5, " head"),
    );
    const s1 = Y.encodeStateAsUpdate(sourceDoc);
    const middle = changes(sourceDoc, () =>
      leaf(sourceDoc, 1).insert(5, " middle"),
    );
    const tail = changes(sourceDoc, () =>
      leaf(sourceDoc, 2).insert(7, " tail"),
    );

    const later: OwedSource = {
      ...captureRendererBodyCut(
        sourceGuid,
        3,
        { previous: null, update: s1 },
        Y.mergeUpdates([middle, tail]),
      ),
      cutId: "later-interval",
      sourceAttachment,
    };
    const earlier: OwedSource = {
      ...captureRendererBodyCut(
        sourceGuid,
        2,
        { previous: null, update: s0 },
        Y.mergeUpdates([head, middle]),
      ),
      cutId: "earlier-interval",
      sourceAttachment,
    };
    const authority = replica(201, ["alpha", "bravo", "charlie"]);
    const seed = Y.encodeStateAsUpdate(authority);
    const originalIds = ids(authority);
    const work = new OwedBodyWork();
    const w1 = requireWrite(
      named(replica(301, seed), later, "old-hold", { previous: null, work })
        .update,
    );
    const placement = { source: earlier, work };
    const staged = stageBodyCarries(artifactId, replica(302, seed), [
      placement,
    ]);
    expect(staged.placedCarries).toEqual([placement]);
    const w2 = requireWrite(staged.update);

    for (const bytes of order === "old-first" ? [w1, w2] : [w2, w1])
      Y.applyUpdate(authority, bytes);
    expect(authority.store.pendingStructs).toBeNull();
    expect(authority.store.pendingDs).toBeNull();
    expect(ids(authority)).toEqual(originalIds);
    expect([0, 1, 2].map((index) => leaf(authority, index).toJSON())).toEqual([
      "alpha head",
      "bravo middle",
      "charlie tail",
    ]);
    expect(
      clockRanges(w2).some(([client]) =>
        clockRanges(w1).some(([oldClient]) => client === oldClient),
      ),
    ).toBe(true);
  },
);

function transactionUpdate(doc: Y.Doc, write: () => void): Uint8Array {
  const frames: Uint8Array[] = [];
  const observe = (bytes: Uint8Array) => frames.push(bytes);
  doc.on("update", observe);
  try {
    write();
  } finally {
    doc.off("update", observe);
  }
  if (frames.length !== 1)
    throw new Error("expected the one frame produced by the transaction");
  return frames[0];
}

it("reuses the authored key across incomparable real worker and renderer captures", () => {
  const binding = "same-binding";
  const tier = createArtifactBodyTier({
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
  const seed = replica(101, ["alpha", "bravo", "charlie"]);
  const bytes = Y.encodeStateAsUpdate(seed);
  tier.applySnapshot({
    artifactRoomId: artifactId,
    docGuid: "source",
    snapshotBytes: bytes,
    hostStateVectorBase64: encodeDocStateVectorBase64(seed),
    seed: "full",
  });
  const attachment = tier.statedAttachment(artifactId);
  if (attachment === null) throw new Error("expected a real tier attachment");
  tier.noteOfferedAttachment(artifactId, attachment);
  const author = replica(102, bytes);
  const peer = replica(103, bytes);
  const deletion = transactionUpdate(author, () =>
    author.getXmlFragment(bodyName).delete(0, 1),
  );
  const admit = (
    update: Uint8Array,
    localSequence: number,
    currentAttachment: string,
  ) =>
    tier.admitLocalEdit(artifactId, {
      docGuid: "source",
      attachment: currentAttachment,
      update,
      localSequence,
      binding,
      rendererOwned: true,
    });
  expect(admit(deletion, 1, "superseded")).toBe("refused");

  const peerUpdate = transactionUpdate(peer, () =>
    leaf(peer, 1).insert(5, " peer"),
  );
  tier.applyUpdate(
    artifactId,
    peerUpdate,
    encodeDocStateVectorBase64(peer),
    "source",
  );
  const beforeKey = Y.encodeStateAsUpdate(author);
  // Encoding against a vector would include the earlier deletion and spoil
  // the distinction between what only the renderer and only the worker saw.
  const key = transactionUpdate(author, () =>
    leaf(author, 1).insert(7, " key"),
  );
  expect(admit(key, 2, attachment)).toBe("worker-owned");

  const cut = (
    sequence: number,
    base: Uint8Array,
    raw: Uint8Array,
  ): RendererBodyCutRef => ({
    artifactId,
    binding,
    attachment,
    cutId: `cut-${String(sequence)}`,
    sequence,
    isOwed: () => true,
    state: () => "recoverable",
    workerAttachment: () => null,
    retire: () => {},
    capture: () =>
      captureRendererBodyCut(
        "source",
        sequence,
        { previous: null, update: base },
        raw,
      ),
  });
  const keyCut = cut(2, beforeKey, key);
  const cuts = [cut(1, bytes, deletion), keyCut];
  const manifest = tier.readCarryManifest({ artifactId });
  expect(manifest.bodies).toEqual([]);
  expect(manifest.admittedCuts).toEqual([
    { artifactId, binding, sequences: [2] },
  ]);
  const withWorker = combineBodyCutCaptures(manifest, cuts);
  const rendererOnly = combineBodyCutCaptures(
    { bodies: [], complete: false, bodyComplete: true },
    cuts,
  );
  expect(withWorker.bodies.map((body) => body.cutId)).toEqual(
    cuts.map((item) => item.cutId),
  );
  const worker = tier.peek(artifactId);
  const rendererKey = keyCut.capture();
  if (worker === null || rendererKey === null)
    throw new Error("expected both endpoints of the authored key");
  const a = Y.snapshot(worker.doc);
  const b = completeSnapshot(rendererKey.localUpdate);
  if (b === null)
    throw new Error("expected both endpoints to decode completely");
  expect([
    snapshotContainsSnapshot(a, b),
    snapshotContainsSnapshot(b, a),
  ]).toEqual([false, false]);

  const authority = replica(201, ["alpha", "bravo", "charlie"]);
  const target = Y.encodeStateAsUpdate(authority);
  const work = new OwedBodyWork();
  const offer = (capture: typeof withWorker, client: number) =>
    stageBodyCarries(
      artifactId,
      replica(client, target),
      capture.bodies.map((body) => ({
        ...body,
        work,
        sourceBinding: binding,
      })),
    );
  const first = offer(withWorker, 301);
  const retry = offer(rendererOnly, 302);
  expect([first.unplacedCarries, retry.unplacedCarries]).toEqual([[], []]);
  for (const hosted of deliveredInBothOrders(
    target,
    requireWrite(first.update),
    retry.update,
  )) {
    expect(
      hosted
        .getXmlFragment(bodyName)
        .toArray()
        .map((_, index) => leaf(hosted, index).toJSON()),
    ).toEqual(["bravo", "charlie key"]);
    expect(ids(hosted)).toEqual(ids(authority).slice(1));
  }
});

it("reuses an overlapping source edit when the offered intervals carry independent ambient histories", () => {
  const origin = replica(101, ["alpha", "bravo", "charlie", "ambient"]);
  const initial = Y.encodeStateAsUpdate(origin);
  const ambientA = replica(111, initial);
  const ambientB = replica(112, initial);
  const ambientOld = transactionUpdate(ambientA, () =>
    leaf(ambientA, 3).insert(7, " old peer"),
  );
  const ambientNew = transactionUpdate(ambientB, () =>
    leaf(ambientB, 3).insert(7, " new peer"),
  );
  const head = transactionUpdate(origin, () =>
    leaf(origin, 0).insert(5, " head"),
  );
  const afterHead = Y.encodeStateAsUpdate(origin);
  const middle = transactionUpdate(origin, () =>
    leaf(origin, 1).insert(5, " middle"),
  );
  const tail = transactionUpdate(origin, () =>
    leaf(origin, 2).insert(7, " tail"),
  );
  const work = new OwedBodyWork();
  const attachment = "source-attachment";
  const binding = "source-binding";
  const later: OwedSource = {
    ...captureRendererBodyCut(
      "source",
      3,
      {
        previous: null,
        update: Y.mergeUpdates([afterHead, ambientOld]),
      },
      Y.mergeUpdates([middle, tail]),
    ),
    cutId: "later-with-old-peer",
    sourceAttachment: attachment,
  };
  const earlier: OwedSource = {
    ...captureRendererBodyCut(
      "source",
      2,
      {
        previous: null,
        update: Y.mergeUpdates([initial, ambientNew]),
      },
      Y.mergeUpdates([head, middle]),
    ),
    cutId: "earlier-with-new-peer",
    sourceAttachment: attachment,
  };
  const firstEndpoint = completeSnapshot(later.localUpdate);
  const secondEndpoint = completeSnapshot(earlier.localUpdate);
  if (firstEndpoint === null || secondEndpoint === null)
    throw new Error(
      "expected complete endpoints with independent peer context",
    );
  expect([
    snapshotContainsSnapshot(firstEndpoint, secondEndpoint),
    snapshotContainsSnapshot(secondEndpoint, firstEndpoint),
  ]).toEqual([false, false]);

  const authority = replica(201, ["alpha", "bravo", "charlie", "ambient"]);
  const seed = Y.encodeStateAsUpdate(authority);
  const stage = (source: OwedSource, client: number) =>
    stageBodyCarries(artifactId, replica(client, seed), [
      { source, work, sourceBinding: binding },
    ]);
  const first = stage(later, 301);
  const retry = stage(earlier, 302);
  expect([first.unplacedCarries, retry.unplacedCarries]).toEqual([[], []]);
  for (const hosted of deliveredInBothOrders(
    seed,
    requireWrite(first.update),
    retry.update,
  )) {
    expect([0, 1, 2, 3].map((index) => leaf(hosted, index).toJSON())).toEqual([
      "alpha head",
      "bravo middle",
      "charlie tail",
      "ambient",
    ]);
    expect(ids(hosted)).toEqual(ids(authority));
  }
});
it("resends a missing native prefix when a retry still contains the cut's basis", () => {
  const author = replica(101, ["base"]);
  const base = Y.encodeStateAsUpdate(author);
  leaf(author, 0).insert(4, " first");
  const prefix = Y.encodeStateAsUpdate(author);
  leaf(author, 0).insert(10, " second");
  const source = {
    sourceDocGuid: history,
    includedLocalSequence: 2,
    baseUpdate: base,
    localUpdate: Y.encodeStateAsUpdate(author),
  };
  const placement = { source, work: new OwedBodyWork() };
  const first = stageBodyCarries(artifactId, replica(201, prefix), [placement]);
  const firstWrite = requireWrite(first.update);
  const retry = stageBodyCarries(artifactId, replica(202, base), [placement]);
  expect(retry.unplacedCarries).toEqual([]);
  const retryWrite = requireWrite(retry.update);
  const host = replica(203, base);
  Y.applyUpdate(host, retryWrite);
  expect(host.store.pendingStructs).toBeNull();
  expect(host.store.pendingDs).toBeNull();
  expect(leaf(host, 0).toJSON()).toBe("base first second");
  const final = Y.snapshot(author);
  expect(Y.equalSnapshots(Y.snapshot(host), final)).toBe(true);
  Y.applyUpdate(host, firstWrite);
  expect(Y.equalSnapshots(Y.snapshot(host), final)).toBe(true);
});

it.each(["shared", "independent"] as const)(
  "reoffers the middle cut of a sequence placed on %s history",
  (historyKind) => {
    const { base, cut, work } = authored("append");
    const author = replica(301, base);
    const peer = replica(
      201,
      historyKind === "shared" ? base : ["base", "peer"],
    );
    // A rebuilt authority can retain a deletion independent of every held cut.
    if (historyKind === "independent") {
      leaf(peer, 1).insert(0, "?");
      leaf(peer, 1).delete(0, 1);
    }
    const peerBase = Y.encodeStateAsUpdate(peer);
    leaf(peer, 1).insert(0, "remote ");
    const seed = Y.encodeStateAsUpdate(peer);
    const reader = new AcknowledgedBodyCutReader();
    onTestFinished(() => reader.destroy());
    const cuts = [" A", " B", " C"].map((word, index) => {
      const sequence = index + 1;
      const basis = { previous: null, update: Y.encodeStateAsUpdate(author) };
      const text = leaf(author, 0);
      const update = transactionUpdate(author, () =>
        text.insert(text.length, word),
      );
      const source = reader.capture(history, sequence, basis, update);
      return {
        work,
        sourceBinding: cut.binding,
        source,
        authored: {
          ...cut,
          cutId: String(sequence),
          sequence,
          capture: () => source,
        },
      };
    });
    const attempt = new BodyCarryAttempt();
    const first = stageBodyCarries(
      artifactId,
      {
        candidate: replica(401, seed),
        authority: Y.snapshot(peer),
        attempt,
      },
      cuts,
    );
    expect(first.placedCarries).toEqual(cuts);
    const wire = requireWrite(first.update);
    if (historyKind === "independent") {
      expect(Y.decodeUpdate(seed).ds.clients.has(201)).toBe(true);
      expect(Y.decodeUpdate(wire).ds.clients.has(201)).toBe(false);
    }
    Y.applyUpdate(peer, wire);
    expect(leaf(peer, 0).toJSON()).toBe("base A B C");
    attempt.offered();

    // Native history can be reused on an older authority. Translated writes
    // require the destination that admitted them or proof of that placement.
    const partial = replica(502, seed);
    const prefix = stageBodyCarries(artifactId, replica(602, seed), [cuts[0]]);
    Y.applyUpdate(partial, requireWrite(prefix.update));
    const withA = Y.encodeStateAsUpdate(partial);
    for (const revision of historyKind === "shared"
      ? [seed, peerBase, withA]
      : [seed, withA]) {
      const receiver = replica(501, revision);
      const retry = stageBodyCarries(artifactId, replica(601, revision), [
        cuts[1],
      ]);
      expect(retry.placedCarries).toEqual([cuts[1]]);
      Y.applyUpdate(receiver, requireWrite(retry.update));
      expect(receiver.store.pendingStructs).toBeNull();
      expect(receiver.store.pendingDs).toBeNull();
      expect([leaf(receiver, 0).toJSON(), leaf(receiver, 1).toJSON()]).toEqual([
        "base A B",
        revision === peerBase ? "peer" : "remote peer",
      ]);
    }
  },
);

it.each(["named", "held"] as const)(
  "preserves native history of dependent cuts on a %s successor",
  (route) => {
    for (const count of [1, 2, 3, 5]) {
      for (const peerEdit of ["none", "insert", "delete"] as const) {
        const source = replica(101, ["base", "tail"]);
        const basis = Y.encodeStateAsUpdate(source);
        const authority = replica(201, basis);
        // The second cut sees a peer change to the other paragraph. Its basis
        // includes the first key, but the two cuts cannot collapse into one.
        const ambient = changes(authority, () =>
          leaf(authority, 1).insert(0, "other "),
        );
        const peer = leaf(authority, 0);
        if (peerEdit === "insert") peer.insert(1, "peer");
        if (peerEdit === "delete") peer.delete(1, 1);
        const seed = Y.encodeStateAsUpdate(authority);
        const native = replica(301, seed);
        const candidate = replica(401, seed);
        const edits = Array.from({ length: count }, (_, index) => {
          if (index === 1) Y.applyUpdate(source, ambient);
          const sequence = index + 1;
          const base = Y.encodeStateAsUpdate(source);
          const text = leaf(source, 0);
          const raw = transactionUpdate(source, () =>
            text.insert(text.length, String(sequence)),
          );
          Y.applyUpdate(native, raw);
          const cut: RendererBodyCutRef = {
            artifactId,
            binding: "binding",
            attachment: "old",
            cutId: String(sequence),
            sequence,
            capture: () =>
              captureRendererBodyCut(
                history,
                sequence,
                { previous: null, update: base },
                raw,
              ),
            state: () => "recoverable",
            isOwed: () => true,
            workerAttachment: () => null,
            retire: () => {},
          };
          return {
            source: { docGuid: history, attachment: cut.attachment },
            sequence,
            update: raw,
            cut,
          };
        });
        const work = new OwedBodyWork();
        const staged =
          route === "held"
            ? stageBodyCarries(
                artifactId,
                {
                  candidate,
                  authority: Y.snapshot(authority),
                  attempt: new BodyCarryAttempt(),
                },
                edits.map(({ cut }) => {
                  const captured = cut.capture();
                  if (!captured) throw new Error("expected renderer cut");
                  return { work, sourceBinding: cut.binding, source: captured };
                }),
              )
            : stageBodyObligation({
                key: artifactId,
                fresh: candidate,
                work,
                sources: [],
                edits,
                target: {
                  docGuid: history,
                  attachment: "fresh",
                  hold: "fresh-hold",
                },
                previous: null,
              });
        Y.applyUpdate(authority, requireWrite(staged?.update ?? noWrite));
        for (const doc of [candidate, authority]) {
          expect(doc.getXmlFragment(bodyName).toJSON()).toBe(
            native.getXmlFragment(bodyName).toJSON(),
          );
          expect(Y.equalSnapshots(Y.snapshot(doc), Y.snapshot(native))).toBe(
            true,
          );
        }
      }
    }
  },
);
