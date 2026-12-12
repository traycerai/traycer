import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { taskBotRows } from "@/components/task-bots/message-bot-about-chat";
import { botTileRef } from "@/components/task-bots/message-bot-reach";
import { openInBotsPane } from "@/lib/bots-in-tasks/open-task-pane";
import { openBotWithMention } from "@/components/task-bots/task-panel/task-panel-open";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  recordHostOlderThanDataRefusal,
  resetHostOlderThanDataRefusalsForTests,
} from "@/lib/chats/host-older-than-data-refusals";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import {
  EpicSessionContext,
  getOpenEpicRegistry,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { ThemeProvider } from "@/providers/theme-provider";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { isPublishedChatTileRef } from "@/stores/epics/canvas/types";
import { createChatSessionStore } from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { MessageBotButton } from "../message-bot-button";

const EPIC_ID = "epic-message-bot";
const LOCAL_HOST = "host-local";
const REMOTE_HOST = "host-remote";
const OWNER = "owner-1";
const WORKER_ID = "worker-1";
const REMOTE_BOT_ID = "bot-remote";
const LOCAL_BOT_ID = "bot-local";

const MENTION: JsonContent = {
  type: "mention",
  attrs: { contextType: "chat", epicId: EPIC_ID, chatId: WORKER_ID },
};

function chat(
  id: string,
  title: string,
  overrides: Partial<ChatProjection>,
): ChatProjection {
  return chatProjection(id, {
    title,
    userId: OWNER,
    hostId: LOCAL_HOST,
    ...overrides,
  });
}

/** The worker's own bot is on a remote computer; a second bot is on this one. */
const REMOTE_BOT = chat(REMOTE_BOT_ID, "Remote helper", {
  chatKind: "bot",
  hostId: REMOTE_HOST,
  createdAt: 1,
});
const LOCAL_BOT = chat(LOCAL_BOT_ID, "Local helper", {
  chatKind: "bot",
  createdAt: 2,
});
/** A third bot, so the menu still has a bot to offer once the picked one is gone. */
const DOCS_BOT = chat("bot-docs", "Docs helper", {
  chatKind: "bot",
  createdAt: 4,
});
const WORKER = chat(WORKER_ID, "Fix the login redirect", {
  chatKind: "agent",
  hostId: REMOTE_HOST,
  parentId: REMOTE_BOT_ID,
  createdAt: 3,
});

function warm(chats: ReadonlyArray<ChatProjection>): void {
  warmEpic(EPIC_ID, chats);
  const handle = getOpenEpicRegistry().peek(EPIC_ID);
  if (handle === null) throw new Error("task not warm");
  handleHostIds.set(handle, LOCAL_HOST);
  useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
}

function Mounted(): ReactNode {
  const handle = getOpenEpicRegistry().peek(EPIC_ID);
  if (handle === null) throw new Error("task not warm");
  return (
    <ThemeProvider>
      <TooltipProvider>
        <EpicSessionContext value={handle}>
          <MessageBotButton epicId={EPIC_ID} chatId={WORKER_ID} />
        </EpicSessionContext>
      </TooltipProvider>
    </ThemeProvider>
  );
}

function primaryLabel(): string | null {
  return screen.getByTestId("message-bot-primary").textContent;
}

function draftChatIds(botId: string): ReadonlyArray<string> {
  const ids: string[] = [];
  const visit = (node: JsonContent): void => {
    if (node.type === "mention" && typeof node.attrs?.chatId === "string") {
      ids.push(node.attrs.chatId);
    }
    for (const child of node.content ?? []) visit(child);
  };
  visit(readComposerDraftSnapshot({ epicId: EPIC_ID, chatId: botId }).content);
  return ids;
}

function openTiles(): ReadonlyArray<{
  readonly id: string;
  readonly published: boolean;
}> {
  const store = useEpicCanvasStore.getState();
  const tabId = store.resolveTabIdForEpic(EPIC_ID);
  const canvas = tabId === null ? undefined : store.canvasByTabId[tabId];
  return Object.values(canvas?.tilesByInstanceId ?? {}).flatMap((tile) =>
    tile === undefined
      ? []
      : [
          {
            id: isPublishedChatTileRef(tile) ? tile.chatId : tile.id,
            published: isPublishedChatTileRef(tile),
          },
        ],
  );
}

function newSessionStore(botId: string, hostId: string, fromPool: boolean) {
  return createChatSessionStore({
    environment: CHAT_STORE_TEST_ENVIRONMENT,
    hostId,
    epicId: EPIC_ID,
    chatId: botId,
    userId: OWNER,
    onAuthError: null,
    onProviderAuthError: null,
    wakeTransport: null,
    streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
    ...(fromPool ? { poolRead: { expectedOwnerUserId: OWNER } } : {}),
    streamClientFactory: () => ({
      sendAction: () => undefined,
      sameTurnSteeringProtocolSupported: () => true,
      draftBlobBridgeSupported: () => false,
      requestTranscriptRange: () => undefined,
      requestResnapshot: () => undefined,
      close: () => undefined,
    }),
  });
}

/** The chat as the registry holds it for the bot, over a stream that goes nowhere. */
function openSession(botId: string, hostId: string) {
  return getChatSessionRegistry().acquire(
    { epicId: EPIC_ID, chatId: botId, hostId, scopeKey: "message-bot" },
    () => newSessionStore(botId, hostId, false),
  );
}

/** The session a tab of the bot holds: keyed by the chat and the tab, read from the pool. */
function openTilePoolSession(botId: string, hostId: string, tile: string) {
  return getChatSessionRegistry().acquire(
    {
      epicId: EPIC_ID,
      chatId: botId,
      hostId,
      scopeKey: "message-bot-tile",
      tileInstanceId: tile,
    },
    () => newSessionStore(botId, hostId, true),
  );
}

function botRow(botId: string) {
  const task = getOpenEpicRegistry().peek(EPIC_ID);
  if (task === null) throw new Error("task not warm");
  const row = taskBotRows(task.store.getState()).find(
    (bot) => bot.id === botId,
  );
  if (row === undefined) throw new Error(`no bot ${botId}`);
  return row;
}

/** A live tab of the bot, as it opens from the task's bots list. */
function openLiveTab(botId: string): void {
  openInBotsPane(EPIC_ID, botTileRef(EPIC_ID, botRow(botId), LOCAL_HOST));
}

function refuseStoreOn(hostId: string): void {
  act(() => {
    recordHostOlderThanDataRefusal({
      hostId,
      epicId: EPIC_ID,
      hostVersion: null,
      now: 1,
    });
  });
}

beforeEach(() => {
  useComposerDraftStore.setState({ drafts: {} });
});

afterEach(() => {
  cleanup();
  getChatSessionRegistry().disposeAll();
  coolAllEpics();
  resetHostOlderThanDataRefusalsForTests();
  resetNegotiatedManifests();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState());
  useComposerDraftStore.setState({ drafts: {} });
});

