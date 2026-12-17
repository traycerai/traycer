import { describe, expect, it } from "vitest";
import {
  EPIC_INDEX_MAX_OPAQUE_VALUE_LENGTH,
  epicIndexSelectionPositionKey,
  epicIndexSummarizeSubtreesRequestSchema,
  type EpicIndexSelection,
} from "@traycer/protocol/host/epic/index-questions";
import { epicIndexExportSelectionOpenRequestSchemaV10 } from "@traycer/protocol/host/epic/index-export";
import {
  EPIC_INDEX_PIN_FRAME_TARGET_BYTES,
  type EpicIndexPosition,
} from "@traycer/protocol/host/epic/index-subscribe";
import {
  artifactIndexAllSelected,
  artifactIndexOnlySelected,
  artifactIndexSelectedCount,
  artifactIndexSelectionReducer as reduce,
  createArtifactIndexSelection,
  isArtifactIndexRowSelected,
  type ArtifactSelectionLevel,
} from "../artifact-index-selection";

const EPIC = "epic-selection";
const ROOT: EpicIndexPosition = { kind: "root" };
const ROOT_KEY = epicIndexSelectionPositionKey(ROOT);
const ROOT_CHAIN = [ROOT_KEY];
const CURSOR = "\0".repeat(EPIC_INDEX_MAX_OPAQUE_VALUE_LENGTH);

function summary(selection: EpicIndexSelection) {
  return { epicId: EPIC, selection, cursor: CURSOR };
}

function exported(selection: EpicIndexSelection) {
  return {
    epicId: EPIC,
    selection: { kind: "selection", selection, includeNested: false },
  };
}

function size(value: object): number {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}

function rootLevel(artifactCount: number | null): ArtifactSelectionLevel {
  return {
    position: ROOT,
    chain: ROOT_CHAIN,
    artifactCount,
    complete: false,
    allRowsCurrent: false,
  };
}

function inLayout(
  levels: readonly ArtifactSelectionLevel[],
  rows: ReadonlyMap<string, readonly string[]>,
) {
  return {
    type: "layout" as const,
    layout: {
      levels: new Map(
        levels.map((level) => [
          epicIndexSelectionPositionKey(level.position),
          level,
        ]),
      ),
      rows,
      retainMissing: false,
      emptyPositions: new Set<string>(),
    },
  };
}

