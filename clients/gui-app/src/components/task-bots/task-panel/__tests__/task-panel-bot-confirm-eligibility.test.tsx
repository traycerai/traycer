/**
 * Eligibility and anchor-hold invariants for Archive/Delete confirmations
 * opened alone from a bot row's menu (`BotLeaveConfirm`).
 */
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  PaneFocusProbeContext,
  PaneSurfaceActivityContext,
} from "@/components/epic-tabs/pane-visibility-context";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import { TooltipsSuppressedProvider } from "@/components/ui/tooltip-wrapper";
import { BotSettingsDialogMount } from "@/components/task-bots/bot-settings-dialog";
import {
  openBotConfirm,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import {
  bot,
  botsListState,
  cleanupBotsListAfterEach,
  EPIC_ID,
  HOST,
  mountBotsList,
  OWNER,
  resetBotsListBeforeEach,
} from "./task-panel-bots-list-test-fixture";

const outgoing = vi.hoisted(() => ({
  archiveChats: vi.fn<() => Promise<unknown>>(),
  deleteChat: vi.fn<() => Promise<unknown>>(),
}));

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (
    await import("@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout")
  ).mockReactVirtual(importOriginal),
);

vi.mock("@/hooks/epic/use-epic-chat-mutations", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/epic/use-epic-chat-mutations")
  >()),
  useEpicArchiveChats: () => ({
    mutateAsync: outgoing.archiveChats,
    isPending: false,
  }),
  useEpicDeleteChatInBatch: () => ({
    mutateAsync: outgoing.deleteChat,
    isPending: false,
  }),
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", async (importOriginal) =>
  (
    await import("@/components/epic-canvas/sidebar/__tests__/chat-tree-host-mocks")
  ).hostClientForHostIdMock(importOriginal),
);

vi.mock(
  "@/hooks/epic/use-task-hosts-view",
  async () =>
    (
      await import("@/components/epic-canvas/sidebar/__tests__/chat-tree-host-mocks")
    ).taskHostsViewMock,
);

vi.mock(
  "@/hooks/pr/use-owner-pr-references",
  async () =>
    (
      await import("@/components/epic-canvas/sidebar/__tests__/chat-tree-host-mocks")
    ).ownerPrReferencesMock,
);

vi.mock(
  "@/hooks/notifications/use-fleet-notification-indicators",
  async (importOriginal) =>
    (
      await import("@/components/epic-canvas/sidebar/__tests__/chat-tree-host-mocks")
    ).notificationIndicatorsMock(importOriginal),
);

const FULL_MANIFEST = {
  "epic.createChat": { major: 1, minor: 6 },
  "epic.setChatArchived": { major: 1, minor: 1 },
  "epic.deleteChat": { major: 1, minor: 2 },
  "epic.renameChat": { major: 1, minor: 1 },
};

function epicHandle() {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  return handle;
}

function setPermissionRole(role: "owner" | "editor" | null): void {
  const handle = epicHandle();
  act(() => {
    handle.store.setState({ permissionRole: role });
  });
}

function updateBotRecord(chatId: string, patch: Partial<ChatProjection>): void {
  const handle = epicHandle();
  act(() => {
    handle.store.setState((state) => ({
      chats: {
        ...state.chats,
        byId: {
          ...state.chats.byId,
          [chatId]: { ...state.chats.byId[chatId], ...patch },
        },
      },
    }));
  });
}

function removeBotRecord(chatId: string): ChatProjection {
  const handle = epicHandle();
  const removed = handle.store.getState().chats.byId[chatId];
  act(() => {
    handle.store.setState((state) => {
      const rest = Object.fromEntries(
        Object.entries(state.chats.byId).filter(([id]) => id !== chatId),
      );
      return {
        chats: {
          ...state.chats,
          allIds: state.chats.allIds.filter((id) => id !== chatId),
          byId: rest,
        },
      };
    });
  });
  return removed;
}

function restoreBotRecord(chat: ChatProjection): void {
  const handle = epicHandle();
  act(() => {
    handle.store.setState((state) => ({
      chats: {
        ...state.chats,
        allIds: [...state.chats.allIds, chat.id],
        byId: {
          ...state.chats.byId,
          [chat.id]: chat,
        },
      },
    }));
  });
}

function markSetAside(chatId: string): void {
  const handle = epicHandle();
  act(() => {
    handle.store.setState({
      chatMigration: {
        generation: "generation-1",
        seq: 1,
        result: {
          runId: 1,
          quiet: false,
          outcome: "done",
          reason: null,
          kindlessAreUpdating: false,
          chatCreateReadiness: "ready",
          uncheckedChatIds: [],
          setAsideChatIds: [{ ownerUserId: OWNER, chatId }],
          counts: {
            labelled: 0,
            unchecked: 0,
            setAside: 1,
            waiting: 0,
          },
        },
        lastFinished: null,
      },
    });
  });
}

async function openConfirmFromRow(
  botId: string,
  view: "archive" | "delete",
): Promise<HTMLElement> {
  const user = userEvent.setup();
  await user.click(screen.getByTestId(`epic-sidebar-more-${botId}`));
  await user.click(
    await screen.findByTestId(`task-panel-bot-${view}-${botId}`),
  );
  return screen.findByRole("dialog");
}

function SurfacePane(props: {
  readonly focused: boolean;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <PaneFocusProbeContext.Provider value={() => props.focused}>
      <PaneSurfaceActivityContext.Provider
        value={{ visible: true, focused: props.focused }}
      >
        {props.children}
      </PaneSurfaceActivityContext.Provider>
    </PaneFocusProbeContext.Provider>
  );
}

