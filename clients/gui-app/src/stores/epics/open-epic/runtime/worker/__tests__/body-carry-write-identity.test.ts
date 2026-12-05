import { expect, it, onTestFinished } from "vitest";
import * as Y from "yjs";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import type { OwedSource } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import {
  authoredBodyCut,
  captureRendererBodyCut,
  type RendererBodyCutRef,
} from "../renderer-body-cut";
import { stageBodyObligation } from "../stage-artifact-body-replay";
import type { StagedBodySettlement } from "../named-body-obligations";
import { OwedBodyWork } from "../owed-body-work";
import { stageBodyCarries } from "../stage-body-carries";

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
  "waits for W1’s parent under the same GUID, then reoffers its exact bytes (%s)",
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

    const placement = { source: suffix, work: original.work };
    const staged = stageBodyCarries(artifactId, candidate, [placement]);
    expect(staged).toMatchObject({
      placedCarries: [],
      unplacedCarries: [placement],
      update: null,
    });
    expect(candidate.store.pendingStructs).toBeNull();
    expect(candidate.store.pendingDs).toBeNull();
    expect(Y.encodeStateAsUpdate(candidate)).toEqual(lagging);

    Y.applyUpdate(candidate, missing);
    const caughtUpSeed = Y.encodeStateAsUpdate(candidate);
    const paragraphs = ids(candidate);
    const caughtUp = stageBodyCarries(artifactId, candidate, [placement]);
    expect(caughtUp.update).toEqual(w1);
    expect(caughtUp.placedCarries).toEqual([placement]);

    const want = partial
      ? ["base", "peer suffix"]
      : ["base", "peer suffix", "unrelated"];
    for (const authority of deliveredInBothOrders(
      caughtUpSeed,
      w1,
      caughtUp.update,
    )) {
      expect(ids(authority)).toEqual(paragraphs);
      expect(
        paragraphs.map((_, index) => leaf(authority, index).toJSON()).sort(),
      ).toEqual(want);
    }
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