describe("artifact index selection", () => {
  it("accepts a toggle at the full continuation limit and preserves every indicator after a refusal", () => {
    const initial = reduce(
      createArtifactIndexSelection(EPIC),
      inLayout([rootLevel(24_000)], new Map()),
    );
    const prototype = "é";
    const padding =
      EPIC_INDEX_PIN_FRAME_TARGET_BYTES -
      size(
        summary({
          positions: [],
          include: [prototype],
          exclude: [],
        }),
      );
    const id = prototype + "x".repeat(padding);
    const exact = reduce(initial, { type: "toggle", id, chain: ROOT_CHAIN });

    expect(size(summary(exact.selection))).toBe(
      EPIC_INDEX_PIN_FRAME_TARGET_BYTES,
    );
    expect(
      epicIndexSummarizeSubtreesRequestSchema.safeParse(
        summary(exact.selection),
      ).success,
    ).toBe(true);
    expect(
      epicIndexExportSelectionOpenRequestSchemaV10.safeParse(
        exported(exact.selection),
      ).success,
    ).toBe(true);

    const oversizedId = id + "x";
    expect(
      size(summary({ positions: [], include: [oversizedId], exclude: [] })),
    ).toBe(EPIC_INDEX_PIN_FRAME_TARGET_BYTES + 1);
    expect(
      reduce(initial, { type: "toggle", id: oversizedId, chain: ROOT_CHAIN }),
    ).toBe(initial);

    const refused = reduce(exact, {
      type: "toggle",
      id: "second",
      chain: ROOT_CHAIN,
    });
    expect(refused).toBe(exact);
    expect(isArtifactIndexRowSelected(refused, "second", ROOT_KEY)).toBe(false);
    expect(isArtifactIndexRowSelected(refused, id, ROOT_KEY)).toBe(true);
    expect(artifactIndexSelectedCount(refused)).toBe(1);
    expect(artifactIndexOnlySelected(refused, 1)).toEqual({ artifactId: id });
    expect(artifactIndexAllSelected(refused)).toBe(false);
  });

  it("selects all laid-out offsets at exact fit and keeps the previous pick one byte over", () => {
    const root = rootLevel(24_000);
    const position: EpicIndexPosition = { kind: "artifact", artifactId: "p" };
    const padding =
      EPIC_INDEX_PIN_FRAME_TARGET_BYTES -
      size(
        summary({
          positions: [position, ROOT],
          include: [],
          exclude: [],
        }),
      );
    const exactPosition = {
      ...position,
      artifactId: "p" + "x".repeat(padding),
    };
    const overPosition = {
      ...exactPosition,
      artifactId: exactPosition.artifactId + "x",
    };
    const level = (child: EpicIndexPosition): ArtifactSelectionLevel => ({
      position: child,
      chain: [ROOT_KEY, epicIndexSelectionPositionKey(child)],
      artifactCount: 3,
      complete: false,
      allRowsCurrent: false,
    });
    const start = reduce(
      createArtifactIndexSelection(EPIC),
      inLayout([root], new Map()),
    );
    const picked = reduce(start, {
      type: "toggle",
      id: "picked",
      chain: ROOT_CHAIN,
    });
    const atLimit = reduce(
      picked,
      inLayout([root, level(exactPosition)], new Map()),
    );
    const exact = reduce(atLimit, { type: "selectAll" });

    expect(size(summary(exact.selection))).toBe(
      EPIC_INDEX_PIN_FRAME_TARGET_BYTES,
    );
    expect(
      epicIndexSummarizeSubtreesRequestSchema.safeParse(
        summary(exact.selection),
      ).success,
    ).toBe(true);
    expect(
      epicIndexExportSelectionOpenRequestSchemaV10.safeParse(
        exported(exact.selection),
      ).success,
    ).toBe(true);
    expect(exact.selection.include).toEqual([]);
    expect(artifactIndexAllSelected(exact)).toBe(true);
    expect(artifactIndexSelectedCount(exact)).toBe(24_003);

    expect(
      size(
        summary({ positions: [overPosition, ROOT], include: [], exclude: [] }),
      ),
    ).toBe(EPIC_INDEX_PIN_FRAME_TARGET_BYTES + 1);
    const over = reduce(
      picked,
      inLayout([root, level(overPosition)], new Map()),
    );
    const refused = reduce(over, { type: "selectAll" });
    expect(refused).toBe(over);
    expect(refused.selection).toBe(picked.selection);
    expect(isArtifactIndexRowSelected(refused, "picked", ROOT_KEY)).toBe(true);
    expect(isArtifactIndexRowSelected(refused, "unchecked", ROOT_KEY)).toBe(
      false,
    );
    expect(artifactIndexAllSelected(refused)).toBe(false);
    expect(artifactIndexSelectedCount(refused)).toBe(1);
  });

  it("keeps the wire object and last count across a re-read, then uses the fresh level count", () => {
    const start = reduce(
      createArtifactIndexSelection(EPIC),
      inLayout([rootLevel(2)], new Map()),
    );
    const selected = reduce(start, { type: "selectAll" });
    const loading = reduce(selected, inLayout([rootLevel(null)], new Map()));
    const fresh = reduce(loading, inLayout([rootLevel(1)], new Map()));

    expect(loading.selection).toBe(selected.selection);
    expect(artifactIndexSelectedCount(loading)).toBe(2);
    expect(fresh.selection).toBe(selected.selection);
    expect(artifactIndexSelectedCount(fresh)).toBe(1);
    expect(artifactIndexOnlySelected(fresh, 1)).toEqual({ position: ROOT });
  });

  it("retains an expanded level's count until its new subscription can draw it again", () => {
    const position: EpicIndexPosition = {
      kind: "artifact",
      artifactId: "child",
    };
    const child: ArtifactSelectionLevel = {
      position,
      chain: [ROOT_KEY, epicIndexSelectionPositionKey(position)],
      artifactCount: 5,
      complete: false,
      allRowsCurrent: false,
    };
    const start = reduce(
      createArtifactIndexSelection(EPIC),
      inLayout([rootLevel(2), child], new Map()),
    );
    const selected = reduce(start, { type: "selectAll" });
    const partial = reduce(
      selected,
      inLayout([{ ...rootLevel(3), allRowsCurrent: false }], new Map()),
    );
    expect(partial.selection).toBe(selected.selection);
    expect(artifactIndexSelectedCount(partial)).toBe(8);
    const complete = reduce(
      partial,
      inLayout([{ ...rootLevel(3), allRowsCurrent: true }], new Map()),
    );
    expect(complete.selection.positions).toEqual([ROOT]);
    expect(artifactIndexSelectedCount(complete)).toBe(3);
  });

  it("leaves the surviving id to the summary when a level selection has an exclusion", () => {
    const start = reduce(
      createArtifactIndexSelection(EPIC),
      inLayout([rootLevel(2)], new Map()),
    );
    const selected = reduce(start, { type: "selectAll" });
    const excluded = reduce(selected, {
      type: "toggle",
      id: "first",
      chain: ROOT_CHAIN,
    });
    expect(artifactIndexSelectedCount(excluded)).toBe(1);
    expect(artifactIndexOnlySelected(excluded, 1)).toBeNull();
  });

  it("drops a formerly expanded branch when the current opener confirms it is empty", () => {
    const position: EpicIndexPosition = {
      kind: "artifact",
      artifactId: "parent",
    };
    const key = epicIndexSelectionPositionKey(position);
    const child: ArtifactSelectionLevel = {
      position,
      chain: [ROOT_KEY, key],
      artifactCount: 1,
      complete: true,
      allRowsCurrent: true,
    };
    const root = rootLevel(700);
    const start = reduce(
      createArtifactIndexSelection(EPIC),
      inLayout([root, child], new Map()),
    );
    const selected = reduce(start, { type: "selectAll" });
    const partial = inLayout([root], new Map());
    const answered = reduce(selected, {
      ...partial,
      layout: { ...partial.layout, emptyPositions: new Set([key]) },
    });
    expect(answered.selection.positions).toEqual([ROOT]);
    expect(artifactIndexSelectedCount(answered)).toBe(700);
  });

  it("keeps a pick when its row is evicted, follows a seen move, and drops it on collapse", () => {
    const position: EpicIndexPosition = {
      kind: "artifact",
      artifactId: "parent",
    };
    const key = epicIndexSelectionPositionKey(position);
    const child: ArtifactSelectionLevel = {
      position,
      chain: [ROOT_KEY, key],
      artifactCount: 1,
      complete: false,
      allRowsCurrent: false,
    };
    const levels = [rootLevel(2), child];
    const initial = reduce(
      createArtifactIndexSelection(EPIC),
      inLayout(levels, new Map()),
    );
    const picked = reduce(initial, {
      type: "toggle",
      id: "child",
      chain: ROOT_CHAIN,
    });
    const evicted = reduce(picked, inLayout(levels, new Map()));
    const moved = reduce(
      evicted,
      inLayout(levels, new Map([["child", child.chain]])),
    );
    const collapsed = reduce(moved, { type: "collapse", positionKey: key });

    expect(evicted.selection).toBe(picked.selection);
    expect(moved.selection).toBe(picked.selection);
    expect(artifactIndexSelectedCount(collapsed)).toBe(0);
    expect(
      artifactIndexSelectedCount(
        reduce(collapsed, inLayout(levels, new Map())),
      ),
    ).toBe(0);
  });

  describe("a level the selection keeps while the layout does not lay it out", () => {
    const mid: EpicIndexPosition = { kind: "artifact", artifactId: "mid" };
    const leaf: EpicIndexPosition = { kind: "artifact", artifactId: "leaf" };
    const MID_KEY = epicIndexSelectionPositionKey(mid);
    const LEAF_KEY = epicIndexSelectionPositionKey(leaf);

    function level(
      position: EpicIndexPosition,
      chain: readonly string[],
    ): ArtifactSelectionLevel {
      return {
        position,
        chain,
        artifactCount: 3,
        complete: false,
        allRowsCurrent: false,
      };
    }

    /** All three levels selected, then the leaf evicted from the layout. */
    function evicted(laidOut: readonly ArtifactSelectionLevel[]) {
      const all = [
        rootLevel(5),
        level(mid, [ROOT_KEY, MID_KEY]),
        level(leaf, [ROOT_KEY, MID_KEY, LEAF_KEY]),
      ];
      const selected = reduce(
        reduce(createArtifactIndexSelection(EPIC), inLayout(all, new Map())),
        { type: "selectAll" },
      );
      return reduce(selected, inLayout(laidOut, new Map()));
    }

    it("keeps a missing level while the nearest level laid out above it has its ancestry, however many levels between are gone", () => {
      const oneGone = evicted([rootLevel(5), level(mid, [ROOT_KEY, MID_KEY])]);
      const twoGone = evicted([rootLevel(5)]);

      expect([...oneGone.positions.keys()]).toContain(LEAF_KEY);
      expect([...twoGone.positions.keys()]).toEqual(
        expect.arrayContaining([MID_KEY, LEAF_KEY]),
      );
      expect(twoGone.selection.positions).toContainEqual(leaf);
    });

    it("drops a missing level, and a pick made in it, when the nearest level laid out above it has other ancestry", () => {
      const all = [
        rootLevel(5),
        level(mid, [ROOT_KEY, MID_KEY]),
        level(leaf, [ROOT_KEY, MID_KEY, LEAF_KEY]),
      ];
      const picked = reduce(
        reduce(createArtifactIndexSelection(EPIC), inLayout(all, new Map())),
        { type: "toggle", id: "row", chain: all[2].chain },
      );
      const reparented = reduce(
        picked,
        inLayout(
          [rootLevel(5), level(mid, [ROOT_KEY, "other", MID_KEY])],
          new Map(),
        ),
      );

      expect(picked.picks.has("row")).toBe(true);
      expect(reparented.positions.has(LEAF_KEY)).toBe(false);
      expect(reparented.picks.has("row")).toBe(false);
      expect(reparented.selection.include).toEqual([]);
    });

    it("submits the kept levels and the excluded row after two ancestors are evicted", () => {
      const all = [
        rootLevel(5),
        level(mid, [ROOT_KEY, MID_KEY]),
        level(leaf, [ROOT_KEY, MID_KEY, LEAF_KEY]),
      ];
      const selected = reduce(
        reduce(createArtifactIndexSelection(EPIC), inLayout(all, new Map())),
        { type: "selectAll" },
      );
      const bare = reduce(selected, inLayout([rootLevel(5)], new Map()));
      const toggled = reduce(bare, {
        type: "toggle",
        id: "row",
        chain: all[2].chain,
      });

      expect(toggled.selection.include).toEqual([]);
      expect(toggled.selection.exclude).toEqual(["row"]);
      expect(toggled.selection.positions).toContainEqual(leaf);
    });

    it("takes a toggle in a kept level, and excludes the row from it", () => {
      const state = evicted([rootLevel(5), level(mid, [ROOT_KEY, MID_KEY])]);

      const toggled = reduce(state, {
        type: "toggle",
        id: "row",
        chain: [ROOT_KEY, MID_KEY, LEAF_KEY],
      });

      expect(toggled.selection.exclude).toEqual(["row"]);
      expect(toggled.selection.positions).toContainEqual(leaf);
    });

    it("refuses a toggle in a level neither laid out nor kept", () => {
      const state = evicted([rootLevel(5), level(mid, [ROOT_KEY, MID_KEY])]);

      expect(
        reduce(state, {
          type: "toggle",
          id: "row",
          chain: [ROOT_KEY, "unknown"],
        }),
      ).toBe(state);
    });
  });
});
