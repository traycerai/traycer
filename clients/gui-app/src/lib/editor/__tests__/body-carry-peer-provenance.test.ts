import { EditorState, type Transaction } from "@tiptap/pm/state";
import { EditorView } from "@tiptap/pm/view";
import {
  initProseMirrorDoc,
  prosemirrorToYXmlFragment,
  ySyncPlugin,
  ySyncPluginKey,
} from "@tiptap/y-tiptap";
import { expect, it, onTestFinished } from "vitest";
import * as Y from "yjs";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import { artifactReplaySchema } from "@/stores/epics/open-epic/runtime/worker/artifact-replay-schema";
import {
  readMarkdownBodyProof,
  stageArtifactBodyReplay,
  stageBodyObligation,
} from "@/stores/epics/open-epic/runtime/worker/stage-artifact-body-replay";
import { OwedBodyWork } from "@/stores/epics/open-epic/runtime/worker/owed-body-work";
import { stageBodyCarries } from "@/stores/epics/open-epic/runtime/worker/stage-body-carries";

const artifactId = "peer-provenance";
const bodyName = artifactBodyFragmentName(artifactId);
const peerId = 703;

function root(
  clientId: number,
  blocks: readonly Y.XmlElement[],
): Y.XmlFragment {
  const doc = new Y.Doc();
  doc.clientID = clientId;
  onTestFinished(() => doc.destroy());
  const fragment = doc.getXmlFragment(bodyName);
  fragment.insert(0, [...blocks]);
  return fragment;
}

function documentOf(fragment: Y.XmlFragment): Y.Doc {
  if (fragment.doc === null) throw new Error("expected integrated fragment");
  return fragment.doc;
}

function element(
  name: string,
  children: (Y.XmlElement | Y.XmlText)[],
): Y.XmlElement {
  const node = new Y.XmlElement(name);
  node.insert(0, children);
  return node;
}

function paragraph(value: string): Y.XmlElement {
  return element("paragraph", [new Y.XmlText(value)]);
}

function blockAt(fragment: Y.XmlFragment, index: number): Y.XmlElement {
  const block = fragment.get(index);
  if (!(block instanceof Y.XmlElement)) throw new Error("expected block");
  return block;
}

function elementChild(parent: Y.XmlElement, index: number): Y.XmlElement {
  const child = parent.toArray()[index];
  if (!(child instanceof Y.XmlElement))
    throw new Error("expected nested paragraph");
  return child;
}

function leafAt(block: Y.XmlElement, index: number): Y.XmlText {
  const leaf = block.get(index);
  if (!(leaf instanceof Y.XmlText)) throw new Error("expected text");
  return leaf;
}

function itemId(node: Y.XmlElement | Y.XmlText): Y.ID {
  const id = Y.createRelativePositionFromTypeIndex(node, 0, -1).type;
  if (id === null) throw new Error("expected Yjs item identity");
  return id;
}

function snapshot(fragment: Y.XmlFragment): Uint8Array {
  return Y.encodeStateAsUpdate(documentOf(fragment));
}

function stage(
  seed: Y.XmlFragment,
  baseUpdate: Uint8Array,
  local: Y.XmlFragment,
  mode: "direct" | "held" | "named",
): Uint8Array {
  const source = {
    sourceDocGuid: "source",
    baseUpdate,
    localUpdate: snapshot(local),
    includedLocalSequence: 1,
  };
  const fresh = documentOf(seed);
  function stageUpdate() {
    if (mode === "direct") {
      const placed = stageArtifactBodyReplay(artifactId, fresh, source, []);
      return placed.kind === "placed" ? placed.update : null;
    }
    const work = new OwedBodyWork();
    if (mode === "held")
      return stageBodyCarries(artifactId, fresh, [{ source, work }]).update;
    return stageBodyObligation({
      key: artifactId,
      target: { docGuid: fresh.guid, attachment: "destination", hold: "grant" },
      work,
      fresh,
      sources: [{ ...source, cutId: "cut" }],
      edits: [],
      previous: null,
      records: new Map([["source", [Y.emptySnapshot]]]),
    })?.update;
  }
  const update = stageUpdate();
  if (update === null || update === undefined || update.length === 0)
    throw new Error("expected the production planner to stage a write");
  return update;
}

function peerInsert(
  seed: Uint8Array,
  edit: (fragment: Y.XmlFragment) => void,
): Uint8Array {
  const peer = root(peerId, []);
  const doc = documentOf(peer);
  Y.applyUpdate(doc, seed);
  const before = Y.encodeStateVector(doc);
  edit(peer);
  return Y.encodeStateAsUpdate(doc, before);
}

function applyInBothOrders(
  seed: Uint8Array,
  carry: Uint8Array,
  peer: Uint8Array,
): Y.XmlFragment[] {
  return [
    [carry, peer],
    [peer, carry],
  ].map((updates, index) => {
    const replica = root(704 + index, []);
    for (const update of [seed, ...updates])
      Y.applyUpdate(documentOf(replica), update);
    return replica;
  });
}

function deleted(update: Uint8Array, id: Y.ID): boolean {
  return (Y.decodeUpdate(update).ds.clients.get(id.client) ?? []).some(
    ({ clock, len }) => clock <= id.clock && id.clock < clock + len,
  );
}

