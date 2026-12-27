// The support file registers the mocks the other imports must load behind.
import { setupHeldTask, taskHandle } from "./bot-over-settings-test-support";
import {
  dialogState,
  setupDialogChannelsHooks,
  EPIC_ID,
  HOST_ID,
} from "@/components/task-bots/__tests__/bot-settings-dialog-channels-support";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { historyTask } from "@/components/epics/__tests__/history-item-fixture";
import type { ChatDraftTileRef } from "@/stores/epics/canvas/types";
import { NewBotWindow } from "../new-bot-window";
import { listedBotRow } from "./listed-bot-row";
import { computer, setupTaskComputer } from "./task-computer";

const sends = vi.hoisted(() => ({
  draftTaskBot: vi.fn<(taskId: string) => Promise<ChatDraftTileRef>>(),
  sendDraftOnceReady: vi.fn<(draftId: string, permission: string) => void>(),
}));

vi.mock("@/components/ui/agent-spinning-dots", () => ({
  MutedAgentSpinner: () => <span data-testid="spinner" />,
}));
vi.mock("@/hooks/host/use-composer-surface-host-pin", () => ({
  useLandingDraftHostPin: () => ({ resolvedHostId: null }),
}));
vi.mock("@/hooks/home/use-history-query", () => ({
  useHistoryQuery: () => ({
    data: {
      items: [
        historyTask("task-dialog-channels", "Ship the release", {
          permissionRole: "owner",
        }),
      ],
    },
    hasNextPage: false,
    isFetchingNextPage: false,
    isPending: false,
    cloudPagePending: false,
    error: null,
    fetchNextPage: () => undefined,
    refetch: () => Promise.resolve(),
  }),
}));
vi.mock("@/hooks/environment/use-configuration-host-list-query", () => ({
  useConfigurationHostListQuery: () => ({ data: { hosts: [] }, error: null }),
}));
vi.mock("@/lib/bots-in-tasks/start-thread", () => ({
  draftTaskBot: sends.draftTaskBot,
}));
vi.mock("@/hooks/composer/use-send-once-ready", () => ({
  sendDraftOnceReady: sends.sendDraftOnceReady,
}));
vi.mock("@/lib/tab-navigation", () => ({
  activateTabIntent: () => true,
  openEpicTabIntent: (input: { epicId: string }) => input,
}));
vi.mock("@/lib/bots-in-tasks/open-task-pane", () => ({
  openInBotsPane: () => undefined,
}));

setupDialogChannelsHooks();
setupHeldTask();
setupTaskComputer(
  listedBotRow({
    chatId: "listed-bot",
    ownerUserId: "user-1",
    originHostId: HOST_ID,
    title: "Listed Bot",
  }),
);

beforeEach(() => {
  computer.answers = "held";
  sends.draftTaskBot.mockReset().mockResolvedValue({
    type: "chat-draft",
    id: "bot-draft",
    instanceId: "instance-bot-draft",
    hostId: HOST_ID,
    name: "bot",
  });
  sends.sendDraftOnceReady.mockReset();
});

/** Opens the window and chooses the task this window never showed. */
function chooseTask(): void {
  render(
    <QueryClientProvider client={dialogState.queryClient}>
      <NewBotWindow
        environmentId="environment-1"
        message="Look into it"
        opener={null}
        onClose={() => undefined}
      />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Ship the release" }));
}

const sendButton = (): HTMLElement =>
  screen.getByRole("button", { name: "Send" });

describe("NewBotWindow: a task that was never on screen", () => {
  it("starts the bot once, when the task's chats are read", async () => {
    chooseTask();
    fireEvent.click(sendButton());
    expect(sends.draftTaskBot).not.toHaveBeenCalled();

    act(() => computer.release());

    await vi.waitFor(() =>
      expect(sends.sendDraftOnceReady).toHaveBeenCalledOnce(),
    );
    expect(sends.draftTaskBot).toHaveBeenCalledOnce();
    expect(sends.draftTaskBot.mock.calls[0][0]).toBe(EPIC_ID);
  });

  it("gives up 30 seconds after Send, and sends only on another Send", async () => {
    vi.useFakeTimers();
    chooseTask();
    fireEvent.click(sendButton());

    await act(() => vi.advanceTimersByTimeAsync(29_900));

    expect(screen.queryByRole("alert")).toBeNull();
    expect(sendButton().hasAttribute("disabled")).toBe(true);

    await act(() => vi.advanceTimersByTimeAsync(200));

    expect(screen.getByRole("alert").textContent).toBe(
      "Couldn't start this bot. Try again.",
    );
    expect(sendButton().hasAttribute("disabled")).toBe(false);
    expect(
      screen.getByRole("textbox", { name: "First message" }),
    ).toHaveProperty("value", "Look into it");

    act(() => computer.release());
    await act(() => vi.advanceTimersByTimeAsync(100));

    expect(taskHandle().store.getState().chatRecordListAuthoritative).toBe(
      true,
    );
    expect(sends.draftTaskBot).not.toHaveBeenCalled();

    fireEvent.click(sendButton());
    await act(() => vi.advanceTimersByTimeAsync(0));

    expect(sends.draftTaskBot).toHaveBeenCalledOnce();
    expect(sends.sendDraftOnceReady).toHaveBeenCalledOnce();
  });
});
