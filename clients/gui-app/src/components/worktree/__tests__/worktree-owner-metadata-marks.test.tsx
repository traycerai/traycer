import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorktreeBindingOwnerKind } from "@traycer/protocol/host/worktree-schemas";
import { WorktreeOwnerMetadataTooltip } from "@/components/worktree/worktree-owner-metadata";
import { coolAllEpics } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  BOT_ID,
  BOT_MARK,
  expectSavedLook,
  markCounts,
  MARK_HOST_ID,
  NO_MARK,
  THREAD_ID,
  THREAD_MARK,
  warmMarkTask,
  WORKER_ID,
  WORKER_MARK,
  type MarkCounts,
} from "@/components/task-bots/__tests__/chat-mark-fixture";

/**
 * The owner card's title bar names a chat of the task by its mark: the bot's
 * saved mascot, the thread mark or the worker mark. The task is open in this
 * window but is not the card's surrounding session, so the marks come through
 * the open-task registry. A terminal agent's card has no chat mark.
 */
vi.mock("@/components/worktree/worktree-owner-settings-header", () => ({
  WorktreeOwnerSettingsHeader: () => null,
}));
vi.mock("@/lib/animation/use-motion-enabled", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/animation/use-motion-enabled")>();
  return {
    ...actual,
    useMotionEnabled: () => false,
    useMotionPreference: () => false,
  };
});
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => ({}),
}));
vi.mock("@/hooks/worktree/use-worktree-owner-metadata-query", () => ({
  useWorktreeOwnerMetadata: () => ({
    binding: null,
    worktrees: [],
    workspaces: [],
    isPending: false,
    error: null,
    hostUnavailable: false,
    checkedAt: null,
    isRefreshing: false,
    refresh: () => Promise.resolve(),
  }),
}));
vi.mock("@/hooks/pr/use-owner-pr-references", () => ({
  useOwnerListPrReferences: () => ({
    references: [],
    isPending: false,
    error: false,
    sendRefresh: () => undefined,
  }),
}));

const EPIC_ID = "epic-owner-card-marks";
const OPEN_DELAY_MS = 500;

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  vi.useRealTimers();
});

function openTitleBar(
  ownerId: string,
  ownerKind: WorktreeBindingOwnerKind,
): HTMLElement {
  warmMarkTask(EPIC_ID, MARK_HOST_ID);
  render(
    <WorktreeOwnerMetadataTooltip
      trigger={<button type="button">Row</button>}
      title="Owner title"
      hostId={MARK_HOST_ID}
      epicId={EPIC_ID}
      ownerId={ownerId}
      ownerKind={ownerKind}
      supplementalContent={null}
      side="right"
    />,
  );
  const row = screen.getByRole("button", { name: "Row" });
  fireEvent.pointerEnter(row, { pointerType: "mouse" });
  fireEvent.mouseEnter(row);
  act(() => {
    vi.advanceTimersByTime(OPEN_DELAY_MS);
  });
  return screen.getByTestId(`chat-navigator-hover-title-${ownerId}`);
}

describe("WorktreeOwnerMetadataTooltip title bar", () => {
  it.each<readonly [string, string, MarkCounts]>([
    ["a bot", BOT_ID, BOT_MARK],
    ["a thread", THREAD_ID, THREAD_MARK],
    ["a worker", WORKER_ID, WORKER_MARK],
  ])("shows the mark of %s before its title", (_name, ownerId, expected) => {
    const title = openTitleBar(ownerId, "chat");

    expect(markCounts(title)).toEqual(expected);
    expect(title.textContent).toBe("Owner title");
  });

  it("draws the bot's saved look", () => {
    expectSavedLook(openTitleBar(BOT_ID, "chat"), 14);
  });

  it("shows no chat mark for a terminal agent", () => {
    const title = openTitleBar(BOT_ID, "terminal-agent");

    expect(markCounts(title)).toEqual(NO_MARK);
    expect(title.textContent).toBe("Owner title");
  });
});