function hardBreakParagraph(): Y.XmlElement {
  return element("paragraph", [
    new Y.XmlText("left"),
    element("hardBreak", []),
    new Y.XmlText("right"),
  ]);
}

type EditorEdit = (state: EditorState) => Transaction;

function editWithEditor(
  fragment: Y.XmlFragment,
  changes: readonly EditorEdit[],
): Uint8Array {
  const { doc, mapping } = initProseMirrorDoc(fragment, artifactReplaySchema);
  const host = document.createElement("div");
  const view = new EditorView(host, {
    state: EditorState.create({
      doc,
      plugins: [ySyncPlugin(fragment, { mapping })],
    }),
  });
  const ydoc = documentOf(fragment);
  const updates: Uint8Array[] = [];
  const capture = (update: Uint8Array, origin: unknown) => {
    if (origin === ySyncPluginKey) updates.push(update);
  };
  ydoc.on("update", capture);
  try {
    for (const edit of changes) view.dispatch(edit(view.state));
    expect(updates).toHaveLength(changes.length);
    return Y.mergeUpdates(updates);
  } finally {
    ydoc.off("update", capture);
    view.destroy();
  }
}

it("matches a live stock editor when removing a hard break concurrent with a peer insertion", () => {
  const local = root(701, [hardBreakParagraph()]);
  const base = snapshot(local);
  const seed = root(702, [hardBreakParagraph()]);
  const before = snapshot(seed);
  const originalBlock = itemId(blockAt(seed, 0));
  const originalRight = itemId(leafAt(blockAt(seed, 0), 2));
  const peer = peerInsert(before, (copy) =>
    leafAt(blockAt(copy, 0), 2).insert(1, "PEER"),
  );

  const control = root(706, []);
  Y.applyUpdate(documentOf(control), before);
  const stock = editWithEditor(control, [(state) => state.tr.delete(5, 6)]);
  editWithEditor(local, [(state) => state.tr.delete(5, 6)]);
  const carry = stage(seed, base, local, "direct");

  for (const update of [stock, carry]) {
    expect(deleted(update, originalRight)).toBe(true);
    for (const replica of applyInBothOrders(before, update, peer)) {
      expect(itemId(blockAt(replica, 0))).toEqual(originalBlock);
      expect(blockAt(replica, 0).toJSON()).toBe(
        "<paragraph>leftright</paragraph>",
      );
      expect(deleted(snapshot(replica), Y.createID(peerId, 0))).toBe(true);
    }
  }
});

it("keeps the same inline text leaf and peer key as a live stock prefix deletion", () => {
  const brokenParagraph = () =>
    element("paragraph", [
      element("hardBreak", []),
      new Y.XmlText("drop"),
      element("hardBreak", []),
      new Y.XmlText("keep"),
      element("hardBreak", []),
      new Y.XmlText("tail"),
      element("hardBreak", []),
    ]);
  const local = root(701, [brokenParagraph()]);
  const base = snapshot(local);
  const authoredKeep = itemId(leafAt(blockAt(local, 0), 3));
  const seed = root(702, [brokenParagraph()]);
  const before = snapshot(seed);
  const paragraph = itemId(blockAt(seed, 0));
  const drop = itemId(leafAt(blockAt(seed, 0), 1));
  const keep = itemId(leafAt(blockAt(seed, 0), 3));
  const peer = peerInsert(before, (copy) =>
    leafAt(blockAt(copy, 0), 3).insert(1, "PEER"),
  );

  const control = root(706, []);
  Y.applyUpdate(documentOf(control), before);
  const stock = editWithEditor(control, [(state) => state.tr.delete(1, 6)]);
  editWithEditor(local, [(state) => state.tr.delete(1, 6)]);
  expect(itemId(leafAt(blockAt(local, 0), 1))).toEqual(authoredKeep);

  const outcomes = (update: Uint8Array) =>
    applyInBothOrders(before, update, peer).map((replica) => {
      const placed = blockAt(replica, 0);
      const leaf = leafAt(placed, 1);
      return {
        paragraph: itemId(placed),
        leaf: itemId(leaf),
        text: leaf.toJSON(),
        peerDeletes: deleteRanges(snapshot(replica), peerId),
      };
    });
  const want = { paragraph, leaf: keep, text: "kPEEReep", peerDeletes: [] };
  expect(outcomes(stock)).toEqual([want, want]);

  const carry = stage(seed, base, local, "direct");
  expect({
    deletedLeaves: [drop, keep].map((id) => deleted(carry, id)),
    outcomes: outcomes(carry),
  }).toEqual({ deletedLeaves: [true, false], outcomes: [want, want] });
});

it("preserves nested container and child identities through production replay", () => {
  const quote = () =>
    element("blockquote", [paragraph("alpha"), paragraph("bravo")]);
  const local = root(701, [quote(), paragraph("tail")]);
  const base = snapshot(local);
  const seed = root(702, [quote(), paragraph("tail")]);
  const before = snapshot(seed);
  const original = blockAt(seed, 0);
  const originalIds = [
    itemId(original),
    itemId(blockAt(original, 0)),
    itemId(blockAt(original, 1)),
  ];
  const peer = peerInsert(before, (copy) =>
    leafAt(blockAt(blockAt(copy, 0), 1), 0).insert(1, "PEER"),
  );
  const localQuote = blockAt(local, 0);
  leafAt(blockAt(localQuote, 0), 0).insert(5, " local-a");
  leafAt(blockAt(localQuote, 1), 0).insert(5, " local-b");
  local.insert(0, [paragraph("lead")]);

  const carry = stage(seed, base, local, "direct");
  for (const replica of applyInBothOrders(before, carry, peer)) {
    const placed = blockAt(replica, 1);
    expect([
      itemId(placed),
      itemId(blockAt(placed, 0)),
      itemId(blockAt(placed, 1)),
    ]).toEqual(originalIds);
    expect(placed.toJSON()).toBe(
      "<blockquote><paragraph>alpha local-a</paragraph><paragraph>bPEERravo local-b</paragraph></blockquote>",
    );
  }
});