describe("Message <bot> where the worker's own bot cannot take the message", () => {
  it("offers the live bot and writes only its box when the worker's computer has refused the task's store", async () => {
    warm([REMOTE_BOT, LOCAL_BOT, WORKER]);
    // Eligible until its computer says otherwise.
    const { unmount } = render(<Mounted />);
    expect(primaryLabel()).toBe("Message Remote helper");
    unmount();

    act(() => {
      recordHostOlderThanDataRefusal({
        hostId: REMOTE_HOST,
        epicId: EPIC_ID,
        hostVersion: null,
        now: 1,
      });
    });
    render(<Mounted />);
    const primary = screen.getByTestId("message-bot-primary");
    expect(primaryLabel()).toBe("Message Local helper");
    expect(screen.queryByTestId("message-bot-more")).toBeNull();

    await userEvent.click(primary);

    expect(draftChatIds(LOCAL_BOT_ID)).toEqual([WORKER_ID]);
    expect(draftChatIds(REMOTE_BOT_ID)).toEqual([]);
    expect(openTiles()).toEqual([{ id: LOCAL_BOT_ID, published: false }]);
  });

  it("does not offer a bot whose open chat has a refusal of the person's write", () => {
    warm([REMOTE_BOT, LOCAL_BOT, WORKER]);
    const session = openSession(REMOTE_BOT_ID, REMOTE_HOST);
    session.store.setState({
      personWrite: {
        chatKind: null,
        refusal: { code: "CHAT_BEING_UPDATED", reason: "Being updated." },
      },
    });
    render(<Mounted />);

    expect(primaryLabel()).toBe("Message Local helper");
    expect(screen.queryByTestId("message-bot-more")).toBeNull();
  });

  it("takes a bot off the list when its open chat refuses after the button showed", () => {
    warm([REMOTE_BOT, LOCAL_BOT, WORKER]);
    const session = openSession(REMOTE_BOT_ID, REMOTE_HOST);
    render(<Mounted />);
    expect(primaryLabel()).toBe("Message Remote helper");

    act(() => {
      session.store.setState({
        personWrite: {
          chatKind: null,
          refusal: { code: "CHAT_BEING_UPDATED", reason: "Being updated." },
        },
      });
    });

    expect(primaryLabel()).toBe("Message Local helper");
  });

  it("writes nothing and opens nothing, and answers false, for a bot that would open as its published copy", () => {
    warm([REMOTE_BOT, LOCAL_BOT, WORKER]);
    recordHostOlderThanDataRefusal({
      hostId: REMOTE_HOST,
      epicId: EPIC_ID,
      hostVersion: null,
      now: 1,
    });
    const tilesBefore = openTiles();

    expect(
      openBotWithMention(EPIC_ID, REMOTE_BOT_ID, LOCAL_HOST, MENTION),
    ).toBe(false);

    expect(draftChatIds(REMOTE_BOT_ID)).toEqual([]);
    expect(useComposerDraftStore.getState().drafts).toEqual({});
    expect(openTiles()).toEqual(tilesBefore);
  });
});

