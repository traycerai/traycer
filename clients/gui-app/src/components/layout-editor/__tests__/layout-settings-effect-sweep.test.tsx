import { expect, it } from "vitest";
import {
  MINTED_ID_KINDS,
  normalisedMintedIds,
} from "@/components/layout-editor/__tests__/layout-sweep-fixtures";
import { mountSweepWindow } from "@/components/layout-editor/__tests__/layout-sweep-harness";
import { installWindowSweepSuite } from "@/components/layout-editor/__tests__/layout-sweep-run";

/**
 * EVERY LAYOUT SETTING CHANGES THE SAMPLE WORKSPACE COLUMN, in jsdom.
 *
 * Paired with `layout-settings-effect-sweep-task-window.test.tsx` (a task's
 * window) and `layout-settings-effect-sweep-page-census.test.tsx` (registries
 * and the real Settings > Layout page), with the shared sweep runner and
 * disjoint silence lists in `layout-sweep-run.ts`.
 */

installWindowSweepSuite("sample", "sample workspace", () => {
  it("counter-minted ids are the only thing two identical renders differ by", async () => {
    const first = await mountSweepWindow("sample");
    const rawFirst = first.rawHtml();
    first.unmount();
    const second = await mountSweepWindow("sample");
    const rawSecond = second.rawHtml();
    second.unmount();
    // Each kind is stripped only if it is EARNED: it occurs in the column and
    // its values are not the same in two renders of the same tree.
    for (const kind of MINTED_ID_KINDS) {
      const inFirst = new Set(rawFirst.match(kind.pattern) ?? []);
      const inSecond = new Set(rawSecond.match(kind.pattern) ?? []);
      expect(inFirst.size, `${kind.name} occurs`).toBeGreaterThan(0);
      expect(
        [...inFirst].some((id) => !inSecond.has(id)),
        `${kind.name} differs between renders`,
      ).toBe(true);
    }
    // And with them normalised nothing else differs.
    expect(rawFirst === rawSecond).toBe(false);
    expect(
      normalisedMintedIds(rawFirst) === normalisedMintedIds(rawSecond),
    ).toBe(true);
  }, 60_000);
});
