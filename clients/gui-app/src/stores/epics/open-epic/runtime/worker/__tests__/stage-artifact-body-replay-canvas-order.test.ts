import { OwedBodyWork } from "../owed-body-work";
import { artifactDocumentBundle } from "@/editor-core/artifact-document-bundle";
import { EditorState } from "@tiptap/pm/state";
import { EditorView } from "@tiptap/pm/view";
import {
  ySyncPlugin,
  yXmlFragmentToProseMirrorRootNode,
} from "@tiptap/y-tiptap";
import * as Y from "yjs";
import { describe, expect, it } from "vitest";
import {
  applyCanvasJson,
  openCanvasLayout,
  readCanvasLayout,
  type CanvasJsonV1,
} from "@traycer/protocol/persistence/epic/canvas-layout";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import {
  stageArtifactBodyReplay,
  stageBodyObligation,
} from "../stage-artifact-body-replay";
import { createMainThreadBodyDocStore } from "../main-thread-body-docs";

const ARTIFACT_ID = "canvas-order-witness";
const BOARD_PREFIX = "boards/";

function boardPath(id: string): string {
  return `${BOARD_PREFIX}${id}.html`;
}

function canvasState(
  pageOrder: readonly string[],
  boardOrder: readonly string[],
): CanvasJsonV1 {
  const ids = new Set([...pageOrder, ...boardOrder]);
  return {
    v: 1,
    title: "Order replay",
    pages: pageOrder.map((id) => ({ id, name: `Page ${id}` })),
    boards: Object.fromEntries(
      [...ids].map((id) => [
        boardPath(id),
        {
          x: id.charCodeAt(0) * 100,
          y: 0,
          w: 80,
          h: 60,
          title: `Board ${id}`,
        },
      ]),
    ),
    notes: {},
    order: boardOrder.map(boardPath),
  };
}

function writeCanvas(
  doc: Y.Doc,
  value: CanvasJsonV1,
  baseline: CanvasJsonV1 | null,
): void {
  doc.transact(() => {
    applyCanvasJson(openCanvasLayout(doc, ARTIFACT_ID), value, {
      protectedBoardPaths: [],
      baseline,
    });
  });
}

function cloneFromUpdate(update: Uint8Array): Y.Doc {
  const clone = new Y.Doc();
  Y.applyUpdate(clone, update);
  return clone;
}

function bodyDoc(text: string): Y.Doc {
  const doc = new Y.Doc();
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.insert(0, [new Y.XmlText(text)]);
  doc
    .getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID))
    .insert(0, [paragraph]);
  return doc;
}

function bodyText(doc: Y.Doc): string {
  return doc.getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID)).toJSON();
}

function wireframeDoc(title: string): Y.Doc {
  const doc = new Y.Doc();
  const block = new Y.XmlElement("uiPreviewBlock");
  block.setAttribute("htmlContent", "<section>same body</section>");
  block.setAttribute("title", title);
  doc.getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID)).insert(0, [block]);
  return doc;
}

function stageCanvas(
  baseState: CanvasJsonV1,
  localState: CanvasJsonV1,
  seedState: CanvasJsonV1,
): {
  readonly title: string;
  readonly pages: readonly string[];
  readonly boards: readonly string[];
} {
  const base = new Y.Doc();
  const local = new Y.Doc();
  const seed = new Y.Doc();
  let fresh: Y.Doc | undefined;
  let persisted: Y.Doc | undefined;
  try {
    writeCanvas(base, baseState, null);
    const baseUpdate = Y.encodeStateAsUpdate(base);

    Y.applyUpdate(local, baseUpdate);
    writeCanvas(local, localState, baseState);

    writeCanvas(seed, seedState, null);
    const seedUpdate = Y.encodeStateAsUpdate(seed);
    fresh = cloneFromUpdate(seedUpdate);

    const placement = stageArtifactBodyReplay(
      ARTIFACT_ID,
      fresh,
      {
        sourceDocGuid: "old-canvas-lineage",
        baseUpdate,
        localUpdate: Y.encodeStateAsUpdate(local),
        includedLocalSequence: 1,
      },
      [],
    );
    if (placement.kind !== "placed") {
      throw new Error("canvas order edit was not placed");
    }

    // Verify the staged Yjs bytes against an independently hydrated seed.
    persisted = cloneFromUpdate(seedUpdate);
    if (placement.update !== null) Y.applyUpdate(persisted, placement.update);
    const layout = readCanvasLayout(openCanvasLayout(persisted, ARTIFACT_ID));
    return {
      title: layout.title,
      pages: layout.pages.map(({ id }) => id),
      boards: layout.order.map((path) => path.slice(BOARD_PREFIX.length, -5)),
    };
  } finally {
    base.destroy();
    local.destroy();
    seed.destroy();
    fresh?.destroy();
    persisted?.destroy();
  }
}

