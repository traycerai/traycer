import {
  phone,
  pendingTask,
  establishingSlot,
  showTask,
} from "./opening-chat-record-box-support";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  answers,
  TooltipProvider,
} from "@/components/chat/composer/__tests__/chat-tile-startup-handoff-test-support";

describe("a new task's opening box", () => {
  it("keeps the dock inert if access fails with a phone draft instead of Stop", async () => {
    phone.active = true;
    onTestFinished(() => {
      phone.active = false;
    });
    const { useStopOnlyDock } =
      await import("@/components/chat/composer/text-only-allow-list");
    const { ComposerSendButton } =
      await import("@/components/home/composer/composer-send-button");
    const { useState } = await import("react");
    function Dock({ failed }: { readonly failed: boolean }) {
      const [dock, setDock] = useState<HTMLDivElement | null>(null);
      useStopOnlyDock(dock, !failed);
      return (
        <TooltipProvider>
          <div data-testid="dock" inert={failed} ref={setDock}>
            <ComposerSendButton
              canSubmit
              attachmentPending={false}
              activeTurnStatus="running"
              stopDisabled={false}
              onStopTurn={vi.fn()}
              disabledHint={null}
              onSubmit={vi.fn()}
            />
          </div>
        </TooltipProvider>
      );
    }
    const view = render(<Dock failed={false} />);
    const queue = screen.getByRole("button", { name: "Queue" });
    const dock = screen.getByTestId("dock");
    expect(queue.closest("[inert]")).not.toBeNull();
    expect(dock.hasAttribute("inert")).toBe(false);
    view.rerender(<Dock failed />);
    expect(queue.closest("[inert]")).toBe(dock);
  });

  it("does not apply a phone confirmation to a different Send in the same opening", async () => {
    phone.active = true;
    onTestFinished(() => {
      phone.active = false;
    });
    answers.showToolbar = true;
    const task = await pendingTask("", 1, null);
    const environment = await establishingSlot(task.ids, task.hostId);
    await showTask({ ...task, environment });
    act(() => {
      vi.advanceTimersByTime(300);
    });
    vi.useRealTimers();
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    const dialog = await screen.findByRole("dialog");
    const {
      useInitialChatHandoffStore,
      selectNewTaskHandoff,
      registerInitialChatHandoff,
    } = await import("@/stores/epics/initial-chat-handoff-store");
    const row = selectNewTaskHandoff(
      useInitialChatHandoffStore.getState(),
      task.ids.epicId,
      task.userId,
    );
    if (!row) throw new Error("Expected this Send");
    act(() => {
      expect(
        registerInitialChatHandoff({
          ...row,
          chatId: task.ids.chatId,
          messageId: crypto.randomUUID(),
          clientActionId: crypto.randomUUID(),
          unsent: true,
        }),
      ).toBe(true);
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Stop" }));
    expect(useInitialChatHandoffStore.getState().openingStops).toHaveLength(0);
  });

  it("confirms the first message across takeover by the named live turn", async () => {
    phone.active = true;
    onTestFinished(() => {
      phone.active = false;
    });
    answers.showToolbar = true;
    const task = await pendingTask("", 1, null);
    const registry = await import("@/lib/registries/chat-session-registry");
    const sessions = registry.getChatSessionRegistry();
    const environment = await establishingSlot(task.ids, task.hostId);
    const dock = await showTask({ ...task, environment });
    act(() => {
      vi.advanceTimersByTime(300);
    });
    vi.useRealTimers();
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    const dialog = await screen.findByRole("dialog");
    const {
      createLegacyChatSessionHarness,
      emitLegacySnapshot,
      emitOpeningTurn,
    } = await import("@/stores/chats/__tests__/chat-session-test-support");
    const { useInitialChatHandoffStore } =
      await import("@/stores/epics/initial-chat-handoff-store");
    const address = {
      ...task.ids,
      userId: task.userId,
      hostId: task.hostId,
      snapshotHostId: task.hostId,
    };
    const chat = createLegacyChatSessionHarness(address);
    onTestFinished(() =>
      sessions.forceRelease(address.epicId, address.chatId, address.hostId),
    );
    const callbacks = chat.callbacks();
    act(() => {
      sessions.acquire({ ...address, scopeKey: "opening" }, () => ({
        ...chat.handle,
        servingHostId: task.hostId,
      }));
      emitLegacySnapshot(callbacks, address, {
        pendingFallback: undefined,
        pendingReturn: undefined,
      });
      emitOpeningTurn(callbacks, address, address.messageId, "live-turn");
      useInitialChatHandoffStore.getState().consume(address);
    });
    dock.takeover(
      vi.fn(() => null),
      "ready",
    );
    expect(chat.sent).toHaveLength(0);
    expect(screen.getByRole("dialog")).toBe(dialog);
    fireEvent.click(within(dialog).getByRole("button", { name: "Stop" }));
    expect(chat.sent).toMatchObject([{ kind: "stop", turnId: "live-turn" }]);
  });

  it("starts from the held text and caret, and writes each edit and the caret back to the Send", async () => {
    const task = await pendingTask("Fix the build", 4, null);
    const { pendingTaskSelection, pendingTaskText } =
      await import("@/stores/home/pending-task");
    await showTask(task);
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

it("shows the connecting call on the reserved opening chat before create answers", async () => {
  answers.showToolbar = true;
  const task = await pendingTask("Fix the build", 4, null);
  const { useVoiceSessionStore, DEFAULT_CALLED_BOT } =
    await import("@/stores/voice/voice-session-store");
  const end = vi.fn();
  onTestFinished(() =>
    useVoiceSessionStore.setState(useVoiceSessionStore.getInitialState(), true),
  );
  act(() => {
    useVoiceSessionStore.setState({
      availability: "live",
      driver: {
        start: vi.fn(),
        startLanding: vi.fn(),
        end,
        setMuted: vi.fn(),
      },
    });
    useVoiceSessionStore
      .getState()
      .sessionConnecting(task.ids.draftId, DEFAULT_CALLED_BOT);
  });
  expect(useVoiceSessionStore.getState().placedFrom).toBeNull();
  await showTask(task);
  expect(await screen.findByTestId("composer-call-bar")).toBeDefined();
  const endButton = screen.getByTestId("composer-call-end");
  await waitFor(() => expect(endButton.closest("[inert]")).toBeNull());
  fireEvent.click(endButton);
  expect(end).toHaveBeenCalledOnce();
  expect(screen.getByTestId("composer-call-state").textContent).toBe(
    "Calling…",
  );
});
