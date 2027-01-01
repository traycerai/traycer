import {
  phone,
  pendingTask,
  establishingSlot,
  showTask,
} from "./opening-chat-record-box-support";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  within,
} from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  answers,
  queryClient,
} from "@/components/chat/composer/__tests__/chat-tile-startup-handoff-test-support";

describe("a new task's opening box", () => {
  it("cancels the named turn after a desktop press 266 ms after Send, before the session exists", async () => {
    answers.showToolbar = true;
    const registry = await import("@/lib/registries/chat-session-registry");
    const { hostDispatchIsCurrent } =
      await import("@traycer/protocol/host-transport/dispatch-lifetime");
    const { createLegacyChatStream, emitOpeningTurn } =
      await import("@/stores/chats/__tests__/chat-session-test-support");
    const { snapshot } =
      await import("@/stores/chats/__tests__/held-records-host-fixture");
    const { OpeningIntentStreams } =
      await import("@/providers/opening-intent-streams");
    const { useInitialChatHandoffStore } =
      await import("@/stores/epics/initial-chat-handoff-store");
    const { createLandingAttachmentFixture } =
      await import("@/components/home/__tests__/landing-attachment-fixture");
    const { HostRuntimeContext } = await import("@/lib/host/runtime");
    const host = await import("@/lib/host");
    const { SENDING_HOST_ID: hostId, SENDING_USER_ID: userId } =
      await import("@/stores/home/__tests__/sending-draft-fixture");
    const fixture = await createLandingAttachmentFixture({
      hostId,
      userId,
      token: "test",
      teamEnvironments: [],
    });
    const client = vi
      .spyOn(host, "useHostClient")
      .mockReturnValue(fixture.binding.hostClient);
    onTestFinished(() => {
      client.mockRestore();
      fixture.dispose();
    });
    const wrapper = ({ children }: { readonly children: React.ReactNode }) => (
      <HostRuntimeContext value={fixture.binding}>
        <QueryClientProvider client={queryClient}>
          {children}
        </QueryClientProvider>
      </HostRuntimeContext>
    );
    const chat = createLegacyChatStream();
    const sessions = registry.getChatSessionRegistry();
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const watcher = render(<OpeningIntentStreams navigate={vi.fn()} />, {
      wrapper,
    });
    const task = await pendingTask("", 1, null);
    const { epicId, chatId, messageId } = task.ids;
    const address = { ...task.ids, hostId, userId, snapshotHostId: hostId };
    registry.__setChatStreamClientFactoryForTests(
      (epic, id, callbacks, servingHost) => {
        expect([epic, id, servingHost]).toEqual([epicId, chatId, hostId]);
        return chat.streamClientFactory(epic, id, callbacks);
      },
    );
    onTestFinished(() => {
      registry.__setChatStreamClientFactoryForTests(null);
      sessions.forceRelease(epicId, chatId, hostId);
    });
    const environment = await establishingSlot(task.ids, hostId);
    const dock = await showTask({ ...task, environment });
    vi.setSystemTime(Date.now() + 266);
    const button = screen.getByRole("button", { name: "Stop" });
    expect(button.hasAttribute("data-stop-turn")).toBe(true);
    expect(button.closest("[inert]")).toBeNull();
    fireEvent.pointerDown(button);
    fireEvent.pointerUp(button);
    fireEvent.click(button, { detail: 1 });
    expect(screen.getByRole("button", { name: "Stopping" })).toBe(button);
    expect(sessions.peek(epicId, chatId, hostId)).toBeNull();
    dock.unmount();
    act(() => {
      useInitialChatHandoffStore.getState().markChatCreated(address, chatId);
    });
    const tile = renderHook(
      () => registry.useFollowedChatSessionHandle(epicId, chatId, hostId),
      { wrapper },
    );
    expect(tile.result.current?.store.getState().heldStop?.messageId).toBe(
      messageId,
    );
    const callbacks = chat.callbacks();
    const frame = snapshot({
      rowCount: 0,
      tailFromOrdinal: 0,
      tailMessages: [],
    });
    act(() => {
      callbacks.onConnectionStatus("open", null, null, null);
      callbacks.onWindowedSnapshot({
        ...frame,
        epicId,
        chatId,
        snapshot: {
          ...frame.snapshot,
          chat: { ...frame.snapshot.chat, id: chatId, hostId, userId },
          access: { role: "owner", ownerUserId: userId, canAct: true },
          accessVerdict: { kind: "allowed" },
          publication: { kind: "published" },
          chatRole: { kind: "bot" },
          messageDelivery: {
            messageId,
            revision: 2,
            worktreeIntent: null,
            state: { phase: "preparing" },
          },
        },
      });
      useInitialChatHandoffStore.getState().consume(address);
    });
    expect(chat.sent).toEqual([]);
    act(() => emitOpeningTurn(callbacks, address, messageId, "seed-turn"));
    expect(chat.sent).toMatchObject([
      {
        kind: "stop",
        epicId,
        chatId,
        fromStopButton: true,
        turnId: "seed-turn",
      },
    ]);
    expect(hostDispatchIsCurrent(chat.sent[0])).toBe(true);
    watcher.unmount();
    tile.unmount();
  });

  it("does not offer a previous account's opening Stop", async () => {
    answers.showToolbar = true;
    const task = await pendingTask("", 1, null);
    const { useAuthStore } = await import("@/stores/auth/auth-store");
    const { profile } = useAuthStore.getState();
    const environment = await establishingSlot(task.ids, task.hostId);
    await showTask({ ...task, environment });
    expect(screen.getByRole("button", { name: "Stop" })).toBeDefined();
    act(() => {
      useAuthStore.setState({ profile: null });
    });
    expect(screen.queryByTestId("chat-stop-button")).toBeNull();
    act(() => {
      useAuthStore.setState({ profile });
    });
  });

  it.each(["desktop", "phone", "refused", "edited"] as const)(
    "shows Stopping before the reserved task has a session on %s",
    async (screenType) => {
      phone.active = screenType !== "desktop";
      onTestFinished(() => {
        phone.active = false;
      });
      answers.showToolbar = true;
      const task = await pendingTask(
        "",
        1,
        screenType === "refused" || screenType === "edited" ? screenType : null,
      );
      const environment = await establishingSlot(task.ids, task.hostId);
      await showTask({ ...task, environment });
      const stop = screen.getByRole("button", { name: "Stop" });
      expect(stop.closest("[inert]")).toBeNull();
      if (phone.active) {
        act(() => {
          vi.advanceTimersByTime(299);
        });
        fireEvent.click(stop);
        expect(stop.hasAttribute("disabled")).toBe(true);
        expect(screen.queryByRole("dialog")).toBeNull();
        act(() => {
          vi.advanceTimersByTime(1);
        });
        expect(stop.hasAttribute("disabled")).toBe(false);
        vi.useRealTimers();
      }
      fireEvent.pointerDown(stop);
      fireEvent.click(stop);
      if (phone.active) {
        const dialog = await screen.findByRole("dialog");
        fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
        expect(
          screen.getByRole("button", { name: "Stop" }).hasAttribute("disabled"),
        ).toBe(false);
        fireEvent.click(stop);
        const confirmed = await screen.findByRole("dialog");
        fireEvent.click(
          within(confirmed).getByRole("button", { name: "Stop" }),
        );
      }
      const { useInitialChatHandoffStore } =
        await import("@/stores/epics/initial-chat-handoff-store");
      expect(
        useInitialChatHandoffStore
          .getState()
          .openingStops.some(
            ({ stop }) => stop.target.messageId === task.ids.messageId,
          ),
      ).toBe(true);
      expect(
        screen
          .getByRole("button", { name: "Stopping" })
          .hasAttribute("disabled"),
      ).toBe(true);
    },
  );
});