/** #4423: heading accepts text, while Yjs permits this nested paragraph. */
function nestedHeadingSeed(): Y.Doc {
  const seed = bodyDoc("host lead");
  const heading = new Y.XmlElement("heading");
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.insert(0, [new Y.XmlText("incoming nested text")]);
  heading.insert(0, [paragraph]);
  seed
    .getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID))
    .insert(1, [heading]);
  return seed;
}

function appendLocalHeading(doc: Y.Doc): void {
  const heading = new Y.XmlElement("heading");
  heading.insert(0, [new Y.XmlText("authored heading")]);
  doc
    .getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID))
    .insert(1, [heading]);
}

function adjacentTextSeed(): Y.Doc {
  const seed = bodyDoc("incoming first");
  const paragraph = seed
    .getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID))
    .get(0);
  if (!(paragraph instanceof Y.XmlElement))
    throw new Error("expected an incoming paragraph");
  paragraph.insert(1, [new Y.XmlText(" and second")]);
  return seed;
}

function expectBothIncomingTextNodes(doc: Y.Doc): void {
  const paragraph = doc
    .getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID))
    .get(0);
  if (!(paragraph instanceof Y.XmlElement))
    throw new Error("expected the incoming paragraph");
  expect(
    paragraph.toArray().map((node) => {
      if (!(node instanceof Y.XmlText)) throw new Error("expected text");
      return node.toJSON();
    }),
  ).toEqual(["incoming first", " and second"]);
}

function adjacentTextReplay() {
  const seed = adjacentTextSeed();
  const base = bodyDoc("incoming first and second");
  const baseUpdate = Y.encodeStateAsUpdate(base);
  const local = cloneFromUpdate(baseUpdate);
  appendLocalHeading(local);
  const source = {
    cutId: "adjacent-text-cut",
    sourceDocGuid: base.guid,
    baseUpdate,
    localUpdate: Y.encodeStateAsUpdate(local),
    includedLocalSequence: 1,
  };
  base.destroy();
  local.destroy();
  return { seed, source };
}

