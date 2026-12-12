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
import {
  createChatSessionStore,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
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

function newSessionStore(
  epicId: string,
  botId: string,
  hostId: string,
  fromPool: boolean,
) {
  return createChatSessionStore({
    environment: CHAT_STORE_TEST_ENVIRONMENT,
    hostId,
    epicId,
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

/** A session of a chat of another task, as a sibling task's tab holds one. */
function openOtherTaskSession(chatId: string) {
  return getChatSessionRegistry().acquire(
    {
      epicId: "other-task",
      chatId,
      hostId: LOCAL_HOST,
      scopeKey: "other-task",
    },
    () => newSessionStore("other-task", chatId, LOCAL_HOST, false),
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

describe("Message <bot> offers a bot by what the task shows of it", () => {
  it("offers the bot the worker belongs to when nothing is known against it", () => {
    warm([REMOTE_BOT, LOCAL_BOT, WORKER]);
    render(<Mounted />);

    expect(primaryLabel()).toBe("Message Remote helper");
  });

  it("offers the other bot, and presses open only its tab, once the worker's computer has refused the task's store", async () => {
    warm([REMOTE_BOT, LOCAL_BOT, WORKER]);
    refuseStoreOn(REMOTE_HOST);
    render(<Mounted />);

    expect(primaryLabel()).toBe("Message Local helper");
    expect(screen.queryByTestId("message-bot-more")).toBeNull();
    await userEvent.click(screen.getByTestId("message-bot-primary"));

    expect(openTiles()).toEqual([{ id: LOCAL_BOT_ID, published: false }]);
    expect(draftChatIds(REMOTE_BOT_ID)).toEqual([]);
  });

  it("takes the bot off the list when its computer refuses the store after a live tab of it was opened", () => {
    warm([REMOTE_BOT, LOCAL_BOT, WORKER]);
    openLiveTab(REMOTE_BOT_ID);
    render(<Mounted />);
    expect(primaryLabel()).toBe("Message Remote helper");

    refuseStoreOn(REMOTE_HOST);

    expect(primaryLabel()).toBe("Message Local helper");
  });

  it("does not offer a bot that a tab of the task shows as its published copy", () => {
    warm([REMOTE_BOT, LOCAL_BOT, WORKER]);
    refuseStoreOn(REMOTE_HOST);
    // The tab opens as the published copy while its computer refuses the store.
    openLiveTab(REMOTE_BOT_ID);
    expect(openTiles()).toEqual([{ id: REMOTE_BOT_ID, published: true }]);
    act(() => {
      resetHostOlderThanDataRefusalsForTests();
    });

    render(<Mounted />);

    expect(primaryLabel()).toBe("Message Local helper");
  });

  it("drops the bot of a computer whose handshake shows an older Traycer, as it is recorded", () => {
    warm([REMOTE_BOT, LOCAL_BOT, WORKER]);
    render(<Mounted />);
    expect(primaryLabel()).toBe("Message Remote helper");

    // A complete handshake that lacks the call a labelling host serves.
    act(() => {
      recordNegotiatedHostManifest(REMOTE_HOST, {
        "epic.listChatRecords": { major: 1, minor: 0 },
      });
    });

    expect(primaryLabel()).toBe("Message Local helper");
  });

  it.each([
    ["archived", (row: ChatProjection) => ({ ...row, archivedAt: 500 })],
    [
      "on its way to another computer",
      (row: ChatProjection) => ({ ...row, pendingMove: true }),
    ],
    [
      "not the person's own",
      (row: ChatProjection) => ({ ...row, ownedByViewer: false }),
    ],
  ])("does not offer a bot that is %s", (_name, change) => {
    warm([change(REMOTE_BOT), LOCAL_BOT, WORKER]);
    render(<Mounted />);

    expect(primaryLabel()).toBe("Message Local helper");
  });

  it("shows no button for a worker the task holds no record of", () => {
    warm([REMOTE_BOT, LOCAL_BOT]);
    render(<Mounted />);

    expect(screen.queryByTestId("message-bot-button")).toBeNull();
  });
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
    "opens and writes nothing, says so, and keeps the caret focused when the bot is %s before the pick runs",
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
      expect(screen.getByTestId("message-bot-refused").textContent).toBe(
        "Remote helper can't take messages here right now.",
      );
      expect(document.activeElement).toBe(
        screen.getByTestId("message-bot-more"),
      );
    },
  );

  it("opens and writes nothing, and says so, when the bot's computer refuses the task's store before the pick runs", () => {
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
    refuseStoreOn(REMOTE_HOST);
    const tilesBefore = openTiles();
    act(() => {
      held.release();
    });

    expect(openTiles()).toEqual(tilesBefore);
    expect(draftChatIds(REMOTE_BOT_ID)).toEqual([]);
    expect(screen.getByTestId("message-bot-refused").textContent).toBe(
      "Remote helper can't take messages here right now.",
    );
  });

  it("opens the bot picked, after the menu has closed, when nothing changed", () => {
    warm([REMOTE_BOT, LOCAL_BOT, { ...WORKER, parentId: LOCAL_BOT_ID }]);
    render(<Mounted />);
    openMenu();
    const held = holdZeroTimeouts();
    pickRemote();
    expect(openTiles()).toEqual([]);

    act(() => {
      held.release();
    });

    expect(openTiles()).toEqual([{ id: REMOTE_BOT_ID, published: false }]);
    expect(screen.queryByTestId("message-bot-refused")).toBeNull();
  });
});

describe("Message <bot>'s offers do only the work the task's bots call for", () => {
  const ROUNDS = 10;

  /** Mounts the button over two bots and counts from there. */
  function mountCounting() {
    warm([REMOTE_BOT, LOCAL_BOT, WORKER]);
    const task = getOpenEpicRegistry().peek(EPIC_ID);
    if (task === null) throw new Error("task not warm");
    render(<Mounted />);
    const registry = getChatSessionRegistry();
    const scans = [
      vi.spyOn(registry, "peek"),
      vi.spyOn(registry, "listHandles"),
      vi.spyOn(registry, "listHandlesForHost"),
    ];
    const reads = vi.spyOn(getOpenEpicRegistry(), "peek");
    return { task, scans, reads };
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** The lookups of this task by an offer read (each starts by finding the open task). */
  function readsOfTask(reads: {
    readonly mock: { readonly calls: ReadonlyArray<ReadonlyArray<string>> };
  }) {
    return reads.mock.calls.filter(([taskId]) => taskId === EPIC_ID);
  }

  it("scans no session registry for task or canvas activity, reads included", () => {
    const { task, scans, reads } = mountCounting();

    for (let round = 0; round < ROUNDS; round += 1) {
      act(() => {
        task.store.setState((state) => ({
          epic: { ...state.epic, title: `Renamed ${String(round)}` },
        }));
        useEpicCanvasStore.setState((state) => ({ ...state }));
      });
    }

    // The offers are read again for a new bot and for a new tab, and those
    // reads look at no session.
    act(() => {
      task.store.setState((state) => ({
        chats: {
          allIds: [...state.chats.allIds, DOCS_BOT.id],
          byId: { ...state.chats.byId, [DOCS_BOT.id]: DOCS_BOT },
        },
      }));
    });
    act(() => {
      openLiveTab(REMOTE_BOT_ID);
    });
    expect(readsOfTask(reads).length).toBeGreaterThan(0);
    expect(scans.map((scan) => scan.mock.calls.length)).toEqual(
      scans.map(() => 0),
    );
  });

  it("reads no bot while other tasks' headers open", () => {
    const { reads } = mountCounting();

    for (let round = 0; round < ROUNDS; round += 1) {
      act(() => {
        useEpicCanvasStore
          .getState()
          .openEpicTabWithId(
            `tab-other-${String(round)}`,
            `other-${String(round)}`,
            "Other",
          );
      });
    }

    expect(readsOfTask(reads)).toEqual([]);
  });

  it("does read again when a tab opens in this task's header", () => {
    const { reads } = mountCounting();

    act(() => {
      openLiveTab(REMOTE_BOT_ID);
    });

    expect(readsOfTask(reads).length).toBeGreaterThan(0);
  });

  it("reads no bot when the worker or a bot is renamed", () => {
    const { task, reads } = mountCounting();

    for (let round = 0; round < ROUNDS; round += 1) {
      act(() => {
        task.store.setState((state) => ({
          chats: {
            ...state.chats,
            byId: {
              ...state.chats.byId,
              [WORKER_ID]: {
                ...state.chats.byId[WORKER_ID],
                title: `Worker ${String(round)}`,
              },
              [LOCAL_BOT_ID]: {
                ...state.chats.byId[LOCAL_BOT_ID],
                title: `Local ${String(round)}`,
              },
            },
          },
        }));
      });
    }

    expect(readsOfTask(reads)).toEqual([]);
  });

  it("reads again when a bot is added to the task", () => {
    const { task, reads } = mountCounting();

    act(() => {
      task.store.setState((state) => ({
        chats: {
          allIds: [...state.chats.allIds, DOCS_BOT.id],
          byId: { ...state.chats.byId, [DOCS_BOT.id]: DOCS_BOT },
        },
      }));
    });

    expect(readsOfTask(reads).length).toBeGreaterThan(0);
  });

  it("makes no host scan or look-up of this task's sessions for sessions other tasks acquire or release", () => {
    warm([REMOTE_BOT, LOCAL_BOT, WORKER]);
    render(<Mounted />);
    const registry = getChatSessionRegistry();
    const peeks = vi.spyOn(registry, "peek");
    // The registry's own acquire and release scan its entries (`listHandles`);
    // what the offer source would add is a scan of one host's sessions.
    const hostScan = vi.spyOn(registry, "listHandlesForHost");

    for (let round = 0; round < ROUNDS; round += 1) {
      const chatId = `other-chat-${String(round)}`;
      let other: ChatSessionStoreHandle | null = null;
      act(() => {
        other = openOtherTaskSession(chatId);
      });
      act(() => {
        if (other !== null) {
          registry.releaseHandle("other-task", chatId, LOCAL_HOST, other);
        }
      });
    }

    expect(hostScan).not.toHaveBeenCalled();
    expect(peeks.mock.calls.filter(([taskId]) => taskId === EPIC_ID)).toEqual(
      [],
    );
  });
});
