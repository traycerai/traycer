/**
 * While something else draws in a transcript's place, the list holds its rows
 * unseen until it has them at the heights they are drawn at.
 */
import { act, cleanup, render } from "@testing-library/react";
import { createRef, type RefObject } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { LegendListRef } from "@legendapp/list/react";
import { ChatTimeline } from "@/components/chat/chat-timeline";
import {
  TranscriptShownContext,
  type TranscriptShownListener,
} from "@/components/chat/transcript-shown-context";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { transcriptListRows } from "@/stores/chats/transcript-list-rows";
import { makeMessages } from "./chat-message-fixtures";
import {
  ITEM_HEIGHT_PX,
  advanceLegendListTime,
  installLegendListTestClock,
  installLegendListViewportMetrics,
  restoreLegendListTestClock,
  setLegendListMessageRowHeightOverrides,
  settleLegendList,
} from "./legend-list-test-environment";

const messages = makeMessages(3);

function shownListener(): TranscriptShownListener {
  const listeners = new Set<() => void>();
  let shown = false;
  return {
    mounted: () => undefined,
    shown: () => {
      shown = true;
      listeners.forEach((listener) => listener());
    },
    isShown: () => shown,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

function HeldTimeline(props: {
  readonly listener: TranscriptShownListener;
  readonly listRef: RefObject<LegendListRef | null>;
  readonly selected: boolean;
}) {
  return (
    <TabBodySelectedContext value={props.selected}>
      <TranscriptShownContext value={props.listener}>
        <ChatTimeline
          oldHistory={null}
          rows={transcriptListRows({
            window: null,
            rendered: messages,
            splitLongTurns: true,
            oldHistory: null,
          })}
          taskTitle="held rows"
          backgroundToolBlockIds={new Set()}
          getMessageActions={() => null}
          nextStepActions={null}
          listRef={props.listRef}
          isTranscriptWindowInvalidated={false}
          className="h-full"
          onItemSizeChanged={undefined}
        />
      </TranscriptShownContext>
    </TabBodySelectedContext>
  );
}

function drawRowsAt(height: number): void {
  setLegendListMessageRowHeightOverrides(
    new Map(messages.map((message) => [message.id, height])),
  );
}

/** Loads the list in a tab that is not the front one, so nothing is shown. */
async function loadBehindAnotherTab() {
  const listener = shownListener();
  const listRef = createRef<LegendListRef | null>();
  const view = render(
    <HeldTimeline listener={listener} listRef={listRef} selected={false} />,
  );
  await settleLegendList();
  const list = listRef.current;
  if (list === null) throw new Error("LegendList ref did not mount");
  return {
    listener,
    list,
    select: () =>
      view.rerender(
        <HeldTimeline listener={listener} listRef={listRef} selected />,
      ),
  };
}

describe("ChatTimeline rows held unseen", () => {
  beforeEach(() => {
    installLegendListViewportMetrics();
    installLegendListTestClock();
  });

  afterEach(() => {
    cleanup();
    restoreLegendListTestClock();
  });

  it("shows rows whose half-pixel heights read back a hair short under page zoom", async () => {
    // At 110% zoom a resize reports 487.5 and the row's box reads this.
    drawRowsAt(487.4999694824219);
    const { listener, list, select } = await loadBehindAnotherTab();
    act(() => {
      for (const message of messages)
        list.setItemSize(message.id, { height: 487.5, width: 800 });
    });
    expect(list.getState().sizeAtIndex(0)).toBe(488);

    select();

    expect(listener.isShown()).toBe(true);
  });

  it("holds rows the list has at another height, for two seconds on screen at most", async () => {
    const { listener, list, select } = await loadBehindAnotherTab();
    drawRowsAt(ITEM_HEIGHT_PX * 2);
    await advanceLegendListTime(5_000);
    expect(list.getState().sizeAtIndex(0)).toBe(ITEM_HEIGHT_PX);

    select();
    await advanceLegendListTime(1_900);
    expect(listener.isShown()).toBe(false);

    await advanceLegendListTime(100);
    expect(listener.isShown()).toBe(true);
  });
});