it("preserves the authored survivor and its peer key when a recreated paragraph crosses it", () => {
  const local = root(701, ["alpha", "replace", "bravo"].map(paragraph));
  const base = snapshot(local);
  const seed = root(702, ["alpha", "replace", "bravo"].map(paragraph));
  const before = snapshot(seed);
  const sourceAlpha = itemId(blockAt(local, 0));
  const sourceBravo = itemId(blockAt(local, 2));
  const [alpha, replaced, moved] = [0, 1, 2].map((index) =>
    itemId(blockAt(seed, index)),
  );
  const peer = peerInsert(before, (copy) => {
    leafAt(blockAt(copy, 0), 0).insert(1, "KEPT");
    leafAt(blockAt(copy, 2), 0).insert(1, "MOVED");
  });
  local.delete(1, 2);
  local.insert(0, [paragraph("bravo")]);
  local.push([paragraph("replacement")]);
  leafAt(blockAt(local, 1), 0).insert(5, " local");
  expect(itemId(blockAt(local, 1))).toEqual(sourceAlpha);
  expect(itemId(blockAt(local, 0))).not.toEqual(sourceBravo);

  const carry = stage(seed, base, local, "direct");
  const replicas = applyInBothOrders(before, carry, peer).map((replica) => {
    const whole = snapshot(replica);
    return {
      survivor: itemId(blockAt(replica, 1)),
      shown: replica.toJSON(),
      deletedPeerKeys: [0, 4].map((clock) =>
        deleted(whole, Y.createID(peerId, clock)),
      ),
    };
  });
  const expected = {
    survivor: alpha,
    shown:
      "<paragraph>bravo</paragraph><paragraph>aKEPTlpha local</paragraph><paragraph>replacement</paragraph>",
    deletedPeerKeys: [false, true],
  };
  expect({
    deletedSeedBlocks: [alpha, replaced, moved].map((id) => deleted(carry, id)),
    replicas,
  }).toEqual({
    deletedSeedBlocks: [false, true, true],
    replicas: [expected, expected],
  });
});

it("retains an edited neighbor when an equal-count replacement has no reorder", () => {
  const text = ["alpha", "replace", "bravo"];
  const local = root(701, text.map(paragraph));
  const base = snapshot(local);
  const seed = root(702, text.map(paragraph));
  const before = snapshot(seed);
  const alpha = itemId(blockAt(seed, 0));
  const replaced = itemId(blockAt(seed, 1));
  const peer = peerInsert(before, (copy) =>
    leafAt(blockAt(copy, 0), 0).insert(1, "PEER"),
  );
  local.delete(1, 1);
  local.insert(1, [paragraph("replacement")]);
  leafAt(blockAt(local, 0), 0).insert(5, " local");

  const carry = stage(seed, base, local, "direct");
  expect(deleted(carry, replaced)).toBe(true);
  for (const replica of applyInBothOrders(before, carry, peer)) {
    expect(itemId(blockAt(replica, 0))).toEqual(alpha);
    expect(replica.toJSON()).toBe(
      "<paragraph>aPEERlpha local</paragraph><paragraph>replacement</paragraph><paragraph>bravo</paragraph>",
    );
  }
});

it("keeps a peer edit on the second duplicate when production replay edits the first", () => {
  const texts = ["anchor", "duplicate", "duplicate", "tail"];
  const local = root(701, texts.map(paragraph));
  const base = snapshot(local);
  const seed = root(702, texts.map(paragraph));
  const before = snapshot(seed);
  const ids = [1, 2].map((index) => itemId(blockAt(seed, index)));
  const peer = peerInsert(before, (copy) =>
    leafAt(blockAt(copy, 2), 0).insert(1, "PEER"),
  );
  leafAt(blockAt(local, 1), 0).insert(9, " local");
  const carry = stage(seed, base, local, "named");
  for (const replica of applyInBothOrders(before, carry, peer)) {
    expect([1, 2].map((index) => itemId(blockAt(replica, index)))).toEqual(ids);
    expect(replica.toJSON()).toBe(
      "<paragraph>anchor</paragraph><paragraph>duplicate local</paragraph><paragraph>dPEERuplicate</paragraph><paragraph>tail</paragraph>",
    );
  }
});

