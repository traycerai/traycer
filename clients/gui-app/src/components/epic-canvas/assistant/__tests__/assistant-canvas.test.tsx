/**
 * The assistant's canvas over the real canvas store and the real open path:
 * one chat, and a modal over it for what a person opens from it. Only the tile
 * bodies are faked, each with the controls a tile would open things with.
 */
import "../../../../../__tests__/test-browser-apis";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { assistantTaskIdFor } from "@traycer/protocol/host/epic/assistant-task";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { ReactNode } from "react";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { tileIntent } from "@/lib/canvas/tile-open/intent";
import { SelectedRestoredChatDraftContext } from "@/lib/composer/restored-chat-draft";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { unsentDraft } from "@/stores/comments/__tests__/anchored-draft-fixtures";
import { useAnchoredDraftStore } from "@/stores/comments/anchored-draft-store";
import {
  SURFACE_SYNC_RANK,
  useSurfaceSyncStore,
} from "@/stores/sync/surface-sync-store";
import {
  group,
  pane,
  SPEC_A,
  SPEC_B,
  TEST_HOST_ID,
} from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { tileModalView } from "@/stores/epics/canvas/tile-modal";
import type {
  EpicCanvasState,
  EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import { newEmptyEpicSessionForUser } from "@/stores/epics/open-epic/test-support/empty-epic-session";
import type { LaneServedSession } from "@/stores/epics/open-epic/test-support/lane-session-fixture";

const USER_ID = "user-1";
const ASSISTANT_ID = assistantTaskIdFor(USER_ID);
const ORDINARY_ID = "epic-ordinary";
const OTHER_ID = "epic-other";
const TAB_ID = "tab-canvas";
const OTHER_TAB_ID = "tab-other";

const BOT_CHAT: EpicCanvasTileRef = {
  type: "chat",
  id: "bot-1",
  instanceId: "bot-tile",
  name: "Tracy",
  hostId: TEST_HOST_ID,
  ownerUserId: USER_ID,
};

const WORKER_CHAT: EpicCanvasTileRef = {
  ...BOT_CHAT,
  id: "worker-1",
  instanceId: "worker-tile",
  name: "Worker",
};

const viewport = vi.hoisted(() => ({ phone: false }));

vi.mock("@/hooks/ui/use-mobile-viewport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/ui/use-mobile-viewport")>()),
  useIsMobileViewport: () => viewport.phone,
}));

// The canvas's modules extend dnd-kit's sensors when they load, so the
// module keeps its real exports and only the hooks are replaced.
vi.mock("@dnd-kit/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@dnd-kit/core")>()),
  useDroppable: () => ({ setNodeRef: () => undefined }),
}));

vi.mock(
  "@/components/epic-canvas/snapshots/snapshot-loading-context-value",
  () => ({
    useSnapshotLoading: () => ({
      snapshotLoaded: true,
      snapshotFetchError: null,
    }),
    useSnapshotShown: () => true,
  }),
);

// Reads the task's sandbox through a host runtime this harness doesn't mount.
vi.mock("@/components/sandboxes/rested-task-message-line", () => ({
  RestedTaskMessageLine: () => null,
}));

// A tile's header names it through its host's client, and no host runs here.
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));

// The menu is the task's own, with its own tests; it reads hosts this harness
// does not mount.
vi.mock("@/components/epic-canvas/assistant/assistant-menu", () => ({
  AssistantMenu: () => null,
}));

// A pane's strip stands for the panes of an ordinary task; the body is each
// tile's renderer.
vi.mock("@/components/epic-canvas/canvas/tab-group-view", () => ({
  TabGroupView: () => <div data-testid="tab-strip" />,
  ActiveTabBody: (props: {
    readonly activeTab: EpicCanvasTileRef;
    readonly tabId: string;
  }) => <FakeBody tile={props.activeTab} tabId={props.tabId} />,
}));

