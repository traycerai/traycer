import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import {
  mount,
  openOn,
  setWindow,
} from "@/stores/epics/artifact-index/__tests__/use-artifact-index-tree-test-support";
import type { ArtifactIndexTree } from "@/stores/epics/artifact-index/use-artifact-index-tree";
import { usePagedSidebarScrollAnchor } from "../use-paged-sidebar-scroll-anchor";

describe("paged sidebar scroll anchoring", () => {
  it.each([
    { scrollMoved: false, heldOlder: false, topAfterRefresh: 40 },
    { scrollMoved: true, heldOlder: false, topAfterRefresh: 60 },
    { scrollMoved: false, heldOlder: true, topAfterRefresh: 40 },
  ])(
    "handles a moved row with scrollMoved=$scrollMoved and heldOlder=$heldOlder",
    ({ scrollMoved, heldOlder, topAfterRefresh }) => {
      const entries = ["a", "anchor", "b", "c"].map((id, i) =>
        entryOf(id, { kind: "spec", title: String(i) }),
      );
      const refreshed = [
        entries[0],
        { ...entries[2], artifact: { ...entries[2].artifact, title: "1" } },
        { ...entries[1], artifact: { ...entries[1].artifact, title: "2" } },
        entries[3],
      ];
      const initial = openOn(entries);
      const changed = openOn(refreshed);
      const before = mount(initial, new Set());
      const after = mount(changed, new Set());
      setWindow(initial, before.result.current, 0, 4);
      setWindow(changed, after.result.current, 0, 4);

      const row = before.result.current.rowAt(1);
      if (row?.kind !== "artifact") throw new Error("missing scroll anchor");
      expect(after.result.current.rowAt(2)?.key).toBe(row.key);

      const scroller = document.createElement("div");
      scroller.dataset.pagedViewport = "";
      scroller.scrollTop = 20;
      const list = document.createElement("div");
      const element = document.createElement("div");
      element.dataset.rowKey = row.key;
      scroller.append(list);
      list.append(element);
      vi.spyOn(scroller, "getBoundingClientRect").mockReturnValue(
        new DOMRect(0, 0, 100, 40),
      );
      vi.spyOn(list, "getBoundingClientRect").mockImplementation(
        () => new DOMRect(0, -scroller.scrollTop, 100, 80),
      );
      let index = 1;
      vi.spyOn(element, "getBoundingClientRect").mockImplementation(
        () => new DOMRect(0, 20 * index - scroller.scrollTop, 100, 20),
      );

      const current = before.result.current;
      const loaded = new Map(current.layout.loadedByKey);
      const place = loaded.get(row.key);
      if (place === undefined) throw new Error("Missing loaded scroll anchor");
      loaded.set(row.key, { ...place, current: !heldOlder });
      const drawn: ArtifactIndexTree = {
        ...current,
        layout: { ...current.layout, loadedByKey: loaded },
      };
      const ref = { current: list };
      const hook = renderHook(
        ({ tree }) =>
          usePagedSidebarScrollAnchor(ref, tree, true, "[data-paged-viewport]"),
        { initialProps: { tree: drawn } },
      );

      // A wheel or scrollbar move updates scrollTop before dispatching scroll.
      if (scrollMoved) scroller.scrollTop = 60;
      index = 2;
      hook.rerender({ tree: after.result.current });
      expect(scroller.scrollTop).toBe(topAfterRefresh);
    },
  );
});