it("preserves a peer-edited paragraph when the author deletes that same position", () => {
  const local = root(734, ["A", "P"].map(paragraph));
  const baseUpdate = snapshot(local);
  local.delete(1, 1);
  const localUpdate = snapshot(local);
  const seed = root(735, ["A", "P"].map(paragraph));
  const baseSeed = snapshot(seed);
  const peer = peerInsert(baseSeed, (copy) =>
    leafAt(blockAt(copy, 1), 0).insert(1, "-theirs"),
  );
  Y.applyUpdate(documentOf(seed), peer);
  const peerBlockId = itemId(blockAt(seed, 1));
  const result = stageArtifactBodyReplay(
    artifactId,
    documentOf(seed),
    {
      sourceDocGuid: "deleted-peer-source",
      baseUpdate,
      localUpdate,
      includedLocalSequence: 1,
    },
    [],
  );
  expect(result.kind).toBe("placed");
  if (result.kind !== "placed") throw new Error("expected placement");
  const updates = result.update === null ? [peer] : [result.update, peer];
  for (const [index, ordered] of [updates, [...updates].reverse()].entries()) {
    const replica = root(736 + index, []);
    Y.applyUpdate(documentOf(replica), baseSeed);
    for (const update of ordered) Y.applyUpdate(documentOf(replica), update);
    expect(replica.toJSON()).toBe(
      "<paragraph>A</paragraph><paragraph>P-theirs</paragraph>",
    );
    expect(itemId(blockAt(replica, 1))).toEqual(peerBlockId);
  }
});

it.each([0, 1])(
  "replays a detached whole-paragraph deletion of duplicate %i onto a newer Notes successor",
  (deletedIndex) => {
    const local = root(701, ["Draft", "Draft", "Notes"].map(paragraph));
    const base = snapshot(local);
    const seed = root(702, ["Draft", "Draft", "Notes"].map(paragraph));
    const baseSeed = snapshot(seed);
    const peer = peerInsert(baseSeed, (copy) =>
      leafAt(blockAt(copy, 2), 0).insert(5, " revised"),
    );
    Y.applyUpdate(documentOf(seed), peer);
    const draftIds = [0, 1].map((index) => itemId(blockAt(seed, index)));
    local.delete(deletedIndex, 1);

    const carry = stage(seed, base, local, "held");
    for (const replica of applyInBothOrders(baseSeed, carry, peer)) {
      expect(replica.toJSON()).toBe(
        "<paragraph>Draft</paragraph><paragraph>Notes revised</paragraph>",
      );
      expect(draftIds.map((id) => deleted(snapshot(replica), id))).toEqual([
        deletedIndex === 0,
        deletedIndex === 1,
      ]);
    }
  },
);

it.each([
  {
    title: "same paragraph conflict",
    base: ["A", "P"],
    authored: [{ index: 1, suffix: "-mine" }],
    peer: (fragment: Y.XmlFragment) =>
      leafAt(blockAt(fragment, 1), 0).insert(1, "-theirs"),
    expected: ["A", "P-theirs", "P-mine"],
  },
  {
    title: "two adjacent changed paragraphs",
    base: ["A", "B", "C"],
    authored: [
      { index: 0, suffix: "-mine" },
      { index: 1, suffix: "-mine" },
    ],
    peer: (fragment: Y.XmlFragment) => {
      leafAt(blockAt(fragment, 0), 0).insert(1, "-theirs");
      leafAt(blockAt(fragment, 1), 0).insert(1, "-theirs");
    },
    expected: ["A-theirs", "A-mine", "B-theirs", "B-mine", "C"],
  },
  {
    title: "new peer block in the changed paragraph interval",
    base: ["A", "C"],
    authored: [{ index: 0, suffix: "-mine" }],
    peer: (fragment: Y.XmlFragment) => {
      leafAt(blockAt(fragment, 0), 0).insert(1, "-theirs");
      fragment.insert(1, [paragraph("N")]);
    },
    expected: ["A-theirs", "A-mine", "N", "C"],
  },
  {
    title: "duplicate exact anchor",
    base: ["alpha", "beta"],
    authored: [{ index: 0, suffix: "-mine" }],
    peer: (fragment: Y.XmlFragment) => {
      leafAt(blockAt(fragment, 0), 0).insert(5, "-theirs");
      fragment.delete(1, 1);
      fragment.insert(1, [paragraph("alpha")]);
    },
    expected: ["alpha-theirs", "alpha-mine", "alpha"],
  },
  {
    title: "unanchored trailing insertion",
    base: ["A", "B"],
    authored: [],
    localTail: "local",
    peer: (fragment: Y.XmlFragment) => {
      leafAt(blockAt(fragment, 1), 0).insert(1, "-theirs");
      fragment.push([paragraph("N")]);
    },
    expected: ["A", "B-theirs", "N", "local"],
  },
])(
  "places $title in exact source and peer order",
  ({ title, base, authored, peer, expected, localTail }) => {
    const local = root(730, base.map(paragraph));
    const baseUpdate = snapshot(local);
    for (const edit of authored) {
      const text = leafAt(blockAt(local, edit.index), 0);
      text.insert(text.length, edit.suffix);
    }
    if (localTail !== undefined) local.push([paragraph(localTail)]);
    const seed = root(731, base.map(paragraph));
    const baseSeed = snapshot(seed);
    const peerUpdate = peerInsert(baseSeed, peer);
    Y.applyUpdate(documentOf(seed), peerUpdate);
    const secondSeedBlockId =
      title === "duplicate exact anchor" ? itemId(blockAt(seed, 1)) : null;
    const carry = stage(seed, baseUpdate, local, "held");
    for (const replica of applyInBothOrders(baseSeed, carry, peerUpdate)) {
      expect(replica.toJSON()).toBe(
        expected.map((value) => `<paragraph>${value}</paragraph>`).join(""),
      );
      if (secondSeedBlockId !== null)
        expect(itemId(blockAt(replica, 2))).toEqual(secondSeedBlockId);
    }
  },
);

