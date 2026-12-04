import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  ChatMigrationRowView,
  type ChatMigrationRetry,
} from "@/components/epic-canvas/chat-migration-row";
import {
  chatMigrationRowState,
  type ChatMigrationRowState,
} from "@/components/epic-canvas/chat-migration-row-state";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import type { ChatMigrationResult } from "@/stores/epics/open-epic/runtime/chat-migration-slice";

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

function stateOf(result: Partial<ChatMigrationResult>): ChatMigrationRowState {
  const state = chatMigrationRowState({ ...DONE, ...result });
  if (state === null) throw new Error("the result shows no row");
  return state;
}

function renderRow(
  state: ChatMigrationRowState,
  retry: Partial<ChatMigrationRetry>,
): ChatMigrationRetry {
  const full: ChatMigrationRetry = {
    available: true,
    pending: false,
    onRetry: vi.fn(),
    ...retry,
  };
  render(<ChatMigrationRowView state={state} retry={full} />);
  return full;
}

function tryAgain(): HTMLElement | null {
  return screen.queryByRole("button", { name: "Try again" });
}

function report(): HTMLElement | null {
  return screen.queryByRole("button", { name: "Report issue" });
}

beforeEach(() => {
  useDesktopDialogStore.setState({ reportIssueAvailable: true });
});

afterEach(() => {
  cleanup();
});

describe("the chat migration row", () => {
  it("shows nothing before a finished result, while only a run is in progress, or after a run that left nothing", () => {
    expect(chatMigrationRowState(null)).toBeNull();
    expect(chatMigrationRowState({ ...DONE, outcome: "updating" })).toBeNull();
    expect(chatMigrationRowState(DONE)).toBeNull();
  });

  it("waiting for the next open says why chats are read-only, with no button", () => {
    renderRow(stateOf({ outcome: "waiting-for-next-open" }), {});

    expect(screen.getByRole("status").textContent).toBe(
      "Some chats are read-only for now. They are updated the next time this task opens after nothing in it has been running or open for a few minutes, or after Traycer restarts on the computer that runs it. While an agent keeps running here, they stay read-only until a restart.",
    );
    expect(tryAgain()).toBeNull();
    expect(report()).toBeNull();
  });

  it("could not finish offers Try again, and Report with the outcome and reason in its code", () => {
    const retry = renderRow(
      stateOf({ outcome: "could-not-finish", reason: "storage" }),
      {},
    );

    expect(screen.getByRole("status").textContent).toContain(
      "Couldn't finish updating this task's chats. The task is still usable.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry.onRetry).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Report issue" }));
    expect(useDesktopDialogStore.getState().reportIssueContext).toEqual({
      title: "Couldn't finish updating this task's chats",
      message:
        "Couldn't finish updating this task's chats. The task is still usable.",
      code: "chat-migration:could-not-finish:storage",
      source: "chat-migration",
    });
  });

  it("unchecked chats offer Try again and Report; chats set aside offer Report only", () => {
    renderRow(
      stateOf({ counts: { ...DONE.counts, unchecked: 3, setAside: 1 } }),
      {},
    );
    expect(screen.getByRole("status").textContent).toContain(
      "3 chats couldn't be checked. 1 chat couldn't be updated.",
    );
    expect(tryAgain()).not.toBeNull();
    expect(report()).not.toBeNull();
    cleanup();

    renderRow(stateOf({ counts: { ...DONE.counts, setAside: 2 } }), {});
    expect(screen.getByRole("status").textContent).toContain(
      "2 chats couldn't be updated.",
    );
    expect(tryAgain()).toBeNull();
    expect(report()).not.toBeNull();
  });

  it("Try again is hidden where the host does not serve it, and disabled while one is out", () => {
    const failed = stateOf({ outcome: "could-not-finish" });
    renderRow(failed, { available: false });
    expect(tryAgain()).toBeNull();
    cleanup();

    renderRow(failed, { pending: true });
    expect(tryAgain()).toHaveProperty("disabled", true);
  });

  it("Report renders only where reporting is available", () => {
    useDesktopDialogStore.setState({ reportIssueAvailable: false });

    renderRow(stateOf({ outcome: "could-not-finish" }), {});

    expect(report()).toBeNull();
  });
});