describe("Message <bot> as computers are found to run an older Traycer", () => {
  it("drops the bot of a computer whose handshake shows an older Traycer, and a press writes the other bot's box", async () => {
    warm([REMOTE_BOT, LOCAL_BOT, WORKER]);
    render(<Mounted />);
    expect(primaryLabel()).toBe("Message Remote helper");

    // A complete handshake that lacks the call a labelling host serves.
    act(() => {
      recordNegotiatedHostManifest(REMOTE_HOST, {
        "epic.listChatRecords": { major: 1, minor: 0 },
      });
    });

    const primary = screen.getByTestId("message-bot-primary");
    expect(primaryLabel()).toBe("Message Local helper");
    await userEvent.click(primary);
    expect(draftChatIds(REMOTE_BOT_ID)).toEqual([]);
    expect(draftChatIds(LOCAL_BOT_ID)).toEqual([WORKER_ID]);
  });
});

describe("Message <bot> for a worker the task holds no record of", () => {
  it("shows no button", () => {
    warm([REMOTE_BOT, LOCAL_BOT]);
    render(<Mounted />);

    expect(screen.queryByTestId("message-bot-button")).toBeNull();
  });
});

describe("Message <bot> reads the destination as the bot's own tab does", () => {
  /** The refusal each case brings to the worker's own bot, on a computer of its own. */
  const CASES: ReadonlyArray<readonly [string, () => void]> = [
    [
      "a live tab of it is already open when its computer refuses the task's store",
      () => {
        openLiveTab(REMOTE_BOT_ID);
        refuseStoreOn(REMOTE_HOST);
      },
    ],
    [
      "a tab's own session of it reads a read-only copy from the pool",
      () => {
        act(() => {
          openTilePoolSession(REMOTE_BOT_ID, REMOTE_HOST, "tile-remote");
        });
      },
    ],
    [
      "its own computer answers that it is an agent's chat",
      () => {
        const session = openSession(REMOTE_BOT_ID, REMOTE_HOST);
        act(() => {
          session.store.setState({
            personWrite: { chatKind: "agent", refusal: null },
          });
        });
      },
    ],
  ];

  it("keeps the bot the worker belongs to when nothing is known against it", () => {
    warm([REMOTE_BOT, LOCAL_BOT, WORKER]);
    render(<Mounted />);

    expect(primaryLabel()).toBe("Message Remote helper");
  });

  it.each(CASES)(
    "offers the other bot, and writes nothing to this one, when %s",
    async (_name, bring) => {
      warm([REMOTE_BOT, LOCAL_BOT, WORKER]);
      render(<Mounted />);
      expect(primaryLabel()).toBe("Message Remote helper");

      bring();

      const primary = screen.getByTestId("message-bot-primary");
      expect(primaryLabel()).toBe("Message Local helper");
      const tilesBefore = openTiles();
      expect(
        openBotWithMention(EPIC_ID, REMOTE_BOT_ID, LOCAL_HOST, MENTION),
      ).toBe(false);
      expect(draftChatIds(REMOTE_BOT_ID)).toEqual([]);
      expect(openTiles()).toEqual(tilesBefore);

      await userEvent.click(primary);
      expect(draftChatIds(LOCAL_BOT_ID)).toEqual([WORKER_ID]);
      expect(draftChatIds(REMOTE_BOT_ID)).toEqual([]);
    },
  );
});