it("pairs a nested conflict inside the original attributed blockquote", () => {
  const quoted = (values: readonly string[]) => {
    const quote = element("blockquote", values.map(paragraph));
    quote.setAttribute("cite", "source-note");
    return quote;
  };
  const local = root(732, [quoted(["A", "P"])]);
  const base = snapshot(local);
  leafAt(elementChild(blockAt(local, 0), 1), 0).insert(1, "-mine");
  const seed = root(733, [quoted(["A", "P"])]);
  const baseSeed = snapshot(seed);
  const quoteId = itemId(blockAt(seed, 0));
  const seedParagraphId = itemId(elementChild(blockAt(seed, 0), 1));
  const peer = peerInsert(baseSeed, (copy) =>
    leafAt(elementChild(blockAt(copy, 0), 1), 0).insert(1, "-theirs"),
  );
  Y.applyUpdate(documentOf(seed), peer);
  const carry = stage(seed, base, local, "held");
  for (const replica of applyInBothOrders(baseSeed, carry, peer)) {
    const quote = blockAt(replica, 0);
    expect(itemId(quote)).toEqual(quoteId);
    expect(quote.getAttribute("cite")).toBe("source-note");
    const children: Y.XmlElement[] = [];
    for (const index of [0, 1, 2]) children.push(elementChild(quote, index));
    const childTexts: string[] = [];
    for (const child of children) childTexts.push(String(leafAt(child, 0)));
    expect(childTexts).toEqual(["A", "P-theirs", "P-mine"]);
    expect(itemId(children[1])).toEqual(seedParagraphId);
  }
});

function paragraphIds(block: Y.XmlElement): { block: Y.ID; leaf: Y.ID } {
  return { block: itemId(block), leaf: itemId(leafAt(block, 0)) };
}

function deleteRanges(
  update: Uint8Array,
  clientId: number,
): { clock: number; len: number }[] {
  return Y.decodeUpdate(update).ds.clients.get(clientId) ?? [];
}

function siblingRun(
  clientId: number,
  texts: readonly string[],
  nested: boolean,
): Y.XmlFragment {
  const blocks = texts.map(paragraph);
  return root(clientId, nested ? [element("blockquote", blocks)] : blocks);
}

function siblings(doc: Y.XmlFragment, nested: boolean): Y.XmlFragment {
  return nested ? blockAt(doc, 0) : doc;
}

it.each([
  { mode: "held", nested: false },
  { mode: "named", nested: false },
  { mode: "held", nested: true },
  { mode: "named", nested: true },
] as const)(
  "retains both IDs of an edited authored survivor across a split through $mode staging (nested=$nested)",
  ({ nested, mode }) => {
    const local = siblingRun(701, ["alpha", "bravo"], nested);
    const base = snapshot(local);
    const seed = siblingRun(702, ["alpha", "bravo"], nested);
    const before = snapshot(seed);
    const localRun = siblings(local, nested);
    const seedRun = siblings(seed, nested);
    const container = nested ? itemId(blockAt(seed, 0)) : null;
    const sourceAlpha = paragraphIds(blockAt(localRun, 0));
    const alpha = paragraphIds(blockAt(seedRun, 0));
    const bravo = paragraphIds(blockAt(seedRun, 1));
    const peer = peerInsert(before, (copy) =>
      leafAt(blockAt(siblings(copy, nested), 0), 0).insert(1, "PEER"),
    );

    localRun.delete(1, 1);
    localRun.insert(0, [paragraph("new")]);
    leafAt(blockAt(localRun, 1), 0).insert(5, " local");
    expect(paragraphIds(blockAt(localRun, 1))).toEqual(sourceAlpha);

    const carry = stage(seed, base, local, mode);
    const results = applyInBothOrders(before, carry, peer).map((replica) => ({
      retained: paragraphIds(blockAt(siblings(replica, nested), 1)),
      body: replica.toJSON(),
      container: nested ? itemId(blockAt(replica, 0)) : null,
      peerDeletes: deleteRanges(snapshot(replica), peerId),
    }));
    const expected = {
      retained: alpha,
      body: nested
        ? "<blockquote><paragraph>new</paragraph><paragraph>aPEERlpha local</paragraph></blockquote>"
        : "<paragraph>new</paragraph><paragraph>aPEERlpha local</paragraph>",
      container,
      peerDeletes: [],
    };
    expect({
      seedDeletes: deleteRanges(carry, alpha.block.client),
      results,
    }).toEqual({
      seedDeletes: [{ clock: bravo.block.clock, len: 7 }],
      results: [expected, expected],
    });
  },
);

