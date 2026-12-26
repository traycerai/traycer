import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ChatMigrationRowView } from "@/components/epic-canvas/chat-migration-row";
import type { ChatMigrationRetry } from "@/components/epic-canvas/use-chat-migration-retry";
import {
  chatMigrationRowCopy,
  chatMigrationRowForReadiness,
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
  chatCreateReadiness: "ready",
  uncheckedChatIds: [],
  setAsideChatIds: [],
  counts: { labelled: 4, unchecked: 0, setAside: 0, waiting: 0 },
};

function stateOf(result: Partial<ChatMigrationResult>): ChatMigrationRowState {
  const state = chatMigrationRowState({ ...DONE, ...result }, null);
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
    expect(chatMigrationRowState(null, null)).toBeNull();
    expect(
      chatMigrationRowState({ ...DONE, outcome: "updating" }, null),
    ).toBeNull();
    expect(chatMigrationRowState(DONE, null)).toBeNull();
  });

  it("a task whose own computer runs an older Traycer says so first, with no Try again or Report", () => {
    const state = chatMigrationRowState(
      {
        ...DONE,
        counts: { labelled: 0, unchecked: 2, setAside: 0, waiting: 0 },
      },
      "host-a",
    );

    expect(state).toEqual({ kind: "older-computer", hostId: "host-a" });
    expect(chatMigrationRowState(null, "host-a")).toEqual(state);
    if (state === null) throw new Error("expected the row");
    expect(chatMigrationRowCopy(state)).toEqual({
      text: "This task's computer runs an older Traycer. Update Traycer there to work in this task from here.",
      offersRetry: false,
      report: null,
    });
  });

  it("waiting for the next open says why chats are read-only, with no button", () => {
    renderRow(stateOf({ outcome: "waiting-for-next-open" }), {});

    expect(screen.getByRole("status").textContent).toBe(
      "Some older chats are read-only until the update finishes.",
    );
    expect(tryAgain()).toBeNull();
    expect(report()).toBeNull();
  });

  it.each(["waiting-for-next-open", "done"] as const)(
    "names new chats only while the file holds them, even with %s and no older chats",
    (outcome) => {
      const held = {
        ...DONE,
        outcome,
        chatCreateReadiness: "file-converting",
        counts: { ...DONE.counts, labelled: 0 },
      } as const;
      const row = chatMigrationRowState(held, null);
      const waiting = chatMigrationRowForReadiness(row, held);
      if (!waiting) throw new Error("missing held-file row");
      renderRow(waiting, {});
      expect(screen.getByRole("status").textContent).toBe(
        "New chats and some older ones have to wait until the update finishes.",
      );
      expect(tryAgain()).toBeNull();
      expect(report()).toBeNull();
      for (const chatCreateReadiness of ["ready", "unknown"] as const)
        expect(
          chatMigrationRowForReadiness(row, { ...held, chatCreateReadiness }),
        ).toBe(row);
    },
  );

  it("keeps retry and the older-computer notice ahead of the wait", () => {
    const held = { ...DONE, chatCreateReadiness: "file-converting" } as const;
    for (const state of [
      stateOf({ outcome: "could-not-finish" }),
      chatMigrationRowState(held, "older"),
    ])
      expect(chatMigrationRowForReadiness(state, held)).toBe(state);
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

  const COUNTS = { ...DONE.counts, unchecked: 2 };
  const chat = (
    chatId: string,
    reason: "team" | "no-evidence" | "unreachable",
  ) => ({
    ownerUserId: "owner-1",
    chatId,
    reason,
  });

  it.each([
    ["team", [chat("a", "team")]],
    ["no-evidence", [chat("a", "no-evidence")]],
    ["team and no-evidence", [chat("a", "team"), chat("b", "no-evidence")]],
    ["none visible to this person", []],
  ])(
    "unchecked chats the person sees as %s offer Report only, with no Try again",
    (_name, uncheckedChatIds) => {
      renderRow(stateOf({ counts: COUNTS, uncheckedChatIds }), {});

      expect(screen.getByRole("status").textContent).toContain(
        "2 chats couldn't be checked.",
      );
      expect(tryAgain()).toBeNull();
      expect(report()).not.toBeNull();
    },
  );

  it("an unreachable chat the person sees offers Try again and Report, even beside others", () => {
    const retry = renderRow(
      stateOf({
        counts: COUNTS,
        uncheckedChatIds: [chat("a", "no-evidence"), chat("b", "unreachable")],
      }),
      {},
    );

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry.onRetry).toHaveBeenCalledTimes(1);
    expect(report()).not.toBeNull();
  });

  it("chats set aside offer Report only", () => {
    renderRow(stateOf({ counts: { ...DONE.counts, setAside: 2 } }), {});
    expect(screen.getByRole("status").textContent).toContain(
      "2 chats couldn't be updated.",
    );
    expect(tryAgain()).toBeNull();
    expect(report()).not.toBeNull();
  });

  it.each([
    [
      "unchecked chats",
      { counts: { labelled: 4, unchecked: 3, setAside: 0, waiting: 0 } },
    ],
    [
      "chats set aside",
      { counts: { labelled: 4, unchecked: 0, setAside: 2, waiting: 0 } },
    ],
    ["a run that could not finish", { outcome: "could-not-finish" as const }],
  ])(
    "Report is a labelled button, in the row's outline style, for %s",
    (_name, result) => {
      renderRow(stateOf(result), {});

      const button = report();
      expect(button).not.toBeNull();
      // Its label is visible text, not only an accessible name: an icon-only
      // button has no text of its own.
      expect(button?.textContent.trim()).toBe("Report issue");
      expect(button?.querySelector("svg")).not.toBeNull();
      expect(button?.getAttribute("data-variant")).toBe("outline");
    },
  );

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