function FakeBody(props: {
  readonly tile: EpicCanvasTileRef;
  readonly tabId: string;
}): ReactNode {
  const { tile, tabId } = props;
  const { openTile } = useEpicTileNavigation();
  const here = (node: EpicCanvasTileRef) =>
    tileIntent(node, { tabId }, "explicit", "direct_ui");
  return (
    <div data-testid={`body-${tile.id}`}>
      <input aria-label={`field of ${tile.id}`} />
      <input
        aria-label={`own keys of ${tile.id}`}
        onKeyDown={(event) => event.preventDefault()}
      />
      {/* An editor, which reports every Escape as used. */}
      <input
        aria-label={`editor of ${tile.id}`}
        data-artifact-editor=""
        onKeyDown={(event) => event.preventDefault()}
      />
      <button type="button" onClick={() => openTile(here(SPEC_A), "user")}>
        Open spec A
      </button>
      <button type="button" onClick={() => openTile(here(SPEC_B), "user")}>
        Open spec B
      </button>
      <button type="button" onClick={() => openTile(here(BOT_CHAT), "user")}>
        Open own chat
      </button>
      <button type="button" onClick={() => openTile(here(SPEC_A), "automatic")}>
        Open by itself
      </button>
      <button
        type="button"
        onClick={() =>
          openTile(
            tileIntent(SPEC_A, { epicId: OTHER_ID }, "explicit", "direct_ui"),
            "user",
          )
        }
      >
        Open in other task
      </button>
    </div>
  );
}

import {
  RestoredCanvasGeometry,
  TileCanvas,
} from "@/components/epic-canvas/canvas/tile-canvas";

const ONE_CHAT: EpicCanvasState = {
  root: pane("p-chat", [BOT_CHAT.instanceId]),
  activePaneId: "p-chat",
  tilesByInstanceId: { [BOT_CHAT.instanceId]: BOT_CHAT },
  sizesByGroupId: {},
};

/** A saved pane for bots with a worker's chat in front of the bot's. */
const WORKER_IN_FRONT: EpicCanvasState = {
  root: {
    ...pane("p-bots", [WORKER_CHAT.instanceId, BOT_CHAT.instanceId]),
    role: "bots",
  },
  activePaneId: "p-bots",
  tilesByInstanceId: {
    [WORKER_CHAT.instanceId]: WORKER_CHAT,
    [BOT_CHAT.instanceId]: BOT_CHAT,
  },
  sizesByGroupId: {},
};

let session: LaneServedSession | null = null;

function canvasOf(tabId: string): EpicCanvasState {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined) throw new Error("expected a canvas");
  return canvas;
}

function renderCanvas(epicId: string, canvas: EpicCanvasState): void {
  renderCanvasWithChats(epicId, canvas, {
    allIds: [BOT_CHAT.id],
    byId: {
      [BOT_CHAT.id]: chatProjection(BOT_CHAT.id, {
        title: "Tracy",
        userId: USER_ID,
        hostId: TEST_HOST_ID,
      }),
    },
  });
}

function seedTask(epicId: string, canvas: EpicCanvasState): void {
  useEpicCanvasStore
    .getState()
    .seedEpic(epicId, { tabId: TAB_ID, name: "Task" }, []);
  useEpicCanvasStore.setState((state) => ({
    canvasByTabId: { ...state.canvasByTabId, [TAB_ID]: canvas },
  }));
}

