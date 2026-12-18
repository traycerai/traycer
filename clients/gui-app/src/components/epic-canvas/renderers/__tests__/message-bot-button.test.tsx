import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TooltipProvider } from "@/components/ui/tooltip";
import { takeComposerMention } from "@/lib/composer/composer-mention-request";
import type { MentionAttachment } from "@/lib/composer/types";
import {
  clearHostOlderThanDataRefusal,
  recordHostOlderThanDataRefusal,
  resetHostOlderThanDataRefusalsForTests,
} from "@/lib/chats/host-older-than-data-refusals";
import {
  EpicSessionContext,
  getOpenEpicRegistry,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { ThemeProvider } from "@/providers/theme-provider";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { MessageBotButton } from "../message-bot-button";

// A refusal the button is not told of: the decision a press re-reads changes
// with no event, as the unheard case needs.
const unheard = vi.hoisted(() => ({ refusing: false }));
vi.mock("@/hooks/chats/use-host-refuses-epic-store", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/chats/use-host-refuses-epic-store")
    >();
  return {
    ...actual,
    readHostRefusesEpicStore: (hostId: string | null, epicId: string) =>
      unheard.refusing && hostId === REMOTE_HOST
        ? true
        : actual.readHostRefusesEpicStore(hostId, epicId),
  };
});

const EPIC_ID = "epic-message-bot";
const REMOTE_HOST = "host-remote";
const HOST = "host-1";
const WORKER_ID = "worker-1";
const RELEASE_ID = "bot-release";
const BUILD_ID = "bot-build";

function chat(
  id: string,
  title: string,
  overrides: Partial<ChatProjection>,
): ChatProjection {
  return chatProjection(id, {
    title,
    userId: "owner-1",
    hostId: HOST,
    ...overrides,
  });
}

const RELEASE = chat(RELEASE_ID, "Release helper", {
  chatKind: "bot",
  createdAt: 1,
});
const BUILD = chat(BUILD_ID, "Build runner", { chatKind: "bot", createdAt: 2 });
const WORKER = chat(WORKER_ID, "Fix the login redirect", {
  chatKind: "agent",
  parentId: RELEASE_ID,
  createdAt: 3,
});

function mount(chats: ReadonlyArray<ChatProjection>): void {
  warmEpic(EPIC_ID, chats);
  const handle = getOpenEpicRegistry().peek(EPIC_ID);
  if (handle === null) throw new Error("task not warm");
  handleHostIds.set(handle, HOST);
  useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
  render(
    <ThemeProvider>
      <TooltipProvider>
        <EpicSessionContext value={handle}>
          <MessageBotButton epicId={EPIC_ID} chatId={WORKER_ID} />
        </EpicSessionContext>
      </TooltipProvider>
    </ThemeProvider>,
  );
}

function primaryLabel(): string | null {
  return screen.getByTestId("message-bot-primary").textContent;
}

/** The chats of the task's chat tabs, as the canvas holds them. */
function openChatIds(): ReadonlyArray<string> {
  const store = useEpicCanvasStore.getState();
  const tabId = store.resolveTabIdForEpic(EPIC_ID);
  const canvas = tabId === null ? undefined : store.canvasByTabId[tabId];
  return Object.values(canvas?.tilesByInstanceId ?? {}).flatMap((tile) =>
    tile?.type === "chat" ? [tile.id] : [],
  );
}

function chipFor(chatId: string): MentionAttachment | null {
  return takeComposerMention({ epicId: EPIC_ID, chatId });
}

afterEach(() => {
  unheard.refusing = false;
  cleanup();
  coolAllEpics();
  takeComposerMention({ epicId: EPIC_ID, chatId: RELEASE_ID });
  takeComposerMention({ epicId: EPIC_ID, chatId: BUILD_ID });
  resetHostOlderThanDataRefusalsForTests();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState());
});

