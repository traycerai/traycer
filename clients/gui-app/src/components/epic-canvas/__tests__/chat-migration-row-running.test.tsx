import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { ChatMigrationRowView } from "@/components/epic-canvas/chat-migration-row";
import type { ChatMigrationRetry } from "@/components/epic-canvas/use-chat-migration-retry";
import {
  chatMigrationRowCopy,
  chatMigrationRowState,
  chatMigrationRowStateWhileRunning,
  TASK_STILL_USABLE_COPY,
  type ChatMigrationRowState,
} from "@/components/epic-canvas/chat-migration-row-state";
import {
  TASK_CHATS_UPDATING_SENTENCE,
  TASK_UPDATING_MESSAGE,
} from "@/lib/chats/task-updating-copy";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import type { ChatMigrationResult } from "@/stores/epics/open-epic/runtime/chat-migration-slice";

// The row at the top of a task while a run is going: it says the chats are
// being updated, with a spinner and no button, in place of the last result.

const DONE: ChatMigrationResult = {
  runId: 1,
  quiet: false,
  outcome: "done",
  reason: null,
  kindlessAreUpdating: false,
  exemptChatIds: [],
  uncheckedChatIds: [],
  setAsideChatIds: [],
  counts: { labelled: 4, unchecked: 0, setAside: 0, waiting: 0 },
};

const UPDATING: ChatMigrationRowState = { kind: "updating", progress: null };
const SENTENCE = "This task's chats are still being updated.";

function stateOf(result: Partial<ChatMigrationResult>): ChatMigrationRowState {
  const state = chatMigrationRowState({ ...DONE, ...result }, null);
  if (state === null) throw new Error("the result shows no row");
  return state;
}

const RETRY: ChatMigrationRetry = {
  available: true,
  pending: false,
  onRetry: vi.fn(),
};

beforeEach(() => {
  useDesktopDialogStore.setState({ reportIssueAvailable: true });
});

afterEach(() => {
  cleanup();
});

describe("the row while a run is shown", () => {
  it("replaces nothing, the last result, or a leftovers or could-not-finish state, with updating", () => {
    const states: readonly (ChatMigrationRowState | null)[] = [
      null,
      stateOf({ outcome: "waiting-for-next-open" }),
      stateOf({ outcome: "could-not-finish", reason: "storage" }),
      stateOf({ counts: { ...DONE.counts, unchecked: 2, setAside: 1 } }),
    ];

    for (const state of states) {
      expect(
        chatMigrationRowStateWhileRunning(state, { progress: null }),
      ).toEqual(UPDATING);
    }
  });

  it("keeps the older-computer notice, which nothing can be typed past", () => {
    const older: ChatMigrationRowState = {
      kind: "older-computer",
      hostId: "host-a",
    };

    expect(chatMigrationRowStateWhileRunning(older, { progress: null })).toBe(
      older,
    );
  });

  it("changes nothing while no run is shown", () => {
    const leftovers = stateOf({
      counts: { ...DONE.counts, unchecked: 2, setAside: 0 },
    });
    const older: ChatMigrationRowState = {
      kind: "older-computer",
      hostId: "host-a",
    };

    expect(chatMigrationRowStateWhileRunning(null, null)).toBeNull();
    expect(chatMigrationRowStateWhileRunning(leftovers, null)).toBe(leftovers);
    expect(chatMigrationRowStateWhileRunning(older, null)).toBe(older);
  });

  it("says the sentence, with no Try again and no Report", () => {
    expect(chatMigrationRowCopy(UPDATING)).toEqual({
      text: SENTENCE,
      offersRetry: false,
      report: null,
    });
    expect(TASK_CHATS_UPDATING_SENTENCE).toBe(SENTENCE);
  });

  it("the sentence is the first one of the refused-create message, and the still-usable one is the row's own", () => {
    expect(TASK_UPDATING_MESSAGE).toBe(
      `${SENTENCE} Try again after Traycer restarts on its computer.`,
    );
    expect(TASK_STILL_USABLE_COPY).toBe("The task is still usable.");
    expect(
      chatMigrationRowCopy({ kind: "could-not-finish", reason: null }).text,
    ).toBe(
      `Couldn't finish updating this task's chats. ${TASK_STILL_USABLE_COPY}`,
    );
  });
});

describe("the row's view of updating", () => {
  it("draws the spinner and the sentence, and no button even where Try again is served", () => {
    render(<ChatMigrationRowView state={UPDATING} retry={RETRY} />);

    expect(screen.getByRole("status").textContent).toContain(SENTENCE);
    expect(screen.getByRole("status").getAttribute("data-state")).toBe(
      "updating",
    );
    expect(screen.getByTestId("chat-migration-updating")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Report issue" })).toBeNull();
  });

  it.each([
    stateOf({ outcome: "waiting-for-next-open" }),
    stateOf({ outcome: "could-not-finish", reason: "storage" }),
    stateOf({ counts: { ...DONE.counts, unchecked: 2, setAside: 1 } }),
  ])("draws no spinner for the $kind state", (state) => {
    render(<ChatMigrationRowView state={state} retry={RETRY} />);

    expect(screen.queryByTestId("chat-migration-updating")).toBeNull();
  });
});
