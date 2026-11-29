import * as Y from "yjs";
import { describe, expect, it } from "vitest";
import {
  applyCanvasJson,
  openCanvasLayout,
  readCanvasLayout,
  type CanvasJsonV1,
} from "@traycer/protocol/persistence/epic/canvas-layout";
import { stageArtifactBodyReplay } from "../stage-artifact-body-replay";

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

function stageCanvas(
  baseState: CanvasJsonV1,
  localState: CanvasJsonV1,
  seedState: CanvasJsonV1,
): { readonly pages: readonly string[]; readonly boards: readonly string[] } {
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

describe("stageArtifactBodyReplay canvas ordering", () => {
  it("combines disjoint page and board moves from encoded Y.Doc states", () => {
    const base = canvasState(["A", "B", "C", "D"], ["A", "B", "C", "D"]);
    const local = canvasState(["B", "A", "C", "D"], ["B", "A", "C", "D"]);
    const seed = canvasState(["A", "B", "D", "C"], ["A", "B", "D", "C"]);

    expect(stageCanvas(base, local, seed)).toEqual({
      pages: ["B", "A", "D", "C"],
      boards: ["B", "A", "D", "C"],
    });
  });

  it("uses the later local overlapping move while retaining seed-only page and board IDs", () => {
    const base = canvasState(["A", "B", "C"], ["A", "B", "C"]);
    const local = canvasState(["B", "A", "C"], ["B", "A", "C"]);
    const seed = canvasState(["A", "C", "B", "D"], ["A", "C", "B", "D"]);

    expect(stageCanvas(base, local, seed)).toEqual({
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
      pages: ["B", "A", "E", "D"],
      boards: ["B", "A", "E", "D"],
    });
  });
});