describe("a bot picked from the menu is read again when the pick runs", () => {
  /** What happens to the picked bot between the pick and the menu's close. */
  const CHANGES: ReadonlyArray<
    readonly [string, (chat: ChatProjection) => ChatProjection]
  > = [
    ["archived", (row) => ({ ...row, archivedAt: 500 })],
    [
      "on its way to another computer",
      (row) => ({ ...row, pendingMove: true }),
    ],
    ["no longer the person's own", (row) => ({ ...row, ownedByViewer: false })],
  ];

  /**
   * Holds the next zero-delay timers back, as the pick waits for the menu's
   * close, until `release`: the moment a test changes the bot in.
   */
  function holdZeroTimeouts(): { readonly release: () => void } {
    const real = globalThis.setTimeout.bind(globalThis);
    const held: Array<() => void> = [];
    const spy = vi
      .spyOn(globalThis, "setTimeout")
      .mockImplementation((handler: () => void, delay: number | undefined) => {
        if (delay === 0) {
          held.push(handler);
          // A timer that does nothing, for the id the caller keeps.
          return real(() => undefined, 0);
        }
        return real(handler, delay);
      });
    return {
      release: () => {
        spy.mockRestore();
        for (const run of held.splice(0)) run();
      },
    };
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function openMenu(): void {
    fireEvent.keyDown(screen.getByTestId("message-bot-more"), {
      key: "ArrowDown",
    });
  }

  function pickRemote(): void {
    fireEvent.click(screen.getByRole("menuitem", { name: "Remote helper" }));
  }

  it.each(CHANGES)(
    "writes nothing and opens nothing when the bot is %s before the pick runs, and the caret keeps focus",
    (_name, change) => {
      warm([
        REMOTE_BOT,
        LOCAL_BOT,
        DOCS_BOT,
        { ...WORKER, parentId: LOCAL_BOT_ID },
      ]);
      render(<Mounted />);
      expect(primaryLabel()).toBe("Message Local helper");
      openMenu();
      const held = holdZeroTimeouts();
      pickRemote();

      // The pick waits for the menu to be gone; the bot changes meanwhile.
      const task = getOpenEpicRegistry().peek(EPIC_ID);
      if (task === null) throw new Error("task not warm");
      act(() => {
        task.store.setState((state) => ({
          chats: {
            ...state.chats,
            byId: {
              ...state.chats.byId,
              [REMOTE_BOT_ID]: change(state.chats.byId[REMOTE_BOT_ID]),
            },
          },
        }));
      });
      const tilesBefore = openTiles();
      act(() => {
        held.release();
      });

      expect(draftChatIds(REMOTE_BOT_ID)).toEqual([]);
      expect(useComposerDraftStore.getState().drafts).toEqual({});
      expect(openTiles()).toEqual(tilesBefore);
      expect(document.activeElement).toBe(
        screen.getByTestId("message-bot-more"),
      );
    },
  );

  it("writes to the bot picked when nothing changed, after the menu has closed", () => {
    warm([
      REMOTE_BOT,
      LOCAL_BOT,
      DOCS_BOT,
      { ...WORKER, parentId: LOCAL_BOT_ID },
    ]);
    render(<Mounted />);
    openMenu();
    const held = holdZeroTimeouts();
    pickRemote();
    expect(draftChatIds(REMOTE_BOT_ID)).toEqual([]);

    act(() => {
      held.release();
    });

    expect(draftChatIds(REMOTE_BOT_ID)).toEqual([WORKER_ID]);
    expect(openTiles()).toEqual([{ id: REMOTE_BOT_ID, published: false }]);
  });
});

describe("Message <bot> does no work for updates it does not read", () => {
  const ROUNDS = 10;

  /** Mounts the button over two bots, one of them with an open session, and counts from there. */
  function mountCounting() {
    warm([REMOTE_BOT, LOCAL_BOT, WORKER]);
    const session = openSession(LOCAL_BOT_ID, LOCAL_HOST);
    render(<Mounted />);
    const lookups = vi.spyOn(getChatSessionRegistry(), "listHandlesForHost");
    const resubscribed = vi.spyOn(session.store, "subscribe");
    return { lookups, resubscribed };
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("reads no bot and binds no session again for task updates that leave its records alone", () => {
    const { lookups, resubscribed } = mountCounting();
    const task = getOpenEpicRegistry().peek(EPIC_ID);
    if (task === null) throw new Error("task not warm");

    for (let round = 0; round < ROUNDS; round += 1) {
      act(() => {
        task.store.setState((state) => ({
          epic: { ...state.epic, title: `Renamed ${String(round)}` },
        }));
      });
    }

    expect(lookups).not.toHaveBeenCalled();
    expect(resubscribed).not.toHaveBeenCalled();
  });

  it("reads no bot and binds no session again for canvas updates that leave its tabs alone", () => {
    const { lookups, resubscribed } = mountCounting();

    for (let round = 0; round < ROUNDS; round += 1) {
      act(() => {
        useEpicCanvasStore.setState((state) => ({ ...state }));
      });
    }

    expect(lookups).not.toHaveBeenCalled();
    expect(resubscribed).not.toHaveBeenCalled();
  });

  it("does read again when a bot is added to the task", () => {
    const { lookups } = mountCounting();
    const task = getOpenEpicRegistry().peek(EPIC_ID);
    if (task === null) throw new Error("task not warm");

    act(() => {
      task.store.setState((state) => ({
        chats: {
          allIds: [...state.chats.allIds, DOCS_BOT.id],
          byId: { ...state.chats.byId, [DOCS_BOT.id]: DOCS_BOT },
        },
      }));
    });

    expect(lookups).toHaveBeenCalled();
  });
});