describe("Message <bot>", () => {
  it("leaves the worker's chip for the bot it belongs to and opens that bot", () => {
    mount([RELEASE, BUILD, WORKER]);
    expect(primaryLabel()).toBe("Message Release helper");

    fireEvent.click(screen.getByTestId("message-bot-primary"));

    expect(chipFor(BUILD_ID)).toBeNull();
    expect(chipFor(RELEASE_ID)).toMatchObject({
      contextType: "chat",
      epicId: EPIC_ID,
      chatId: WORKER_ID,
    });
    expect(openChatIds()).toEqual([RELEASE_ID]);
  });

  it("does the same for another bot picked from the menu, once the menu has closed", async () => {
    mount([RELEASE, BUILD, WORKER]);

    fireEvent.keyDown(screen.getByTestId("message-bot-more"), {
      key: "ArrowDown",
    });
    fireEvent.click(screen.getByRole("menuitem", { name: "Build runner" }));
    // The pick runs once the menu is gone.
    await waitFor(() => {
      expect(openChatIds()).toEqual([BUILD_ID]);
    });

    expect(chipFor(RELEASE_ID)).toBeNull();
    expect(chipFor(BUILD_ID)).toMatchObject({ chatId: WORKER_ID });
  });

  it("offers only the person's own live bots: not a teammate's, an archived one or one being moved", () => {
    mount([
      RELEASE,
      chat("bot-teammate", "Teammate's bot", {
        chatKind: "bot",
        ownedByViewer: false,
        createdAt: 4,
      }),
      chat("bot-archived", "Old bot", {
        chatKind: "bot",
        archivedAt: 500,
        createdAt: 5,
      }),
      chat("bot-moving", "Moving bot", {
        chatKind: "bot",
        pendingMove: true,
        createdAt: 6,
      }),
      WORKER,
    ]);

    expect(primaryLabel()).toBe("Message Release helper");
    // One bot is all there is to offer: no menu beside it.
    expect(screen.queryByTestId("message-bot-more")).toBeNull();
  });

  it("offers the person's other own bots in the menu", () => {
    mount([RELEASE, BUILD, WORKER]);

    fireEvent.keyDown(screen.getByTestId("message-bot-more"), {
      key: "ArrowDown",
    });

    expect(
      screen
        .getAllByTestId("message-bot-menu-item")
        .map((item) => item.getAttribute("data-chat-id")),
    ).toEqual([BUILD_ID]);
  });

  it("does not offer, or make the default, an own bot whose computer refuses the task's store, so it would open as a read-only copy", () => {
    const refused = chat("bot-refused", "Refused helper", {
      chatKind: "bot",
      hostId: "host-refused",
      createdAt: 0,
    });
    act(() => {
      recordHostOlderThanDataRefusal({
        hostId: "host-refused",
        epicId: EPIC_ID,
        hostVersion: null,
        now: 1,
      });
    });
    mount([
      refused,
      RELEASE,
      BUILD,
      { ...WORKER, parentId: "bot-refused", hostId: "host-refused" },
    ]);

    expect(primaryLabel()).toBe("Message Release helper");
    fireEvent.keyDown(screen.getByTestId("message-bot-more"), {
      key: "ArrowDown",
    });
    expect(
      screen
        .getAllByTestId("message-bot-menu-item")
        .map((item) => item.getAttribute("data-chat-id")),
    ).toEqual([BUILD_ID]);
  });

  it("leaves no chip and opens no tab for a bot archived while the menu closed", async () => {
    mount([RELEASE, BUILD, { ...WORKER, parentId: RELEASE_ID }]);
    const task = getOpenEpicRegistry().peek(EPIC_ID);
    if (task === null) throw new Error("task not warm");
    fireEvent.keyDown(screen.getByTestId("message-bot-more"), {
      key: "ArrowDown",
    });

    fireEvent.click(screen.getByRole("menuitem", { name: "Build runner" }));
    // Archived after the pick, before the menu is gone and the pick runs.
    act(() => {
      task.store.setState((state) => ({
        chats: {
          ...state.chats,
          byId: {
            ...state.chats.byId,
            [BUILD_ID]: { ...state.chats.byId[BUILD_ID], archivedAt: 500 },
          },
        },
      }));
    });
    await act(async () => {
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(screen.queryByTestId("message-bot-menu")).toBeNull();
    });

    expect(chipFor(BUILD_ID)).toBeNull();
    expect(openChatIds()).toEqual([]);
  });

  it("follows a bot's computer refusing the task's store after the button is shown: the other bot is offered and gets the chip", () => {
    mount([
      { ...RELEASE, hostId: REMOTE_HOST },
      BUILD,
      { ...WORKER, hostId: REMOTE_HOST },
    ]);
    expect(primaryLabel()).toBe("Message Release helper");

    act(() => {
      recordHostOlderThanDataRefusal({
        hostId: REMOTE_HOST,
        epicId: EPIC_ID,
        hostVersion: null,
        now: 1,
      });
    });

    expect(primaryLabel()).toBe("Message Build runner");
    fireEvent.click(screen.getByTestId("message-bot-primary"));
    expect(chipFor(RELEASE_ID)).toBeNull();
    expect(chipFor(BUILD_ID)).toMatchObject({ chatId: WORKER_ID });
  });

  it("keeps a writable destination when the worker's bot becomes listed as unchecked", () => {
    mount([
      chat(RELEASE_ID, RELEASE.title, {
        parentId: "unavailable-parent",
        createdAt: RELEASE.createdAt,
      }),
      BUILD,
      WORKER,
    ]);
    const task = getOpenEpicRegistry().peek(EPIC_ID);
    if (task === null) throw new Error("task not warm");
    expect(primaryLabel()).toBe("Message Build runner");

    act(() => {
      task.store.setState((state) => ({
        chatMigration: {
          ...state.chatMigration,
          result: {
            runId: 1,
            quiet: false,
            outcome: "done",
            reason: null,
            kindlessAreUpdating: false,
            chatCreateReadiness: "ready",
            uncheckedChatIds: [
              {
                chatId: RELEASE_ID,
                ownerUserId: "owner-1",
                reason: "no-evidence",
              },
            ],
            setAsideChatIds: [],
            counts: { labelled: 0, unchecked: 1, setAside: 0, waiting: 0 },
          },
        },
      }));
    });

    expect(primaryLabel()).toBe("Message Build runner");
    expect(screen.queryByTestId("message-bot-more")).toBeNull();
    fireEvent.click(screen.getByTestId("message-bot-primary"));
    expect(chipFor(BUILD_ID)).toMatchObject({ chatId: WORKER_ID });
    expect(openChatIds()).toEqual([BUILD_ID]);
  });

  it("brings the button back when the refusal of a sole bot's computer clears", () => {
    act(() => {
      recordHostOlderThanDataRefusal({
        hostId: REMOTE_HOST,
        epicId: EPIC_ID,
        hostVersion: null,
        now: 1,
      });
    });
    mount([
      { ...RELEASE, hostId: REMOTE_HOST },
      { ...WORKER, hostId: REMOTE_HOST },
    ]);
    expect(screen.queryByTestId("message-bot-button")).toBeNull();

    act(() => {
      clearHostOlderThanDataRefusal({ hostId: REMOTE_HOST, epicId: EPIC_ID });
    });

    expect(primaryLabel()).toBe("Message Release helper");
  });

  it("opens nothing for a press on a bot that became unusable unheard, and shows what is offered now", () => {
    mount([
      { ...RELEASE, hostId: REMOTE_HOST },
      BUILD,
      { ...WORKER, hostId: REMOTE_HOST },
    ]);
    expect(primaryLabel()).toBe("Message Release helper");
    unheard.refusing = true;

    fireEvent.click(screen.getByTestId("message-bot-primary"));

    expect(chipFor(RELEASE_ID)).toBeNull();
    expect(openChatIds()).toEqual([]);
    expect(primaryLabel()).toBe("Message Build runner");
  });

  it("shows no button for a worker the task holds no record of", () => {
    mount([RELEASE, BUILD]);

    expect(screen.queryByTestId("message-bot-button")).toBeNull();
  });
});
