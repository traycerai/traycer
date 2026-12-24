/**
 * The message box of a new task's opening record (`OpeningChatRecordDock`)
 * starts from the text and caret the Send holds for its task, and writes each
 * edit and caret move back to that memory, which a box that mounts again, or a
 * task moved to new ids, reads. Setup: `chat-tile-startup-handoff-test-support`.
 */
import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import {
  installChatTileStartupHandoffHooks,
  queryClient,
  TILE,
  TooltipProvider,
} from "@/components/chat/composer/__tests__/chat-tile-startup-handoff-test-support";

installChatTileStartupHandoffHooks();

// The box's folder controls read the host; they are no part of what is held.
vi.mock(
  "@/components/epic-canvas/renderers/chat-tile-opening-body",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/epic-canvas/renderers/chat-tile-opening-body")
    >()),
    OpeningWorkspaceControls: () => null,
  }),
);

/** A Send of a new task under way, with the box's text and caret as the Send holds them. */
async function pendingTask(text: string, caret: number) {
  const { PendingTask, holdPendingTaskSelection, holdPendingTaskText } =
    await import("@/stores/home/pending-task");
  const fixture = await import("@/stores/home/__tests__/sending-draft-fixture");
  const { registerInitialChatHandoff } =
    await import("@/stores/epics/initial-chat-handoff-store");
  const content = fixture.textDocument("hello");
  const pending = new PendingTask(`draft-${crypto.randomUUID()}`, () => {
    // The box is not given back in these cases.
  });
  const base = fixture.sendingBeginInput(content);
  // The press saves its record as the Send does, which also opens the task.
  expect(
    pending.begin({
      ...base,
      saveHandoff: (ids) =>
        registerInitialChatHandoff({
          hostId: fixture.SENDING_HOST_ID,
          userId: fixture.SENDING_USER_ID,
          epicId: ids.epicId,
          chatId: ids.chatId,
          content,
          settings: base.launch.settings,
          worktreeIntent: null,
          placement: null,
          opensNewTask: true,
          messageId: ids.messageId,
          clientActionId: ids.clientActionId,
          createdAt: 1,
          unsent: true,
        }),
    }),
  ).toBe(true);
  const reservation = (
    await import("@/stores/home/pending-task")
  ).taskReservationsSnapshot();
  const ids = [...reservation.values()][0];
  holdPendingTaskText(ids.epicId, fixture.textDocument(text));
  holdPendingTaskSelection(ids.epicId, { from: caret, to: caret });
  return {
    ids,
    hostId: fixture.SENDING_HOST_ID,
    userId: fixture.SENDING_USER_ID,
  };
}

describe("a new task's opening box", () => {
  it("starts from the held text and caret, and writes each edit and the caret back to the Send", async () => {
    const task = await pendingTask("Fix the build", 4);
    const { OpeningChatRecordDock } =
      await import("@/components/epic-canvas/surface-host/opening-chat-record");
    const { pendingTaskSelection, pendingTaskText } =
      await import("@/stores/home/pending-task");
    const { ThemeProvider } = await import("@/providers/theme-provider");
    render(
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          <TooltipProvider delayDuration={0}>
            <OpeningChatRecordDock
              opening={{
                chat: {
                  userId: task.userId,
                  hostId: task.hostId,
                  epicId: task.ids.epicId,
                  chatId: task.ids.chatId,
                },
                tile: {
                  ...TILE,
                  epicId: task.ids.epicId,
                  chatId: task.ids.chatId,
                },
              }}
              environment={null}
              presented
              focused
              sessionHold="none"
            >
              {null}
            </OpeningChatRecordDock>
          </TooltipProvider>
        </ThemeProvider>
      </QueryClientProvider>,
    );
    const editor = await screen.findByRole("textbox");
    expect(editor.textContent).toContain("Fix the build");

    act(() => {
      editor.focus();
    });
    await userEvent.keyboard("X");

    await waitFor(() =>
      expect(JSON.stringify(pendingTaskText(task.ids.epicId))).toContain(
        "FixX the build",
      ),
    );
    expect(pendingTaskSelection(task.ids.epicId)).toEqual({ from: 5, to: 5 });
  });
});
