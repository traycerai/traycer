import {
  openOn,
  mount,
  setWindow,
} from "./use-artifact-index-tree-test-support";

import { describe, expect, it } from "vitest";

import { type FakeIndexEntry } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import {
  ROOT_LEVEL,
  entryOf,
  rootEntries,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { indexLevelOf, canonicalIndexLevelKey } from "../artifact-index-store";

describe("useArtifactIndexTree: one expanded row on every page", () => {
  const PAGES = 140;

  /** 14,000 root rows; the one at offset 50 of every page holds a child. */
  function expandedEveryPage(): FakeIndexEntry[] {
    return [
      ...rootEntries(PAGES * 100),
      ...Array.from({ length: PAGES }, (_, page) =>
        entryOf(`k${String(page).padStart(3, "0")}`, {
          parentId: `a${String(page * 100 + 50).padStart(5, "0")}`,
        }),
      ),
    ];
  }

  it("keeps the 140 anchor rows and their levels through a one-row scroll of every page, holding no whole pages around them", () => {
    const opened = openOn(expandedEveryPage());
    const parents = Array.from(
      { length: PAGES },
      (_, page) => `a${String(page * 100 + 50).padStart(5, "0")}`,
    );
    const hook = mount(opened, new Set(parents));

    for (let page = 0; page < PAGES; page += 1) {
      // Twice: the row is loaded by the first, and its child opens by the second.
      for (let again = 0; again < 2; again += 1) {
        const at = hook.result.current.indexOf(ROOT_LEVEL, page * 100 + 50);
        setWindow(opened, hook.result.current, at ?? 0, (at ?? 0) + 1);
      }
    }

    const tree = hook.result.current;
    expect(tree.count).toBe(PAGES * 100 + PAGES);
    for (const [page, id] of parents.entries()) {
      expect(
        tree.rowAt(tree.indexOf(ROOT_LEVEL, page * 100 + 50) ?? -1),
      ).toMatchObject({
        expansionKey: id,
        expanded: true,
      });
    }
    const held = Object.values(opened.session.store.getState().levels).reduce(
      (rows, level) =>
        rows +
        level.ranges.reduce((total, range) => total + range.rows.length, 0),
      0,
    );
    // The cache bound, the pages being read (a page of the root, one row of
    // each child level) and the anchors: not the 14,000 rows of the root.
    expect(held).toBeLessThanOrEqual(12_800 + 400 + PAGES);
    const root = indexLevelOf(
      opened.session.store.getState(),
      canonicalIndexLevelKey(ROOT_LEVEL),
    );
    expect(root?.ranges.length).toBeGreaterThanOrEqual(PAGES);
  });
});
