/**
 * `StripNeedsYouScope`'s value is read by every row of the strip, so it keeps
 * its identity until a prompt or a task's row moves: a tab list rebuilt by
 * another tab's change hands the rows nothing new. Driven by the real cloud
 * notification feed; the row is a memoised reader of the real context hook.
 */
import { createElement, memo, type ReactNode } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NotificationFeedModeContext } from "@/lib/notifications/notification-feed-mode-context";
import { useCloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";
import { useStripTaskNeedsYou } from "../strip-needs-you-context";
import { StripNeedsYouScope } from "../strip-needs-you-scope";
import { cloudRow, draftTab, epicTab, tabItem } from "./strip-sections-fixture";

const TASK_TAB = epicTab("epic-1");
const LAYOUT_ITEMS = [tabItem(TASK_TAB)];

/** Called once per render of the row, with how many prompts it read. */
const rowRead = vi.fn<(prompts: number) => void>();

const TaskRow = memo(function TaskRow(): ReactNode {
  rowRead(useStripTaskNeedsYou("epic-1").length);
  return null;
});

function Strip(props: { readonly draftName: string }): ReactNode {
  return createElement(
    NotificationFeedModeContext.Provider,
    { value: "cloud" },
    <StripNeedsYouScope
      controller={{
        headerItemIds: LAYOUT_ITEMS.map((item) => item.id),
        layoutItems: LAYOUT_ITEMS,
        groups: undefined,
        customizations: undefined,
        tabs: [TASK_TAB, draftTab(props.draftName)],
      }}
    >
      <TaskRow />
    </StripNeedsYouScope>,
  );
}

function showPrompts(count: number): void {
  act(() => {
    useCloudNotificationsStore.getState().applySnapshot({
      rows: Array.from({ length: count }, (_, index) =>
        cloudRow({
          entryId: `approval-${String(index)}`,
          at: 1_000 + index,
          epicId: "epic-1",
          entry: { kind: "approval.requested", agentTitle: "Deploy agent" },
        }),
      ),
      summary: {
        totalCount: count,
        unreadCount: count,
        attentionCount: count,
      },
      version: count,
    });
  });
}

beforeEach(() => {
  useCloudNotificationsStore.getState().reset();
  rowRead.mockClear();
});

afterEach(() => {
  cleanup();
  useCloudNotificationsStore.getState().reset();
});

describe("StripNeedsYouScope", () => {
  it("hands its rows the same value through a tab list rebuilt by a draft's change", () => {
    showPrompts(1);
    const view = render(<Strip draftName="Untitled" />);
    view.rerender(<Strip draftName="Fix the build" />);

    expect(rowRead.mock.calls).toEqual([[1]]);
  });

  it("hands its rows a prompt that arrives", () => {
    showPrompts(1);
    render(<Strip draftName="Untitled" />);
    showPrompts(2);

    expect(rowRead.mock.calls).toEqual([[1], [2]]);
  });
});