it.each([false, true])(
  "keeps the second duplicate's block, text and peer key after deleting the first (nested=%s)",
  (nested) => {
    const local = siblingRun(701, ["same", "same"], nested);
    const base = snapshot(local);
    const seed = siblingRun(702, ["same", "same"], nested);
    const before = snapshot(seed);
    const localRun = siblings(local, nested);
    const seedRun = siblings(seed, nested);
    const container = nested ? itemId(blockAt(seed, 0)) : null;
    const sourceSecond = paragraphIds(blockAt(localRun, 1));
    const first = paragraphIds(blockAt(seedRun, 0));
    const second = paragraphIds(blockAt(seedRun, 1));
    const peer = peerInsert(before, (copy) => {
      const run = siblings(copy, nested);
      leafAt(blockAt(run, 0), 0).insert(1, "DROP");
      leafAt(blockAt(run, 1), 0).insert(1, "KEEP");
    });

    localRun.delete(0, 1);
    expect(paragraphIds(blockAt(localRun, 0))).toEqual(sourceSecond);
    const carry = stage(seed, base, local, "named");

    const results = applyInBothOrders(before, carry, peer).map((replica) => ({
      retained: paragraphIds(blockAt(siblings(replica, nested), 0)),
      body: replica.toJSON(),
      container: nested ? itemId(blockAt(replica, 0)) : null,
      peerDeletes: deleteRanges(snapshot(replica), peerId),
    }));
    const expected = {
      retained: second,
      body: nested
        ? "<blockquote><paragraph>sKEEPame</paragraph></blockquote>"
        : "<paragraph>sKEEPame</paragraph>",
      container,
      peerDeletes: [{ clock: 0, len: 4 }],
    };
    expect({
      seedDeletes: deleteRanges(carry, first.block.client),
      results,
    }).toEqual({
      seedDeletes: [{ clock: first.block.clock, len: 6 }],
      results: [expected, expected],
    });
  },
);

const exactCases = (["direct", "held", "named"] as const).flatMap((mode) =>
  [false, true].flatMap((nested) =>
    [false, true].flatMap((duplicates) =>
      [1, 2, 3, 4, 5, 6, 7].map((mask) => ({
        mode,
        nested,
        duplicates,
        mask,
      })),
    ),
  ),
);

it.each(exactCases)(
  "retains every authored survivor in both byte orders ($mode, nested=$nested, duplicates=$duplicates, mask=$mask)",
  ({ mode, nested, duplicates, mask }) => {
    const values = duplicates
      ? ["same", "same", "tail"]
      : ["alpha", "bravo", "tail"];
    const local = siblingRun(701, values, nested);
    const sourceRun = siblings(local, nested);
    const base = snapshot(local);
    const seed = siblingRun(702, values, nested);
    const seedRun = siblings(seed, nested);
    const before = snapshot(seed);
    const container = nested ? itemId(blockAt(seed, 0)) : null;
    const slots = values.map((text, index) => ({
      text,
      index,
      key: `KEY${String(index)}-`,
      retained: (mask & (1 << index)) !== 0,
      source: paragraphIds(blockAt(sourceRun, index)),
      seed: paragraphIds(blockAt(seedRun, index)),
    }));
    const peer = peerInsert(before, (copy) => {
      const target = siblings(copy, nested);
      for (const { index, key } of slots)
        leafAt(blockAt(target, index), 0).insert(0, key);
    });

    const moved = slots.filter(({ retained }) => !retained).toReversed();
    const survivors = slots.filter(({ retained }) => retained);
    for (const { index } of moved) sourceRun.delete(index, 1);
    for (const [index, { text }] of moved.entries())
      sourceRun.insert(index, [paragraph(text)]);
    sourceRun.insert(moved.length, [paragraph("inserted")]);
    for (const [index, { text, source }] of survivors.entries()) {
      const block = blockAt(sourceRun, moved.length + 1 + index);
      expect(paragraphIds(block)).toEqual(source);
      leafAt(block, 0).insert(text.length, " local");
    }

    const carry = stage(seed, base, local, mode);
    const seedDeletes = slots.map(({ seed: old }) => [
      deleted(carry, old.block),
      deleted(carry, old.leaf),
    ]);
    const outcomes = applyInBothOrders(before, carry, peer).map((replica) => {
      const run = siblings(replica, nested);
      return {
        container: nested ? itemId(blockAt(replica, 0)) : null,
        contents: run.toArray().map((block) => block.toJSON()),
        newUsesSeed: run
          .toArray()
          .slice(0, moved.length + 1)
          .map((_, index) => {
            const ids = paragraphIds(blockAt(run, index));
            return ids.block.client === 702 || ids.leaf.client === 702;
          }),
        survivors: survivors.map((_, index) =>
          paragraphIds(blockAt(run, moved.length + 1 + index)),
        ),
      };
    });
    const want = {
      container,
      contents: [
        ...moved.map(({ text }) => `<paragraph>${text}</paragraph>`),
        "<paragraph>inserted</paragraph>",
        ...survivors.map(
          ({ key, text }) => `<paragraph>${key}${text} local</paragraph>`,
        ),
      ],
      newUsesSeed: Array<boolean>(moved.length + 1).fill(false),
      survivors: survivors.map(({ seed: old }) => old),
    };
    expect({ seedDeletes, outcomes }).toEqual({
      seedDeletes: slots.map(({ retained }) => [!retained, !retained]),
      outcomes: [want, want],
    });
  },
);

