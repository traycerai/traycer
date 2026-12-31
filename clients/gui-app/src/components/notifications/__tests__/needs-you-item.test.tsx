import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { NeedsYouItem } from "@/components/notifications/needs-you-item";
import type { NeedsYouItem as NeedsYouItemData } from "@/stores/notifications/needs-you-items";
import type { MergedNotificationRow } from "@/stores/notifications/merged-notifications";

const ROW: MergedNotificationRow = {
  feedId: "host:approval-1",
  source: "host",
  sourceId: "approval-1",
  createdAt: 1_000,
  readAt: null,
  title: "Approval requested",
  body: "Waiting for approval",
  payload: null,
  hostKind: "approval.requested",
  appLocalKind: null,
  severity: "needs_action",
  outcome: null,
  resolvedAt: null,
  sourceRef: "approval-1",
  originHostId: null,
  category: "task",
};

function buildItem(overrides: Partial<NeedsYouItemData>): NeedsYouItemData {
  return {
    row: ROW,
    reason: "approval",
    ask: "Approval requested",
    taskTitle: "Deploy checkout fix",
    agentTitle: "Deploy agent",
    createdAt: Date.now(),
    ...overrides,
  };
}

describe("<NeedsYouItem />", () => {
  afterEach(() => {
    cleanup();
    coolAllEpics();
  });

  it("renders as one button carrying the reason, and activates on click", () => {
    const onActivate = vi.fn();
    render(
      <NeedsYouItem
        item={buildItem({})}
        onActivate={onActivate}
        onDismiss={null}
      />,
    );

    const button = screen.getByTestId("needs-you-item");
    expect(button.tagName).toBe("BUTTON");
    expect(button.getAttribute("data-needs-you-reason")).toBe("approval");
    expect(button.getAttribute("data-notification-id")).toBe("host:approval-1");
    expect(button.textContent).toContain("Approval requested");
    expect(button.textContent).toContain("Deploy checkout fix · Deploy agent");

    fireEvent.click(button);
    expect(onActivate).toHaveBeenCalledWith(ROW);
  });

  it("gives approval and reply distinct icons, not colour alone", () => {
    const { rerender } = render(
      <NeedsYouItem
        item={buildItem({ reason: "approval" })}
        onActivate={() => undefined}
        onDismiss={null}
      />,
    );
    expect(
      screen
        .getByTestId("needs-you-item")
        .querySelector('[data-status-glyph="approval"]'),
    ).not.toBeNull();

    rerender(
      <NeedsYouItem
        item={buildItem({ reason: "reply" })}
        onActivate={() => undefined}
        onDismiss={null}
      />,
    );
    expect(
      screen
        .getByTestId("needs-you-item")
        .querySelector('[data-status-glyph="interview"]'),
    ).not.toBeNull();
  });

  it("falls back to the task title alone when there is no agent title", () => {
    render(
      <NeedsYouItem
        item={buildItem({ agentTitle: null })}
        onActivate={() => undefined}
        onDismiss={null}
      />,
    );

    const button = screen.getByTestId("needs-you-item");
    expect(button.textContent).toContain("Deploy checkout fix");
    expect(button.textContent).not.toContain("·");
  });

  it("leads a bot's item with its mascot and a needs-you dot", () => {
    warmEpic("epic-1", [chatProjection("bot", { chatKind: "bot" })]);
    const row: MergedNotificationRow = {
      ...ROW,
      payload: { kind: "chat", epicId: "epic-1", chatId: "bot" },
    };
    render(
      <NeedsYouItem
        item={buildItem({ row, reason: "approval" })}
        onActivate={() => undefined}
        onDismiss={null}
      />,
    );

    const mark = screen.getByTestId("notification-chat-mark");
    expect(mark.querySelector('[data-testid="bot-mascot-bot"]')).not.toBeNull();
    expect(
      screen.getByTestId("notification-mark-dot").getAttribute("data-tone"),
    ).toBe("needs-you");
  });

  it("keeps the plain reason glyph for a chat whose task is not open", () => {
    const row: MergedNotificationRow = {
      ...ROW,
      payload: { kind: "chat", epicId: "epic-1", chatId: "bot" },
    };
    render(
      <NeedsYouItem
        item={buildItem({ row })}
        onActivate={() => undefined}
        onDismiss={null}
      />,
    );

    expect(screen.queryByTestId("notification-chat-mark")).toBeNull();
    expect(
      screen
        .getByTestId("needs-you-item")
        .querySelector('[data-status-glyph="approval"]'),
    ).not.toBeNull();
  });

  it("leads a chat's item with the sender's mascot when its task is not open", () => {
    const row: MergedNotificationRow = {
      ...ROW,
      payload: { kind: "chat", epicId: "epic-1", chatId: "bot" },
      chatSender: {
        chatKind: "bot",
        bot: { chatId: "docs-bot", title: "Docs bot", appearance: null },
      },
    };
    render(
      <NeedsYouItem
        item={buildItem({ row })}
        onActivate={() => undefined}
        onDismiss={null}
      />,
    );

    expect(
      screen
        .getByTestId("notification-chat-mark")
        .querySelector('[data-testid="bot-mascot-docs-bot"]'),
    ).not.toBeNull();
  });
});