/** The canvas of a task whose records list `chats`. */
function renderCanvasWithChats(
  epicId: string,
  canvas: EpicCanvasState,
  chats: OpenEpicState["chats"],
): void {
  seedTask(epicId, canvas);
  const opened = newEmptyEpicSessionForUser(epicId, TEST_HOST_ID, USER_ID);
  session = opened;
  opened.handle.store.setState({ chats });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TooltipProvider>
        <EpicSessionContext value={opened.handle}>
          <TileCanvas epicId={epicId} tabId={TAB_ID} />
        </EpicSessionContext>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

/** A control of the chat under the modal, which hides it from the reader. */
function chatField(): HTMLElement {
  return screen.getByLabelText(`field of ${BOT_CHAT.id}`);
}

function modal(): HTMLElement {
  return screen.getByTestId("tile-modal");
}

async function press(name: string, scope: HTMLElement): Promise<void> {
  await userEvent.click(within(scope).getByRole("button", { name }));
}

/** Opens spec A from the chat, as a person pressing in it does. */
async function openModal(): Promise<void> {
  await press("Open spec A", screen.getByTestId(`body-${BOT_CHAT.id}`));
}

/** The chats whose streams the phone's sync indicator is told of. */
function reportedChats(): ReadonlyArray<string> {
  return Object.values(useSurfaceSyncStore.getState().entries)
    .filter((entry) => entry.rank === SURFACE_SYNC_RANK.chat)
    .map((entry) => entry.key);
}

/** Writes a comment, not sent, in the tile the modal shows. */
function writeInModal(): void {
  const view = tileModalView(
    useEpicCanvasStore.getState().modalCanvasByTabId[TAB_ID],
  );
  if (view === null) throw new Error("expected an open modal");
  useAnchoredDraftStore
    .getState()
    .setDraft(ASSISTANT_ID, unsentDraft(view.tile.instanceId));
}

function unsentComment() {
  return useAnchoredDraftStore.getState().byEpicId[ASSISTANT_ID];
}

function answerDiscardQuestion(discard: boolean) {
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(discard);
  onTestFinished(() => confirm.mockRestore());
  return confirm;
}

beforeEach(() => {
  viewport.phone = false;
  useAnchoredDraftStore.getState().clearDrafts();
  useEpicCanvasStore.setState({
    tabsById: {},
    canvasByTabId: {},
    modalCanvasByTabId: {},
    openTabOrder: [],
    activeTabId: null,
    mostRecentTabIdByEpicId: {},
    artifactTreeByEpicId: {},
    selfDeletedArtifactIds: new Set<string>(),
  });
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: USER_ID, userName: "Person", email: "person@example.test" },
      { userId: USER_ID, username: "Person" },
      [],
    );
});

afterEach(() => {
  cleanup();
  useAnchoredDraftStore.getState().clearDrafts();
  __getOpenEpicRegistryForTests().disposeAll();
  session?.handle.dispose();
  session = null;
  useAuthStore.getState().setSignedOut();
});