it.each([false, true])(
  "keeps the opaque diverged seed block and inserts the authored block beside it (nested=%s)",
  (nested) => {
    const local = siblingRun(701, ["anchor", "old server", "tail"], nested);
    const base = snapshot(local);
    const seed = siblingRun(702, ["anchor", "changed server", "tail"], nested);
    const before = snapshot(seed);
    const seedRun = siblings(seed, nested);
    const container = nested ? itemId(blockAt(seed, 0)) : null;
    const ids = [0, 1, 2].map((index) => paragraphIds(blockAt(seedRun, index)));
    const peer = peerInsert(before, (copy) => {
      const run = siblings(copy, nested);
      for (const index of [0, 1, 2])
        leafAt(blockAt(run, index), 0).insert(0, `KEY${String(index)}-`);
    });
    const localRun = siblings(local, nested);
    localRun.delete(1, 1);
    localRun.insert(1, [paragraph("local insertion")]);

    const carry = stage(seed, base, local, "direct");
    const oldPositions = [0, 1, 3];
    const outcomes = applyInBothOrders(before, carry, peer).map((replica) => {
      const run = siblings(replica, nested);
      return {
        container: nested ? itemId(blockAt(replica, 0)) : null,
        retained: oldPositions.map((index) =>
          paragraphIds(blockAt(run, index)),
        ),
        document: replica.toJSON(),
        peerDeletes: deleteRanges(snapshot(replica), peerId),
      };
    });
    const want = {
      container,
      retained: ids,
      document: nested
        ? "<blockquote><paragraph>KEY0-anchor</paragraph><paragraph>KEY1-changed server</paragraph><paragraph>local insertion</paragraph><paragraph>KEY2-tail</paragraph></blockquote>"
        : "<paragraph>KEY0-anchor</paragraph><paragraph>KEY1-changed server</paragraph><paragraph>local insertion</paragraph><paragraph>KEY2-tail</paragraph>",
      peerDeletes: [],
    };
    expect({ seedDeletes: deleteRanges(carry, 702), outcomes }).toEqual({
      seedDeletes: [],
      outcomes: [want, want],
    });
  },
);

it.each(["base", "local", "seed"] as const)(
  "leaves the carry unplaced while its %s history has missing Yjs dependencies",
  (incomplete) => {
    const local = root(701, [paragraph("alpha")]);
    const base = snapshot(local);
    const localDoc = documentOf(local);
    const basis = Y.encodeStateVector(localDoc);
    leafAt(blockAt(local, 0), 0).insert(5, " local");
    const partial = Y.encodeStateAsUpdate(localDoc, basis);
    const seed = root(702, [paragraph("alpha")]);
    const seedDoc = documentOf(seed);
    const damaged = incomplete === "seed" ? seedDoc : documentOf(root(707, []));
    Y.applyUpdate(damaged, partial);
    expect(damaged.store.pendingStructs).not.toBeNull();
    const before = snapshot(seed);
    const placement = {
      work: new OwedBodyWork(),
      source: {
        sourceDocGuid: "source",
        baseUpdate: incomplete === "base" ? partial : base,
        localUpdate: incomplete === "local" ? partial : snapshot(local),
        includedLocalSequence: 1,
      },
    };

    const result = stageBodyCarries(artifactId, seedDoc, [placement]);
    expect(result).toMatchObject({
      update: null,
      placedCarries: [],
      unplacedCarries: [placement],
    });
    expect(snapshot(seed)).toEqual(before);
  },
);

const inlineEditorCases = (
  ["bold", "italic", "mentions", "separated"] as const
).flatMap((shape) => [false, true].map((nested) => ({ shape, nested })));

it.each(inlineEditorCases)(
  "matches live stock inline editing and keeps peer text in both byte orders ($shape, nested=$nested)",
  ({ shape, nested }) => {
    function body(client: number): Y.XmlFragment {
      const separator = (label: string) => {
        if (shape !== "mentions") return element("hardBreak", []);
        const mention = element("mention", []);
        mention.setAttribute("contextType", "artifact");
        mention.setAttribute("id", label);
        mention.setAttribute("label", label);
        return mention;
      };
      const p = element("paragraph", [
        separator("start"),
        new Y.XmlText("drop"),
        separator("before-keep"),
        new Y.XmlText("keep"),
        separator("before-tail"),
        new Y.XmlText("tail"),
        separator("end"),
      ]);
      return root(client, nested ? [element("blockquote", [p])] : [p]);
    }

    const local = body(701);
    const base = snapshot(local);
    const seed = body(702);
    const before = snapshot(seed);
    const baseParagraph = blockAt(siblings(seed, nested), 0);
    const keep = itemId(leafAt(baseParagraph, 3));
    const tail = itemId(leafAt(baseParagraph, 5));
    const peer = peerInsert(before, (copy) => {
      const p = blockAt(siblings(copy, nested), 0);
      leafAt(p, 3).insert(1, "PEER-A");
      leafAt(p, 5).insert(1, "PEER-B");
      if (shape === "mentions") blockAt(p, 6).setAttribute("label", "PEER-END");
    });

    const start = nested ? 2 : 1;
    const changes: EditorEdit[] = [];
    if (shape === "bold" || shape === "italic") {
      changes.push((state) =>
        state.tr.addMark(
          start + 6,
          start + 10,
          artifactReplaySchema.marks[shape].create(),
        ),
      );
    }
    if (shape === "separated") {
      changes.push((state) => state.tr.insertText(" local-tail", start + 15));
    }
    changes.push((state) => state.tr.delete(start, start + 5));

    const control = root(706, []);
    Y.applyUpdate(documentOf(control), before);
    const stock = editWithEditor(control, changes);
    editWithEditor(local, changes);
    const carry = stage(seed, base, local, "direct");

    const outcomes = (update: Uint8Array) =>
      applyInBothOrders(before, update, peer).map((replica) => {
        const p = blockAt(siblings(replica, nested), 0);
        const inline = p.toArray().map((node) => {
          if (!(node instanceof Y.XmlText || node instanceof Y.XmlElement))
            throw new Error("expected an inline node");
          const id = itemId(node);
          return id.client === 702 ? id : null;
        });
        return {
          paragraph: itemId(p),
          keep: itemId(leafAt(p, 1)),
          tail: itemId(leafAt(p, 3)),
          inline,
          body: replica.toJSON(),
          peerDeletes: deleteRanges(snapshot(replica), peerId),
        };
      });
    const stockOutcomes = outcomes(stock);
    for (const result of stockOutcomes) {
      expect(result.keep).toEqual(keep);
      expect(result.tail).toEqual(tail);
      expect(result.body).toContain("kPEER-Aeep");
      expect(result.body).toContain("tPEER-Bail");
      if (shape === "mentions") expect(result.body).toContain("PEER-END");
      expect(result.peerDeletes).toEqual([]);
    }
    expect(outcomes(carry)).toEqual(stockOutcomes);
  },
);

