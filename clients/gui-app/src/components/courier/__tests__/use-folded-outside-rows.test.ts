import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { activityArrival } from "@/components/chat/__tests__/chat-activity-navigation-fixtures";
import { userRow } from "@/components/chat/__tests__/chat-messages-old-history-helpers";
import { placeChatReaderAnchor } from "@/components/chat/chat-reader-anchor";
import type { ChatTimelineReaderAnchorCapture } from "@/components/chat/chat-timeline-follow-latch";
import { outsideTurnEvents } from "@/components/courier/outside-events";
import { useFoldedOutsideRows } from "@/components/courier/use-folded-outside-rows";
import { useRetainActivity } from "@/components/courier/use-retain-activity";
import { createActivityGroupOpenStore } from "@/stores/chats/activity-group-open-store-core";
import type { TranscriptListRow } from "@/stores/chats/transcript-list-rows";
import type { ChatMessage } from "@/stores/composer/chat-store";

function mountRows(initialProps: readonly ChatMessage[]) {
  const openStore = createActivityGroupOpenStore(null);
  const hook = renderHook(
    (messages: readonly ChatMessage[]) => {
      const rows = messages.map((model): TranscriptListRow => ({
        kind: "hydrated",
        key: model.id,
        ordinal: null,
        model,
        part: null,
      }));
      const folded = useFoldedOutsideRows({
        enabled: true,
        rows,
        turnEvents: outsideTurnEvents(messages),
        openStore,
        skeleton: undefined,
      });
      useRetainActivity(openStore, folded.lines, folded.targets);
      return folded;
    },
    { initialProps },
  );
  function placements(capture: ChatTimelineReaderAnchorCapture) {
    const { rows, targets } = hook.result.current;
    return placeChatReaderAnchor(
      capture,
      {
        rows,
        listIndex: new Map(rows.map((row, index) => [row.key, index])),
        activityTargets: targets,
      },
      [],
      false,
    );
  }
  return { ...hook, placements, setOpen: openStore.getState().setOpen };
}

describe("keeping an activity line open and the reader in place", () => {
  const middle = activityArrival(2);
  const below = userRow(10, "Still reading here", 200);
  it("keeps a measured row below the line at its offset on expansion, growth and shrinkage", () => {
    const view = mountRows([middle, below]);
    const capture = {
      generation: 1,
      rows: [{ rowId: below.id, segmentId: null, screenTop: -17 }],
      reading: null,
    };
    const before = view.placements(capture);
    expect(before[0]).toMatchObject({ key: below.id, screenOffset: -17 });
    const target = view.result.current.targets.get(middle.id);
    if (!target) throw new Error("Missing the middle conversation");
    act(() => view.setOpen(target.line, true));
    expect(view.result.current.rows.length).toBeGreaterThan(2);
    expect(view.placements(capture)).toEqual(before);
    view.rerender([activityArrival(1), middle, activityArrival(3), below]);
    expect(view.placements(capture)).toEqual(before);
    view.rerender([middle, below]);
    expect(view.placements(capture)).toEqual(before);
  });

  it("retains a pinned conversation and remaps its preview after loading a prior boundary", () => {
    const view = mountRows([middle]);
    const target = view.result.current.targets.get(middle.id);
    if (!target) throw new Error("Missing the middle conversation");
    act(() => {
      view.setOpen(target.line, true);
      view.setOpen(target.conversation, true);
    });
    const preview = view.result.current.rows[1].key;
    const suffix = preview.slice(target.line.length);
    view.rerender([
      userRow(0, "Older question", 80),
      activityArrival(1),
      middle,
      ...[3, 4, 5, 6, 7].map(activityArrival),
    ]);
    const after = view.result.current.targets.get(middle.id);
    if (!after) throw new Error("Missing the rekeyed conversation");
    expect(after.line).not.toBe(target.line);
    expect(view.result.current.rows.map((row) => row.key)).toContain(middle.id);
    expect(
      view.placements({
        generation: 2,
        reading: null,
        rows: [
          {
            rowId: preview,
            segmentId: null,
            screenTop: 32,
            activity: { key: middle.id, suffix },
          },
        ],
      }),
    ).toMatchObject([{ key: after.line + suffix, screenOffset: 32 }]);
    act(() => view.setOpen(after.line, false));
    expect(view.result.current.rows.map((row) => row.key)).not.toContain(
      middle.id,
    );
  });

  it("replaces a hydrated placeholder with its line at the captured position", () => {
    const view = mountRows([middle]);
    expect(
      view.placements({
        generation: 3,
        reading: null,
        rows: [{ rowId: middle.id, segmentId: null, screenTop: 19 }],
      }),
    ).toMatchObject([
      { key: view.result.current.rows[0].key, screenOffset: 19 },
    ]);
  });
});
