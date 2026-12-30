import { createRef } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { LegendList, type LegendListRef } from "@legendapp/list/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { TranscriptListRow } from "@/stores/chats/transcript-list-rows";
import { chatTimelineGetItemType } from "@/components/chat/chat-messages-scroll-helpers";
import { makeMessage } from "./chat-message-fixtures";
import { skeletonEntry } from "./chat-turn-minimap-test-fixtures";
import {
  ITEM_HEIGHT_PX,
  advanceLegendListFrames,
  installLegendListTestClock,
  installLegendListViewportMetrics,
  restoreLegendListTestClock,
  settleLegendList,
} from "./legend-list-test-environment";

beforeEach(() => {
  installLegendListViewportMetrics();
  installLegendListTestClock();
});

afterEach(() => {
  cleanup();
  restoreLegendListTestClock();
});

function row(ordinal: number, loaded: boolean): TranscriptListRow {
  const role = ordinal % 2 === 0 ? "user" : "assistant";
  const key = `message-${ordinal}`;
  if (loaded) {
    return {
      kind: "hydrated",
      key,
      ordinal,
      model: makeMessage(ordinal, role),
      part: null,
    };
  }
  return {
    kind: "placeholder",
    key,
    ordinal,
    entry: skeletonEntry(key, role, null),
    provenance: "index",
  };
}

async function openHistory() {
  const ref = createRef<LegendListRef>();
  const rows = Array.from({ length: 1000 }, (_, index) =>
    row(index, index >= 950),
  );
  const view = (data: TranscriptListRow[]) => (
    <LegendList
      ref={ref}
      data={data}
      estimatedItemSize={90}
      getItemType={chatTimelineGetItemType}
      keyExtractor={(item) => item.key}
      maintainScrollAtEndThreshold={0}
      maintainVisibleContentPosition={{ data: true, size: true }}
      recycleItems={false}
      renderItem={({ item }) => <div data-index={item.key}>{item.key}</div>}
    />
  );
  const { rerender } = render(view(rows));
  await settleLegendList();
  const list = ref.current;
  if (!list) throw new Error("List did not mount");
  return {
    list,
    rows,
    show: (data: TranscriptListRow[]) => rerender(view(data)),
  };
}

it("does not use the last tall placeholder to resize hundreds of unseen rows", async () => {
  const { list, rows, show } = await openHistory();
  // Seven ordinary assistant placeholders and one tall offscreen row.
  act(() => {
    for (let i = 1; i < 14; i += 2) {
      list.setItemSize(rows[i].key, { width: 800, height: ITEM_HEIGHT_PX });
    }
    list.setItemSize(rows[947].key, { width: 800, height: 540 });
  });
  await settleLegendList();
  show(rows.map((item) => ({ ...item })));
  await settleLegendList();
  const height = () => {
    const top = list.getState().positionAtIndex(999);
    if (top === undefined) throw new Error("Missing last row");
    return top + ITEM_HEIGHT_PX;
  };
  const before = height();
  expect(before).toBe(90_450);
  // The page replaces all the other measured assistant placeholders under
  // their original keys. Only the tall one remains in the placeholder pool.
  const page = rows.map((item, i) => (i < 14 ? row(i, true) : item));
  show(page);
  await settleLegendList();
  act(() => {
    for (let index = 1; index < 14; index += 2)
      list.setItemSize(page[index].key, { width: 800, height: ITEM_HEIGHT_PX });
  });
  await settleLegendList();
  show(page.map((item) => ({ ...item })));
  await settleLegendList();
  expect(list.getState().sizeAtIndex(101)).toBeUndefined();
  expect(height()).toBe(before);
});

it("corrects the height of a loaded row above the reader without moving the reader", async () => {
  const { list, rows, show } = await openHistory();
  act(() => {
    void list.scrollToIndex({ index: 200, animated: false });
  });
  await settleLegendList();
  const offset = () => {
    const state = list.getState();
    const top = state.positionByKey(rows[202].key);
    if (top === undefined) throw new Error("Missing anchor");
    return top - state.scroll;
  };
  const before = offset();
  expect(before).toBeGreaterThanOrEqual(0);
  expect(before).toBeLessThan(700);
  show(rows.map((item, i) => (i === 101 || i === 103 ? row(i, true) : item)));
  await settleLegendList();
  act(() => {
    list.setItemSize(rows[103].key, { width: 800, height: ITEM_HEIGHT_PX });
    list.setItemSize(rows[101].key, { width: 800, height: 270 });
  });
  for (let frame = 0; frame < 12; frame++) {
    await advanceLegendListFrames(1);
    expect(offset()).toBe(before);
  }
  expect(list.getState().sizeAtIndex(101)).toBe(270);
  expect(list.getState().getAverageItemSizes().assistant.average).toBe(
    (ITEM_HEIGHT_PX + 270) / 2,
  );
  expect(offset()).toBe(before);
});