describe("strict replay decode", () => {
  it("places an owed heading without rewriting locally authored adjacent text", () => {
    const { seed, source } = adjacentTextReplay();
    const recipient = cloneFromUpdate(Y.encodeStateAsUpdate(seed));
    try {
      const placement = stageArtifactBodyReplay(ARTIFACT_ID, seed, source, []);
      if (placement.kind !== "placed" || placement.update === null)
        throw new Error("expected a placed heading update");
      expectBothIncomingTextNodes(seed);
      Y.applyUpdate(recipient, placement.update);
      expectBothIncomingTextNodes(recipient);
      expect(bodyText(recipient)).toContain("authored heading");
    } finally {
      recipient.destroy();
      seed.destroy();
    }
  });

  it("installs an owed heading on a named seed with adjacent text", () => {
    const { seed, source } = adjacentTextReplay();
    const seedUpdate = Y.encodeStateAsUpdate(seed);
    const recipient = cloneFromUpdate(seedUpdate);
    const store = createMainThreadBodyDocStore({
      onResidencyChange: () => {},
      onDocRetired: () => {},
      onLocalDocUpdate: () => {},
      onLocalAwareness: () => {},
    });
    try {
      store.install({
        docKey: ARTIFACT_ID,
        docGuid: seed.guid,
        seedMode: "full",
        hostStateVector: null,
        update: seedUpdate,
        stage: (fresh) => {
          const placement = stageBodyObligation({
            work: new OwedBodyWork(),
            key: ARTIFACT_ID,
            fresh,
            target: {
              docGuid: seed.guid,
              attachment: "target-attachment",
              hold: "target-hold",
            },
            sources: [source],
            edits: [],
            previous: null,
          });
          if (placement?.completion.placement.kind !== "write")
            throw new Error("expected a named heading update");
          Y.applyUpdate(recipient, placement.update);
        },
      });
      const installed = store.fragment(ARTIFACT_ID, ARTIFACT_ID)?.doc;
      if (installed === null || installed === undefined)
        throw new Error("expected an installed body");
      expectBothIncomingTextNodes(installed);
      expectBothIncomingTextNodes(recipient);
      expect(bodyText(installed)).toContain("authored heading");
      expect(bodyText(recipient)).toContain("authored heading");
    } finally {
      store.drop(ARTIFACT_ID);
      recipient.destroy();
      seed.destroy();
    }
  });

  it("keeps encoded comment-anchor and formatting marks on unaffected text", () => {
    const base = bodyDoc("marked text");
    const name = artifactBodyFragmentName(ARTIFACT_ID);
    const paragraph = base.getXmlFragment(name).get(0);
    if (!(paragraph instanceof Y.XmlElement))
      throw new Error("expected the base paragraph");
    const text = paragraph.get(0);
    if (!(text instanceof Y.XmlText)) throw new Error("expected base text");
    text.format(0, 6, {
      "threadAnchor--YWJjZA==": { threadId: "thread-1" },
      bold: true,
    });
    const baseUpdate = Y.encodeStateAsUpdate(base);
    const local = cloneFromUpdate(baseUpdate);
    appendLocalHeading(local);
    const seed = cloneFromUpdate(baseUpdate);
    try {
      const { schema } = artifactDocumentBundle;
      const before = yXmlFragmentToProseMirrorRootNode(
        seed.getXmlFragment(name),
        schema,
      ).firstChild;
      const placed = stageArtifactBodyReplay(
        ARTIFACT_ID,
        seed,
        {
          sourceDocGuid: base.guid,
          baseUpdate,
          localUpdate: Y.encodeStateAsUpdate(local),
          includedLocalSequence: 1,
        },
        [],
      );
      expect(placed.kind).toBe("placed");
      const after = yXmlFragmentToProseMirrorRootNode(
        seed.getXmlFragment(name),
        schema,
      );
      expect(after.firstChild?.toJSON()).toEqual(before?.toJSON());
      expect(after.lastChild?.textContent).toBe("authored heading");
    } finally {
      seed.destroy();
      local.destroy();
      base.destroy();
    }
  });

  it("keeps a seed containing an unknown mark byte-identical", () => {
    const { seed, source } = adjacentTextReplay();
    const body = seed.getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID));
    const paragraph = body.get(0);
    if (!(paragraph instanceof Y.XmlElement))
      throw new Error("expected the incoming paragraph");
    const first = paragraph.get(0);
    if (!(first instanceof Y.XmlText))
      throw new Error("expected the incoming text");
    first.format(0, first.length, { unsupportedMark: true });
    const before = Y.encodeStateAsUpdate(seed);
    try {
      expect(stageArtifactBodyReplay(ARTIFACT_ID, seed, source, [])).toEqual({
        kind: "unplaced",
      });
      expect(Y.encodeStateAsUpdate(seed)).toEqual(before);
    } finally {
      seed.destroy();
    }
  });

  it("returns unplaced and leaves the nested-heading seed byte-identical", () => {
    const base = bodyDoc("source text");
    const baseUpdate = Y.encodeStateAsUpdate(base);
    const local = cloneFromUpdate(baseUpdate);
    appendLocalHeading(local);
    const seed = nestedHeadingSeed();
    const before = Y.encodeStateAsUpdate(seed);
    const recorded: Uint8Array[] = [];
    seed.on("update", (update: Uint8Array) => recorded.push(update));
    try {
      expect(
        stageArtifactBodyReplay(
          ARTIFACT_ID,
          seed,
          {
            sourceDocGuid: base.guid,
            baseUpdate,
            localUpdate: Y.encodeStateAsUpdate(local),
            includedLocalSequence: 1,
          },
          [],
        ),
      ).toEqual({ kind: "unplaced" });
      expect(Y.encodeStateAsUpdate(seed)).toEqual(before);
      expect(recorded).toEqual([]);
      expect(bodyText(seed)).toContain("incoming nested text");
    } finally {
      seed.destroy();
      local.destroy();
      base.destroy();
    }
  });

  it("keeps normal mounted provider repair for a clean malformed seed", () => {
    const seed = nestedHeadingSeed();
    const body = seed.getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID));
    const before = Y.encodeStateAsUpdate(seed);
    const element = document.createElement("div");
    document.body.append(element);
    try {
      const view = new EditorView(element, {
        state: EditorState.create({
          schema: artifactDocumentBundle.schema,
          plugins: [ySyncPlugin(body)],
        }),
      });
      try {
        expect(Y.encodeStateAsUpdate(seed)).not.toEqual(before);
        expect(body.toJSON()).not.toContain("incoming nested text");
        expect(view.state.doc.textContent).toBe("host lead");
      } finally {
        view.destroy();
      }
    } finally {
      element.remove();
      seed.destroy();
    }
  });
});