beforeEach(() => {
  resetBotsListBeforeEach();
  outgoing.archiveChats.mockReset();
  outgoing.deleteChat.mockReset();
  outgoing.archiveChats.mockResolvedValue([
    { status: "fulfilled", value: { updated: true, outcome: "applied" } },
  ]);
  outgoing.deleteChat.mockResolvedValue({
    deleted: true,
    publicationChatId: null,
  });
  resetNegotiatedManifests();
  recordNegotiatedHostManifest(HOST, FULL_MANIFEST);
});

afterEach(() => {
  cleanupBotsListAfterEach();
  resetNegotiatedManifests();
});

describe("row-opened bot leave confirmation eligibility", () => {
  it.each(["archive", "delete"] as const)(
    "closes an open %s confirm when permissionRole becomes null so no write can dispatch",
    async (view) => {
      mountBotsList([bot("a", 20), bot("b", 10)]);
      await openConfirmFromRow("a", view);

      setPermissionRole(null);

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(useBotSettingsDialogStore.getState().target).toBeNull();
      expect(outgoing.archiveChats).not.toHaveBeenCalled();
      expect(outgoing.deleteChat).not.toHaveBeenCalled();
    },
  );

  it("closes an open archive confirm when bot ownership transfers away", async () => {
    mountBotsList([bot("a", 20), bot("b", 10)]);
    await openConfirmFromRow("a", "archive");

    updateBotRecord("a", { userId: "other-user", ownedByViewer: false });

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(useBotSettingsDialogStore.getState().target).toBeNull();
    expect(outgoing.archiveChats).not.toHaveBeenCalled();
  });

  it.each(["archive", "delete"] as const)(
    "clears the target when the bot record disappears and does not reopen the %s confirm when it returns",
    async (view) => {
      mountBotsList([bot("a", 20), bot("b", 10)]);
      await openConfirmFromRow("a", view);

      const removed = removeBotRecord("a");

      await waitFor(() =>
        expect(useBotSettingsDialogStore.getState().target).toBeNull(),
      );
      expect(screen.queryByRole("dialog")).toBeNull();

      restoreBotRecord(removed);

      expect(screen.queryByRole("dialog")).toBeNull();
      expect(useBotSettingsDialogStore.getState().target).toBeNull();
    },
  );

  it.each(["archive", "delete"] as const)(
    "closes an open %s confirm when the bot is archived",
    async (view) => {
      mountBotsList([bot("a", 20), bot("b", 10)]);
      await openConfirmFromRow("a", view);

      updateBotRecord("a", { archivedAt: 100 });

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(useBotSettingsDialogStore.getState().target).toBeNull();
    },
  );

  it.each(["archive", "delete"] as const)(
    "closes an open %s confirm when the bot is marked set aside",
    async (view) => {
      mountBotsList([{ ...bot("a", 20), chatKind: undefined }, bot("b", 10)]);
      await openConfirmFromRow("a", view);

      markSetAside("a");

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(useBotSettingsDialogStore.getState().target).toBeNull();
    },
  );

  it.each(["archive", "delete"] as const)(
    "closes an open %s confirm when a host-less bot is marked set aside on the session host",
    async (view) => {
      mountBotsList([
        { ...bot("a", 20), hostId: null, chatKind: undefined },
        bot("b", 10),
      ]);
      await openConfirmFromRow("a", view);

      markSetAside("a");

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(useBotSettingsDialogStore.getState().target).toBeNull();
      expect(outgoing.archiveChats).not.toHaveBeenCalled();
      expect(outgoing.deleteChat).not.toHaveBeenCalled();
    },
  );
});

describe("row-opened bot leave confirmation anchor hold", () => {
  it("releases the anchor hold once when Cancel closes the confirm on a single surface", async () => {
    mountBotsList([bot("a", 20), bot("b", 10)]);
    const opener = screen.getByTestId("epic-sidebar-more-a");
    const release = vi.fn();

    act(() => {
      openBotConfirm({
        taskId: EPIC_ID,
        botChatId: "a",
        view: "archive",
        opener,
        releaseAnchor: release,
      });
    });

    const dialog = await screen.findByRole("dialog");
    expect(release).not.toHaveBeenCalled();

    await userEvent
      .setup()
      .click(within(dialog).getByRole("button", { name: "Cancel" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(release).toHaveBeenCalledTimes(1));
  });

  it("releases the anchor hold once when Cancel closes the confirm with a second unfocused task surface mounted", async () => {
    mountBotsList([bot("a", 20), bot("b", 10)]);
    const handle = epicHandle();
    const opener = screen.getByTestId("epic-sidebar-more-a");
    const release = vi.fn();
    const client = new QueryClient();

    // Mount a second unfocused task surface alongside the focused one already
    // mounted by `mountBotsList`: only the presenting surface acquires the hold.
    render(
      <QueryClientProvider client={client}>
        <EpicSessionContext.Provider value={handle}>
          <EpicViewTabContext.Provider value={botsListState.tabId}>
            <TooltipProvider delayDuration={150}>
              <TooltipsSuppressedProvider value>
                <SurfacePane focused={false}>
                  <BotSettingsDialogMount epicId={EPIC_ID} />
                </SurfacePane>
              </TooltipsSuppressedProvider>
            </TooltipProvider>
          </EpicViewTabContext.Provider>
        </EpicSessionContext.Provider>
      </QueryClientProvider>,
    );

    act(() => {
      openBotConfirm({
        taskId: EPIC_ID,
        botChatId: "a",
        view: "archive",
        opener,
        releaseAnchor: release,
      });
    });

    const dialogs = await screen.findAllByRole("dialog");
    expect(dialogs).toHaveLength(1);
    expect(release).not.toHaveBeenCalled();

    await userEvent
      .setup()
      .click(within(dialogs[0]).getByRole("button", { name: "Cancel" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(release).toHaveBeenCalledTimes(1));
  });
});