describe("the assistant's canvas", () => {
  it("draws its bot's chat and no pane strip, where an ordinary task draws the strip", () => {
    renderCanvas(ASSISTANT_ID, ONE_CHAT);
    expect(screen.getByTestId(`body-${BOT_CHAT.id}`)).toBeTruthy();
    expect(screen.queryByTestId("tab-strip")).toBeNull();

    cleanup();
    __getOpenEpicRegistryForTests().disposeAll();
    session?.handle.dispose();
    renderCanvas(ORDINARY_ID, ONE_CHAT);
    expect(screen.getByTestId("tab-strip")).toBeTruthy();
  });

  it("draws only the chat of a saved layout and keeps its other tiles", () => {
    renderCanvas(ASSISTANT_ID, {
      root: group("g-split", "horizontal", [
        pane("p-chat", [SPEC_B.instanceId, BOT_CHAT.instanceId]),
        pane("p-side", [SPEC_A.instanceId]),
      ]),
      activePaneId: "p-side",
      tilesByInstanceId: {
        [BOT_CHAT.instanceId]: BOT_CHAT,
        [SPEC_A.instanceId]: SPEC_A,
        [SPEC_B.instanceId]: SPEC_B,
      },
      sizesByGroupId: {},
    });

    expect(screen.getAllByTestId(/^body-/)).toHaveLength(1);
    expect(screen.getByTestId(`body-${BOT_CHAT.id}`)).toBeTruthy();
    expect(screen.queryByTestId("tab-strip")).toBeNull();
    expect(Object.keys(canvasOf(TAB_ID).tilesByInstanceId).sort()).toEqual(
      [BOT_CHAT.instanceId, SPEC_A.instanceId, SPEC_B.instanceId].sort(),
    );
  });

  it("draws the skeleton, not the worker's chat in front, until its records name the bot, then the bot's chat", () => {
    renderCanvasWithChats(ASSISTANT_ID, WORKER_IN_FRONT, {
      allIds: [],
      byId: {},
    });

    expect(screen.queryByTestId(`body-${WORKER_CHAT.id}`)).toBeNull();
    expect(screen.queryByTestId(`body-${BOT_CHAT.id}`)).toBeNull();
    expect(screen.getByTestId("canvas-skeleton")).toBeTruthy();

    act(() => {
      session?.handle.store.setState({
        chats: {
          allIds: [BOT_CHAT.id, WORKER_CHAT.id],
          byId: {
            [BOT_CHAT.id]: chatProjection(BOT_CHAT.id, {
              title: "Tracy",
              userId: USER_ID,
              hostId: TEST_HOST_ID,
            }),
            [WORKER_CHAT.id]: chatProjection(WORKER_CHAT.id, {
              title: "Worker",
              parentId: BOT_CHAT.id,
              userId: USER_ID,
              hostId: TEST_HOST_ID,
            }),
          },
        },
      });
    });

    expect(screen.getByTestId(`body-${BOT_CHAT.id}`)).toBeTruthy();
    expect(screen.queryByTestId(`body-${WORKER_CHAT.id}`)).toBeNull();
    expect(screen.queryByTestId("canvas-skeleton")).toBeNull();
  });

  it.each([
    {
      surface: "no chat surface",
      task: "the assistant's task",
      epicId: ASSISTANT_ID,
      placed: [],
    },
    {
      surface: "the worker's chat surface",
      task: "an ordinary task",
      epicId: ORDINARY_ID,
      placed: [WORKER_CHAT.instanceId],
    },
  ])(
    "places $surface for a worker's restored draft in $task, while its session is being established",
    ({ epicId, placed }) => {
      seedTask(epicId, WORKER_IN_FRONT);
      render(
        <SelectedRestoredChatDraftContext
          value={{
            tile: {
              epicId,
              chatId: WORKER_CHAT.id,
              viewTabId: TAB_ID,
              tileInstanceId: WORKER_CHAT.instanceId,
            },
            hostId: TEST_HOST_ID,
            canRetain: () => true,
            mayConfirm: () => true,
            mayEdit: () => true,
          }}
        >
          <RestoredCanvasGeometry epicId={epicId} tabId={TAB_ID} />
        </SelectedRestoredChatDraftContext>,
      );

      expect(
        screen
          .queryAllByTestId("tile-surface-slot")
          .map((slot) => slot.getAttribute("data-tile-instance-id")),
      ).toEqual(placed);
    },
  );

  it("draws the bot's chat, not a terminal of the same id a saved layout holds before it", () => {
    const terminal: EpicCanvasTileRef = {
      type: "terminal",
      id: BOT_CHAT.id,
      instanceId: "terminal-tile",
      name: "Terminal",
      hostId: TEST_HOST_ID,
      titleSource: "default",
      cwd: "/repo",
    };
    renderCanvas(ASSISTANT_ID, {
      root: {
        ...pane("p-bots", [terminal.instanceId, BOT_CHAT.instanceId]),
        role: "bots",
      },
      activePaneId: "p-bots",
      tilesByInstanceId: {
        [terminal.instanceId]: terminal,
        [BOT_CHAT.instanceId]: BOT_CHAT,
      },
      sizesByGroupId: {},
    });

    expect(
      screen
        .getByTestId(`body-${BOT_CHAT.id}`)
        .closest("[data-tab-instance-id]")
        ?.getAttribute("data-tab-instance-id"),
    ).toBe(BOT_CHAT.instanceId);
  });

  it("shows what the chat opens in a modal, over a chat that stays mounted", async () => {
    renderCanvas(ASSISTANT_ID, ONE_CHAT);
    const field = chatField();
    const before = canvasOf(TAB_ID);

    await openModal();
    expect(within(modal()).getByTestId(`body-${SPEC_A.id}`)).toBeTruthy();
    expect(canvasOf(TAB_ID)).toBe(before);
    expect(chatField()).toBe(field);

    await press("Close", modal());
    expect(screen.queryByTestId("tile-modal")).toBeNull();
    expect(chatField()).toBe(field);
    expect(canvasOf(TAB_ID)).toBe(before);
  });

  it("replaces the modal's tile, goes back to the first, and closes whole from the second", async () => {
    renderCanvas(ASSISTANT_ID, ONE_CHAT);
    await openModal();
    expect(within(modal()).queryByRole("button", { name: "Back" })).toBeNull();

    await press("Open spec B", modal());
    expect(within(modal()).getByTestId(`body-${SPEC_B.id}`)).toBeTruthy();
    expect(within(modal()).queryByTestId(`body-${SPEC_A.id}`)).toBeNull();

    await press("Back", modal());
    expect(within(modal()).getByTestId(`body-${SPEC_A.id}`)).toBeTruthy();
    expect(within(modal()).queryByTestId(`body-${SPEC_B.id}`)).toBeNull();

    await press("Open spec B", modal());
    await press("Close", modal());
    expect(screen.queryByTestId("tile-modal")).toBeNull();
  });

  it("closes the modal on Escape", async () => {
    renderCanvas(ASSISTANT_ID, ONE_CHAT);
    await openModal();
    await userEvent.click(
      within(modal()).getByLabelText(`field of ${SPEC_A.id}`),
    );

    await userEvent.keyboard("{Escape}");

    expect(screen.queryByTestId("tile-modal")).toBeNull();
  });

  it("keeps the modal when something in it used the Escape", async () => {
    renderCanvas(ASSISTANT_ID, ONE_CHAT);
    await openModal();
    await userEvent.click(
      within(modal()).getByLabelText(`own keys of ${SPEC_A.id}`),
    );

    await userEvent.keyboard("{Escape}");

    expect(within(modal()).getByTestId(`body-${SPEC_A.id}`)).toBeTruthy();
  });

  it.each([
    ["marked as composing", { isComposing: true }],
    ["sent with the composing key code", { keyCode: 229 }],
  ])(
    "keeps the modal on an input method's Escape %s",
    async (_name, composing) => {
      renderCanvas(ASSISTANT_ID, ONE_CHAT);
      await openModal();
      const field = within(modal()).getByLabelText(`field of ${SPEC_A.id}`);
      await userEvent.click(field);

      fireEvent.keyDown(field, { key: "Escape", ...composing });

      expect(within(modal()).getByTestId(`body-${SPEC_A.id}`)).toBeTruthy();
    },
  );

  it("leaves an editor's Escape to a layer above the modal that took it, and closes on the next", async () => {
    renderCanvas(ASSISTANT_ID, ONE_CHAT);
    await openModal();
    await userEvent.click(
      within(modal()).getByLabelText(`editor of ${SPEC_A.id}`),
    );
    // Takes the press before it reaches the page, as an expanded artifact does.
    const takeFirst = (event: KeyboardEvent): void => event.preventDefault();
    window.addEventListener("keydown", takeFirst, {
      capture: true,
      once: true,
    });
    onTestFinished(() =>
      window.removeEventListener("keydown", takeFirst, true),
    );

    await userEvent.keyboard("{Escape}");
    expect(within(modal()).getByTestId(`body-${SPEC_A.id}`)).toBeTruthy();

    await userEvent.keyboard("{Escape}");
    expect(screen.queryByTestId("tile-modal")).toBeNull();
  });

  it("reports the modal's tile to a phone's sync indicator, then the bot's chat once it closes", async () => {
    viewport.phone = true;
    renderCanvas(ASSISTANT_ID, ONE_CHAT);
    const botChat = `chat:${TEST_HOST_ID}:${BOT_CHAT.id}`;
    expect(reportedChats()).toEqual([botChat]);

    await openModal();
    expect(reportedChats()).toEqual([`chat:${TEST_HOST_ID}:${SPEC_A.id}`]);

    await press("Close", modal());
    expect(reportedChats()).toEqual([botChat]);
  });

  it("closes the modal when the bot's own chat is opened from it", async () => {
    renderCanvas(ASSISTANT_ID, ONE_CHAT);
    await openModal();

    await press("Open own chat", modal());

    expect(screen.queryByTestId("tile-modal")).toBeNull();
    expect(screen.getAllByTestId(`body-${BOT_CHAT.id}`)).toHaveLength(1);
  });

  it("shows no modal for an open nobody asked for", async () => {
    renderCanvas(ASSISTANT_ID, ONE_CHAT);
    const before = canvasOf(TAB_ID);

    await press("Open by itself", screen.getByTestId(`body-${BOT_CHAT.id}`));

    expect(screen.queryByTestId("tile-modal")).toBeNull();
    expect(canvasOf(TAB_ID)).toBe(before);
  });

  it("opens another task's tile in that task's tab, with no modal", async () => {
    useEpicCanvasStore
      .getState()
      .seedEpic(OTHER_ID, { tabId: OTHER_TAB_ID, name: "Other" }, []);
    renderCanvas(ASSISTANT_ID, ONE_CHAT);

    await act(async () => {
      await press(
        "Open in other task",
        screen.getByTestId(`body-${BOT_CHAT.id}`),
      );
    });

    expect(screen.queryByTestId("tile-modal")).toBeNull();
    expect(
      Object.values(canvasOf(OTHER_TAB_ID).tilesByInstanceId).map(
        (tile) => tile?.id,
      ),
    ).toEqual([SPEC_A.id]);
  });

  it("keeps the modal and its unsent comment when the question is refused", async () => {
    renderCanvas(ASSISTANT_ID, ONE_CHAT);
    await openModal();
    writeInModal();
    const written = unsentComment();
    const confirm = answerDiscardQuestion(false);
    const stillThere = (): void => {
      expect(within(modal()).getByTestId(`body-${SPEC_A.id}`)).toBeTruthy();
      expect(unsentComment()).toBe(written);
    };

    await press("Close", modal());
    expect(confirm).toHaveBeenCalledTimes(1);
    stillThere();

    await userEvent.click(
      within(modal()).getByLabelText(`field of ${SPEC_A.id}`),
    );
    await userEvent.keyboard("{Escape}");
    expect(confirm).toHaveBeenCalledTimes(2);
    stillThere();

    await press("Open own chat", modal());
    expect(confirm).toHaveBeenCalledTimes(3);
    stillThere();
  });

  it("closes the modal and drops its unsent comment once agreed", async () => {
    renderCanvas(ASSISTANT_ID, ONE_CHAT);
    await openModal();
    writeInModal();
    answerDiscardQuestion(true);

    await press("Close", modal());

    expect(screen.queryByTestId("tile-modal")).toBeNull();
    expect(unsentComment()).toBeUndefined();
  });

  it("asks about a comment under the tile on show when closing, not when going back", async () => {
    renderCanvas(ASSISTANT_ID, ONE_CHAT);
    await openModal();
    writeInModal();
    const written = unsentComment();
    const confirm = answerDiscardQuestion(false);
    await press("Open spec B", modal());

    await press("Close", modal());
    expect(confirm).toHaveBeenCalledOnce();
    expect(within(modal()).getByTestId(`body-${SPEC_B.id}`)).toBeTruthy();

    await press("Back", modal());
    expect(confirm).toHaveBeenCalledOnce();
    expect(within(modal()).getByTestId(`body-${SPEC_A.id}`)).toBeTruthy();
    expect(unsentComment()).toBe(written);
  });
});