it("preserves a concurrent table resize while carrying text typed outside the table", () => {
  function body(client: number): Y.XmlFragment {
    const schema = artifactReplaySchema;
    const p = (text: string) =>
      schema.node("paragraph", null, schema.text(text));
    const cell = schema.node("tableCell", { colwidth: [100] }, p("inside"));
    const table = schema.node(
      "table",
      null,
      schema.node("tableRow", null, cell),
    );
    return prosemirrorToYXmlFragment(
      schema.node("doc", null, [table, p("outside")]),
      root(client, []),
    );
  }
  const cellAt = (fragment: Y.XmlFragment) =>
    blockAt(blockAt(blockAt(fragment, 0), 0), 0);
  const local = body(701);
  const base = snapshot(local);
  const seed = body(702);
  const before = snapshot(seed);
  const cellId = itemId(cellAt(seed));
  const outside = paragraphIds(blockAt(seed, 1));
  expect(cellAt(seed).getAttribute("colwidth")).toEqual([100]);

  leafAt(blockAt(local, 1), 0).insert(7, " key");
  const peer = peerInsert(before, (copy) => {
    editWithEditor(copy, [
      (state) => state.tr.setNodeAttribute(2, "colwidth", [200]),
    ]);
    expect(cellAt(copy).getAttribute("colwidth")).toEqual([200]);
  });
  const carry = stage(seed, base, local, "direct");
  const widthWrites = Y.decodeUpdate(carry).structs.filter(
    (item) => item instanceof Y.Item && item.parentSub === "colwidth",
  );
  const received = applyInBothOrders(before, carry, peer).map((replica) => ({
    cell: itemId(cellAt(replica)),
    width: cellAt(replica).getAttribute("colwidth"),
    outside: paragraphIds(blockAt(replica, 1)),
    outsideText: leafAt(blockAt(replica, 1), 0).toJSON(),
  }));
  const expected = {
    cell: cellId,
    width: [200],
    outside,
    outsideText: "outside key",
  };
  expect({ widthWrites: widthWrites.length, received }).toEqual({
    widthWrites: 0,
    received: [expected, expected],
  });
});

it("preserves peer unbold when carrying text after a schema-equivalent scalar bold mark", () => {
  function body(
    client: number,
    bold: true | Record<string, never>,
  ): Y.XmlFragment {
    const text = new Y.XmlText();
    text.applyDelta([
      { insert: "word", attributes: { bold } },
      { insert: " tail" },
    ]);
    return root(client, [element("paragraph", [text])]);
  }
  const local = body(701, {});
  const base = snapshot(local);
  const seed = body(702, true);
  const before = snapshot(seed);
  const ids = paragraphIds(blockAt(seed, 0));
  const localProof = readMarkdownBodyProof(documentOf(local), bodyName);
  const seedProof = readMarkdownBodyProof(documentOf(seed), bodyName);
  if (localProof === null || seedProof === null)
    throw new Error("both persisted encodings must be readable");
  expect(localProof.body.eq(seedProof.body)).toBe(true);

  const peer = peerInsert(before, (copy) =>
    leafAt(blockAt(copy, 0), 0).format(0, 4, { bold: null }),
  );
  const control = root(706, []);
  const directDoc = documentOf(control);
  Y.applyUpdate(directDoc, before);
  const vector = Y.encodeStateVector(directDoc);
  leafAt(blockAt(control, 0), 0).insert(9, "!");
  const direct = Y.encodeStateAsUpdate(directDoc, vector);

  leafAt(blockAt(local, 0), 0).insert(9, "!");
  const carry = stage(seed, base, local, "direct");
  const outcomes = (update: Uint8Array) =>
    applyInBothOrders(before, update, peer).map((replica) => {
      const p = blockAt(replica, 0);
      return { ids: paragraphIds(p), text: p.toJSON() };
    });
  const expected = { ids, text: "<paragraph>word tail!</paragraph>" };
  expect(outcomes(direct)).toEqual([expected, expected]);
  expect(outcomes(carry)).toEqual([expected, expected]);
});
