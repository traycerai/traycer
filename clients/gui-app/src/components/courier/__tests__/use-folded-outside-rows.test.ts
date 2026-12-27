import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { outsidePost } from "@traycer/protocol/persistence/chat-transcript/outside-activity";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import { skeletonEntry } from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import {
  foldOutsideActivity,
  type FoldedOutsideRows,
} from "@/components/courier/courier-outside-folds";
import {
  ALERTS,
  asListed,
  DAY_ONE,
  draw,
  IDLE,
  outsideRow,
  ownerRow,
  posted,
  priya,
  renderRows,
  turn,
} from "./courier-outside-folds-support";
import { activityArrival } from "@/components/chat/__tests__/chat-activity-navigation-fixtures";
import { userRow } from "@/components/chat/__tests__/chat-messages-old-history-helpers";
import {
  placeChatReaderAnchor,
  placeInActivityLine,
} from "@/components/chat/chat-reader-anchor";
import { readHeldActivity } from "@/components/chat/held-activity";
import type { ChatTimelineReaderAnchorCapture } from "@/components/chat/chat-timeline-follow-latch";
import { outsideTurnEvents } from "@/components/courier/outside-events";
import { useFoldedOutsideRows } from "@/components/courier/use-folded-outside-rows";
import { useRetainActivity } from "@/components/courier/use-retain-activity";
import { createActivityGroupOpenStore } from "@/stores/chats/activity-group-open-store-core";
import type { SavedChatTabScrollState } from "@/stores/chats/chat-tab-state-cache";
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
      useRetainActivity(openStore, folded.lines, folded.targets, null);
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

  it("keeps a held line interactive while a partial index lacks its boundary", () => {
    const store = createActivityGroupOpenStore(null);
    const messages = [
      ownerRow("before", DAY_ONE),
      outsideRow(priya("first", DAY_ONE + 1)),
      outsideRow({ ...priya("second", DAY_ONE + 2), place: ALERTS }),
      ownerRow("six", DAY_ONE + 3),
    ];
    const full = draw(messages, [], asListed);
    const key = full.rows[1].key;
    const partial = draw(messages.slice(1), [], asListed);
    expect(partial.rows[0].key).not.toBe(key);
    const view = renderHook(
      (held: boolean) => {
        const projection = held ? partial : full;
        const opened = useRetainActivity(
          store,
          projection.lines,
          projection.targets,
          held ? full.rows : null,
        );
        return readHeldActivity(full.rows, opened, projection.lines);
      },
      { initialProps: false },
    );
    act(() => store.getState().setOpen(key, true));
    view.rerender(true);
    expect(view.result.current[2].key).toBe(key + ":cards");
    act(() => store.getState().setOpen(key, false));
    expect(view.result.current[2].key).toBe("six");
    view.rerender(false);
    expect(view.result.current[2].key).toBe("six");
  });

  it("does not open another line when a loaded boundary splits the open one", () => {
    const later = activityArrival(4);
    const view = mountRows([middle, later]);
    const first = view.result.current.rows[0].key;
    act(() => view.setOpen(first, true));
    view.rerender([middle, userRow(3, "Earlier question", 103), later]);
    expect(view.result.current.rows).toMatchObject([
      { key: first, activity: { open: true } },
      { activity: { content: { kind: "preview" } } },
      { key: "message-3" },
      { activity: { open: false } },
    ]);
  });

  it.each([false, true])(
    "keeps the top two channels line open=%s through ten arrivals and a returning key",
    (open) => {
      const initial = [
        outsideRow(priya("first", DAY_ONE)),
        outsideRow({ ...priya("second", DAY_ONE + 1), place: ALERTS }),
        ownerRow("six", DAY_ONE + 2),
      ];
      const history = ownerRow("earlier", DAY_ONE - 1);
      const ten = Array.from({ length: 10 }, (_, index) =>
        outsideRow(priya("event-" + String(index), DAY_ONE + 3 + index)),
      );
      const view = mountRows(renderRows(initial, IDLE));
      const first = view.result.current.rows[0].key;
      act(() => view.setOpen(first, true));
      view.rerender(renderRows([history, ...initial], IDLE));
      const changed = view.result.current.rows[1].key;
      expect(changed).not.toBe(first);
      expect(view.result.current.rows[2].key).toBe(changed + ":cards");
      if (!open) act(() => view.setOpen(changed, false));
      view.rerender(renderRows([...initial, ...ten], IDLE));
      expect(view.result.current.rows[0]).toMatchObject({
        key: first,
        activity: { open, line: { name: "2 channels" } },
      });
      expect(view.result.current.rows[open ? 2 : 1].key).toBe("six");
      view.rerender(renderRows([history, ...initial, ...ten], IDLE));
      expect(view.result.current.rows[1]).toMatchObject({
        key: changed,
        activity: { open },
      });
    },
  );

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
    const row = {
      rowId: preview,
      segmentId: null,
      screenTop: -13,
      activity: { key: middle.id, suffix },
    };
    expect(
      view.placements({
        generation: 2,
        reading: {
          row,
          offsetInRow: 45,
          screenOffset: 32,
          blockId: null,
          head: "",
          element: null,
          rowWidth: 700,
        },
        rows: [row],
      }),
    ).toMatchObject([
      { key: after.line + suffix, screenOffset: 32, offsetInRow: 45 },
    ]);
    act(() => view.setOpen(after.line, false));
    expect(view.result.current.rows.map((row) => row.key)).not.toContain(
      middle.id,
    );
  });

  it("keeps only the selected thread open when two posts in a shared cold row load", () => {
    const blocks = [posted("a", DAY_ONE, null), posted("b", DAY_ONE + 1, null)];
    const loaded = draw([turn("t", DAY_ONE, blocks)], [], asListed);
    const rowId = "assistant:t";
    const entry: RowSkeletonEntry = {
      ...skeletonEntry(rowId),
      createdAt: DAY_ONE,
      outside: {
        kind: "work",
        outsideOnly: true,
        posts: blocks.map((block) => {
          if (!block.connectorPost)
            throw new Error("Expected a connector post");
          return outsidePost(
            block.connectorPost,
            block.blockId,
            block.timestamp,
            undefined,
          );
        }),
      },
    };
    const cold = foldOutsideActivity({
      rows: [
        {
          kind: "placeholder",
          ordinal: 0,
          key: rowId,
          entry,
          provenance: "index",
        },
      ],
      skeleton: [entry],
      turnEvents: new Map(),
      opened: new Set(),
    });
    const selected = cold.targets.get("a");
    const first = loaded.targets.get("a");
    const second = loaded.targets.get("b");
    if (!selected || !first || !second)
      throw new Error("Expected both post destinations");
    const store = createActivityGroupOpenStore(null);
    const view = renderHook(
      (folded: FoldedOutsideRows) =>
        useRetainActivity(store, folded.lines, folded.targets, null),
      { initialProps: cold },
    );
    act(() => {
      store.getState().setOpen(selected.line, true);
      store.getState().setOpen(selected.conversation, true);
    });
    view.rerender(loaded);
    expect(view.result.current).toContain(first.conversation);
    expect(view.result.current).not.toContain(second.conversation);
  });

  it("restores the second line when two turns use the same block id", () => {
    const rows = [
      ownerRow("first", DAY_ONE),
      turn("tr1", DAY_ONE + 1, [posted("dup", DAY_ONE + 2, null)]),
      ownerRow("other", DAY_ONE + 3),
      turn("tr2", DAY_ONE + 4, [posted("dup", DAY_ONE + 5, null)]),
    ];
    const prior = draw(rows, [], asListed);
    const key = prior.rows[3].key;
    const saved = {
      mode: "free-scrolling",
      anchorMessageId: key,
      anchorIndex: 3,
      offset: -12,
      activityAnchor: { rowId: "assistant:tr2", part: "dup", cards: false },
    } satisfies SavedChatTabScrollState;
    const place = placeInActivityLine(
      saved,
      prior.targets,
      prior.rows.map((row) => row.key),
    );
    expect(place).toMatchObject({
      anchorMessageId: key,
      anchorIndex: 3,
      offset: -12,
    });
    const erased = draw(rows.slice(0, 3), [], asListed);
    expect(
      placeInActivityLine(
        saved,
        erased.targets,
        erased.rows.map((row) => row.key),
      ),
    ).toBeNull();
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