describe("stageArtifactBodyReplay canvas ordering", () => {
  it("combines disjoint page and board moves from encoded Y.Doc states", () => {
    const base = canvasState(["A", "B", "C", "D"], ["A", "B", "C", "D"]);
    const local = canvasState(["B", "A", "C", "D"], ["B", "A", "C", "D"]);
    const seed = canvasState(["A", "B", "D", "C"], ["A", "B", "D", "C"]);

    expect(stageCanvas(base, local, seed)).toEqual({
      title: "Order replay",
      pages: ["B", "A", "D", "C"],
      boards: ["B", "A", "D", "C"],
    });
  });

  it("uses the later local overlapping move while retaining seed-only page and board IDs", () => {
    const base = canvasState(["A", "B", "C"], ["A", "B", "C"]);
    const local = canvasState(["B", "A", "C"], ["B", "A", "C"]);
    const seed = canvasState(["A", "C", "B", "D"], ["A", "C", "B", "D"]);

    expect(stageCanvas(base, local, seed)).toEqual({
      title: "Order replay",
      pages: ["B", "A", "C", "D"],
      boards: ["B", "A", "C", "D"],
    });
  });

  it("keeps an independent seed swap when local deletes an unrelated item", () => {
    const baseOrder = ["A", "B", "C", "D", "E"];
    const localOrder = ["B", "A", "D", "E"];
    const seedOrder = ["A", "B", "C", "E", "D"];
    const merged = stageCanvas(
      canvasState(baseOrder, baseOrder),
      canvasState(localOrder, localOrder),
      canvasState(seedOrder, seedOrder),
    );
    expect(merged).toEqual({
      title: "Order replay",
      pages: ["B", "A", "E", "D"],
      boards: ["B", "A", "E", "D"],
    });
  });

  it("keeps a local insertion beside its anchor and an independent seed swap", () => {
    const baseOrder = ["A", "B", "C", "D"];
    const localOrder = ["B", "A", "E", "C", "D"];
    const seedOrder = ["A", "B", "D", "C"];
    const merged = stageCanvas(
      canvasState(baseOrder, baseOrder),
      canvasState(localOrder, localOrder),
      canvasState(seedOrder, seedOrder),
    );
    expect(merged).toEqual({
      title: "Order replay",
      pages: ["B", "A", "E", "D", "C"],
      boards: ["B", "A", "E", "D", "C"],
    });
  });

  it("projects both reorders around a seed deletion without restoring the deleted item", () => {
    const baseOrder = ["A", "B", "C", "D", "E"];
    const localOrder = ["B", "A", "C", "D", "E"];
    const seedOrder = ["A", "B", "E", "D"];
    const merged = stageCanvas(
      canvasState(baseOrder, baseOrder),
      canvasState(localOrder, localOrder),
      canvasState(seedOrder, seedOrder),
    );
    expect(merged).toEqual({
      title: "Order replay",
      pages: ["B", "A", "E", "D"],
      boards: ["B", "A", "E", "D"],
    });
  });

  it("preserves a persisted wireframe title edit when body text is unchanged", () => {
    const order = ["A"];
    expect(
      stageCanvas(
        { ...canvasState(order, order), title: "Base title" },
        { ...canvasState(order, order), title: "Local title" },
        { ...canvasState(order, order), title: "Authority title" },
      ).title,
    ).toBe("Local title");
  });

  it("stages a uiPreviewBlock title-only edit across distinct Yjs histories", () => {
    const base = wireframeDoc("Original title");
    const baseUpdate = Y.encodeStateAsUpdate(base);
    const local = cloneFromUpdate(baseUpdate);
    const localBlock = local
      .getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID))
      .get(0);
    if (!(localBlock instanceof Y.XmlElement)) {
      throw new Error("expected the source uiPreviewBlock");
    }
    localBlock.setAttribute("title", "Local title");

    const seed = wireframeDoc("Original title");
    expect(Y.encodeStateVector(base)).not.toEqual(Y.encodeStateVector(seed));
    const seedUpdate = Y.encodeStateAsUpdate(seed);
    const fresh = cloneFromUpdate(seedUpdate);
    const persisted = cloneFromUpdate(seedUpdate);
    try {
      const placement = stageArtifactBodyReplay(
        ARTIFACT_ID,
        fresh,
        {
          sourceDocGuid: "wireframe-source-history",
          baseUpdate,
          localUpdate: Y.encodeStateAsUpdate(local),
          includedLocalSequence: 1,
        },
        [],
      );

      expect(placement.kind).toBe("placed");
      if (placement.kind !== "placed" || placement.update === null) {
        throw new Error("expected the title edit to produce staged bytes");
      }
      Y.applyUpdate(persisted, placement.update);
      const persistedBlock = persisted
        .getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID))
        .get(0);
      if (!(persistedBlock instanceof Y.XmlElement)) {
        throw new Error("expected the persisted uiPreviewBlock");
      }
      expect(persistedBlock.getAttribute("title")).toBe("Local title");
      expect(persistedBlock.getAttribute("htmlContent")).toBe(
        "<section>same body</section>",
      );
      expect(
        persisted.getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID)),
      ).toHaveLength(1);
    } finally {
      base.destroy();
      local.destroy();
      seed.destroy();
      fresh.destroy();
      persisted.destroy();
    }
  });

  it("leaves the target intact when an archived unsupported body element is hidden by conversion", () => {
    const base = bodyDoc("source text");
    const local = cloneFromUpdate(Y.encodeStateAsUpdate(base));
    const unsupported = new Y.XmlElement("legacy-widget");
    unsupported.insert(0, [new Y.XmlText("persisted payload")]);
    local
      .getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID))
      .insert(1, [unsupported]);
    const seed = bodyDoc("target text");
    const fresh = cloneFromUpdate(Y.encodeStateAsUpdate(seed));
    const targetBefore = Y.encodeStateAsUpdate(fresh);
    try {
      const placement = stageArtifactBodyReplay(
        ARTIFACT_ID,
        fresh,
        {
          sourceDocGuid: "unsupported-archived-source",
          baseUpdate: Y.encodeStateAsUpdate(base),
          localUpdate: Y.encodeStateAsUpdate(local),
          includedLocalSequence: 0,
        },
        [],
      );

      expect(placement.kind).toBe("unplaced");
      expect(Y.encodeStateAsUpdate(fresh)).toEqual(targetBefore);
      expect(bodyText(fresh)).toContain("target text");
    } finally {
      base.destroy();
      local.destroy();
      seed.destroy();
      fresh.destroy();
    }
  });

  it("refuses a malformed target at install and preserves the mounted body", () => {
    const base = bodyDoc("source text");
    const baseUpdate = Y.encodeStateAsUpdate(base);
    const local = cloneFromUpdate(baseUpdate);
    appendLocalHeading(local);
    const seed = nestedHeadingSeed();
    const seedUpdate = Y.encodeStateAsUpdate(seed);
    const sentUpdates: Uint8Array[] = [];
    const store = createMainThreadBodyDocStore({
      onResidencyChange: () => {},
      onDocRetired: () => {},
      onLocalDocUpdate: (_key, update) => {
        sentUpdates.push(update);
      },
      onLocalAwareness: () => {},
    });
    const mounted = bodyDoc("mounted body");
    const mountedUpdate = Y.encodeStateAsUpdate(mounted);
    const mountedGuid = mounted.guid;
    const targetGuid = seed.guid;
    store.install({
      docKey: ARTIFACT_ID,
      update: mountedUpdate,
      docGuid: mountedGuid,
      seedMode: "full",
      hostStateVector: null,
    });
    const oldFragment = store.fragment(ARTIFACT_ID, ARTIFACT_ID);
    if (oldFragment === null || oldFragment.doc === null) {
      throw new Error("expected the previously mounted body");
    }
    const oldDoc = oldFragment.doc;
    const oldBytes = store.encode(ARTIFACT_ID);
    try {
      expect(targetGuid).not.toBe(mountedGuid);
      expect(() => {
        store.install({
          docKey: ARTIFACT_ID,
          update: seedUpdate,
          docGuid: targetGuid,
          seedMode: "full",
          hostStateVector: null,
          stage: (fresh) => {
            const before = Y.encodeStateAsUpdate(fresh);
            try {
              stageBodyObligation({
                work: new OwedBodyWork(),
                key: ARTIFACT_ID,
                target: {
                  docGuid: targetGuid,
                  attachment: "target-attachment",
                  hold: "target-hold",
                },
                fresh,
                sources: [
                  {
                    cutId: "valid-source-cut",
                    sourceDocGuid: "valid-source-history",
                    baseUpdate,
                    localUpdate: Y.encodeStateAsUpdate(local),
                    includedLocalSequence: 1,
                  },
                ],
                edits: [],
                previous: null,
              });
            } finally {
              expect(Y.encodeStateAsUpdate(fresh)).toEqual(before);
            }
          },
        });
      }).toThrow("Could not place the owed body changes");

      expect(store.fragment(ARTIFACT_ID, ARTIFACT_ID)).toBe(oldFragment);
      expect(store.fragment(ARTIFACT_ID, ARTIFACT_ID)?.doc).toBe(oldDoc);
      expect(store.isResidentDoc(ARTIFACT_ID, oldDoc)).toBe(true);
      expect(store.docGuid(ARTIFACT_ID)).toBe(mountedGuid);
      expect(store.encode(ARTIFACT_ID)).toEqual(oldBytes);
      expect(sentUpdates).toEqual([]);
    } finally {
      base.destroy();
      local.destroy();
      seed.destroy();
      mounted.destroy();
      store.drop(ARTIFACT_ID);
    }
  });

  it.each(["incomplete history", "decoder repair"] as const)(
    "keeps the mounted body when a native-only replay would cause %s",
    (invalidity) => {
      const seed = bodyDoc("mounted body");
      const seedUpdate = Y.encodeStateAsUpdate(seed);
      const writer = cloneFromUpdate(seedUpdate);
      const target = {
        docGuid: "native-body",
        attachment: "native-attachment",
        hold: "native-hold",
      };
      const body = writer.getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID));
      let before = Y.encodeStateVector(writer);
      if (invalidity === "incomplete history") {
        const paragraph = body.get(0);
        const text =
          paragraph instanceof Y.XmlElement ? paragraph.get(0) : null;
        if (!(text instanceof Y.XmlText))
          throw new Error("expected native text");
        text.insert(text.length, " prerequisite");
        before = Y.encodeStateVector(writer);
        text.insert(text.length, " dependent tail");
      } else {
        body.insert(1, [new Y.XmlElement("legacy-widget")]);
      }
      const update = Y.encodeStateAsUpdate(writer, before);
      const sentUpdates: Uint8Array[] = [];
      const store = createMainThreadBodyDocStore({
        onResidencyChange: () => {},
        onDocRetired: () => {},
        onLocalDocUpdate: (_key, bytes) => {
          sentUpdates.push(bytes);
        },
        onLocalAwareness: () => {},
      });
      const grant = {
        docKey: ARTIFACT_ID,
        update: seedUpdate,
        docGuid: target.docGuid,
        seedMode: "full" as const,
        hostStateVector: null,
      };
      try {
        store.install(grant);
        const previous = store.fragment(ARTIFACT_ID, ARTIFACT_ID);
        const previousBytes = store.encode(ARTIFACT_ID);
        expect(() => {
          store.install({
            ...grant,
            stage: (fresh) => {
              stageBodyObligation({
                work: new OwedBodyWork(),
                key: ARTIFACT_ID,
                target,
                fresh,
                sources: [],
                edits: [{ source: target, sequence: 1, update }],
                previous: null,
              });
            },
          });
        }).toThrow(
          invalidity === "incomplete history"
            ? "Cannot stage replay against an incomplete body history"
            : "Cannot decode the body seed without changing it",
        );
        expect(store.fragment(ARTIFACT_ID, ARTIFACT_ID)).toBe(previous);
        expect(store.encode(ARTIFACT_ID)).toEqual(previousBytes);
        expect(sentUpdates).toEqual([]);
      } finally {
        store.drop(ARTIFACT_ID);
        writer.destroy();
        seed.destroy();
      }
    },
  );

  it.each([true, false])(
    "only validates a candidate when carry work is present (%s)",
    (hasCarry) => {
      const seed = bodyDoc("remote text");
      const bodyName = artifactBodyFragmentName(ARTIFACT_ID);
      if (!hasCarry) {
        seed
          .getXmlFragment(bodyName)
          .insert(1, [new Y.XmlElement("legacy-widget")]);
      }
      const commitCalls: string[] = [];
      const store = createMainThreadBodyDocStore({
        prepareCarry: (docKey, _docGuid, candidate) => {
          if (!hasCarry) return undefined;
          candidate
            .getXmlFragment(bodyName)
            .insert(1, [new Y.XmlElement("legacy-widget")]);
          return () => {
            commitCalls.push(docKey);
          };
        },
        onResidencyChange: () => {},
        onDocRetired: () => {},
        onLocalDocUpdate: () => {},
        onLocalAwareness: () => {},
      });
      const update = Y.encodeStateAsUpdate(seed);
      const install = () =>
        store.install({
          docKey: ARTIFACT_ID,
          update,
          docGuid: "target-body",
          seedMode: "full",
          hostStateVector: null,
        });
      try {
        if (hasCarry) {
          expect(install).toThrow(
            "Cannot decode the body seed without changing it",
          );
          expect(store.fragment(ARTIFACT_ID, ARTIFACT_ID)).toBeNull();
        } else {
          install();
          expect(store.encode(ARTIFACT_ID)).toEqual(update);
        }
        expect(commitCalls).toEqual([]);
      } finally {
        store.drop(ARTIFACT_ID);
        seed.destroy();
      }
    },
  );

  it("leaves the target intact when the causal tail omits a prerequisite update", () => {
    const base = bodyDoc("source text");
    const baseUpdate = Y.encodeStateAsUpdate(base);
    const writer = cloneFromUpdate(baseUpdate);
    const paragraph = writer
      .getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID))
      .get(0);
    if (!(paragraph instanceof Y.XmlElement)) {
      throw new Error("expected source paragraph");
    }
    const text = paragraph.get(0);
    if (!(text instanceof Y.XmlText)) {
      throw new Error("expected source text node");
    }
    const updates: Uint8Array[] = [];
    const capture = (update: Uint8Array): void => {
      updates.push(update);
    };
    writer.on("update", capture);
    text.insert(text.length, " prerequisite");
    text.insert(text.length, " dependent tail");
    writer.off("update", capture);
    const dependentUpdate = updates.at(1);
    if (dependentUpdate === undefined) {
      throw new Error("expected the second causal update");
    }

    const seed = bodyDoc("target text");
    const fresh = cloneFromUpdate(Y.encodeStateAsUpdate(seed));
    const targetBefore = Y.encodeStateAsUpdate(fresh);
    try {
      const placement = stageArtifactBodyReplay(
        ARTIFACT_ID,
        fresh,
        {
          sourceDocGuid: "incomplete-causal-source",
          baseUpdate,
          localUpdate: baseUpdate,
          includedLocalSequence: 0,
        },
        [dependentUpdate],
      );

      expect(placement.kind).toBe("unplaced");
      expect(Y.encodeStateAsUpdate(fresh)).toEqual(targetBefore);
      expect(bodyText(fresh)).toContain("target text");
    } finally {
      base.destroy();
      writer.destroy();
      seed.destroy();
      fresh.destroy();
    }
  });
});
