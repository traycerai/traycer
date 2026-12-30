import "../../../../__tests__/test-browser-apis";
import {
  act,
  cleanup,
  fireEvent,
  render as renderTestingLibrary,
  screen,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { assistantTaskIdFor } from "@traycer/protocol/host/epic/assistant-task";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MobileCurrentTileBar } from "@/components/epic-canvas/mobile/mobile-current-tile-bar";
import { POOL_HOST_LABEL } from "@traycer-clients/shared/host-client/host-directory";
import { PersonMembersContext } from "@/hooks/identity/use-person-identity";
import type { MemberResolver } from "@/lib/identity/member-directory";
import {
  answeringWorkspaceContext,
  createLaneSessionDriver,
  emptyWorkspaceContext,
  laneTask,
  type LanePermissionRole,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import type { ChatStreamSyncState } from "@/hooks/chats/use-chat-stream-sync-state";
import {
  SURFACE_SYNC_RANK,
  useSurfaceSyncStore,
  type SurfaceSyncEntry,
} from "@/stores/sync/surface-sync-store";
import { LINK_DOWN_ESCALATION_MS } from "@/lib/link-down-escalation";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { mountWriteGateFleet } from "@/lib/host/test-support/write-gate-fleet";
import { LONG_PRESS_MS } from "@/hooks/ui/use-long-press";
import { useMobileHeaderStore } from "@/stores/layout/mobile-header-store";
import { useAuthStore } from "@/stores/auth/auth-store";

// The live tile icon is covered by the tab-strip tests; stub it here so this
// test targets the bar's own composition (the title it reads).
vi.mock("@/components/epic-canvas/canvas/tab-strip", () => ({
  TabIcon: () => <span data-testid="tab-icon" />,
  WorkerTabIcon: () => <span data-testid="tab-icon" />,
  TabStrip: () => null,
}));
vi.mock("@/components/epic-canvas/canvas/use-conversation-tab-title", () => ({
  useConversationTabTitle: () => null,
}));

vi.mock("@/components/epic-canvas/canvas/browser-tab-presentation", () => ({
  useBrowserTabPresentation: () => null,
}));

// `useEpicTabDisplayTitle` passes through real; its unrelated external
// sub-readers are mocked below instead.
vi.mock("@/lib/epic-selectors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/epic-selectors")>()),
  useEpicLiveArtifactTitleGenerating: () => false,
}));
// The title hook's cloud-list arm (a TanStack query) - this suite mounts no
// QueryClient, and no tile here is a chat the projection lacks a record for.
// The header path draws the front tab only while its task is on screen, and
// mounts the task panel's drawer beside it; neither is under test here.
vi.mock("@/components/epic-canvas/mobile/use-tab-presented", () => ({
  useTabPresented: () => true,
}));
vi.mock("@/components/epic-canvas/mobile/mobile-task-panel-drawer", () => ({
  MobileTaskPanelDrawer: () => null,
}));

vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatList: () => ({ data: undefined }),
  useCloudChatViewerId: () => "user-1",
}));

/**
 * The host client the bar resolves for a terminal's bound host, and what the
 * legacy title read (`terminal.list`) was handed: `null` means no legacy read
 * was made at all.
 */
const terminalLegacy = vi.hoisted(() => ({
  client: { tag: "terminal-host-client" },
  titleReadClients: [] as Array<unknown>,
}));

vi.mock("@/hooks/terminal/use-terminal-display-title", () => ({
  useTerminalDisplayTitle: (input: { readonly client: unknown }) => {
    terminalLegacy.titleReadClients.push(input.client);
    return null;
  },
}));

interface TerminalAuthorityTestState {
  capability: "unknown" | "legacy" | "capable";
  displayTitle: string | null;
  canMutate: boolean;
  readonly tabHostIds: Array<string>;
  readonly renames: Array<unknown>;
}

const terminalAuthority = vi.hoisted((): TerminalAuthorityTestState => ({
  capability: "legacy",
  displayTitle: null,
  canMutate: false,
  /** The tab-scoped host each authority read resolved against. */
  tabHostIds: [] as Array<string>,
  /** What the plain rename verb was sent. */
  renames: [] as Array<unknown>,
}));

// The authority's one dependency on the bar is the tab-scoped host binding
// (`useTabPlainTerminalAuthority` → `useTabHostId`), which throws outside a
// `<TabHostProvider>`. The mock keeps that read REAL so the bar must bind the
// terminal's host itself: it renders outside every tile's provider, and a
// throw here lands above the tile error boundary.
vi.mock("@/hooks/terminal/use-epic-terminal-authority", async () => {
  const { useTabHostId } =
    await import("@/components/epic-canvas/hooks/use-tab-host-id");
  return {
    useEpicTerminalAuthority: () => {
      terminalAuthority.tabHostIds.push(useTabHostId());
      return terminalAuthorityResult();
    },
  };
});

function terminalAuthorityResult() {
  return {
    capability: terminalAuthority.capability,
    projection: terminalAuthority.capability === "capable" ? {} : undefined,
    viewModel:
      terminalAuthority.displayTitle === null
        ? null
        : {
            displayTitle: terminalAuthority.displayTitle,
            manualTitle: null,
            activeProcessName: null,
            liveCwd: null,
          },
    canMutate: terminalAuthority.canMutate,
    migrationPending: false,
    migrationError: null,
    retryMigration: () => undefined,
    ensureRunning: {},
    rename: {
      mutate: (request: unknown) => {
        terminalAuthority.renames.push(request);
      },
    },
    close: { isPending: false, mutateAsync: () => Promise.resolve() },
  };
}

vi.mock("@/stores/managed-commands/managed-commands-for-chat", () => ({
  useManagedCommandOnHost: () => null,
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    hostId === null ? null : terminalLegacy.client,
}));

const mocks = vi.hoisted(() => ({
  handle: { current: null as OpenedStoreForTest | null },
}));

let queryClient: QueryClient;

function render(ui: ReactNode) {
  // As a wrapper, so a `rerender` keeps the client the bar's mutations need.
  return renderTestingLibrary(ui, {
    wrapper: ({ children }: { readonly children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    ),
  });
}

// The display title's live-artifact read resolves through the open session.
vi.mock("@/providers/use-open-epic-handle", () => ({
  useMaybeOpenEpicHandle: () => mocks.handle.current,
  useOpenEpicHandle: () => {
    if (mocks.handle.current === null) throw new Error("no handle seeded");
    return mocks.handle.current;
  },
}));

// The chat SESSION is the external boundary here - this suite opens no chat
// stream - so the hook that reads one is the seam. Everything downstream of it
// (the gate, the suppression, the strip itself) stays real. The recorded args
// are asserted too: reading a chat's stream off the wrong tile kind, or off a
// tile with no host, is the failure that would make the strip describe a
// different machine's chat.
/** The surface's own wake, spied so a test can prove the button reaches it. */
const chatWakeSpy = vi.hoisted(() => vi.fn());

const chatSyncMock = vi.hoisted(() => {
  const current: { value: ChatStreamSyncState } = {
    value: { status: "closed", hasContent: false, wake: chatWakeSpy },
  };
  const calls: Array<readonly [string, string, string | null]> = [];
  return { current, calls };
});

vi.mock("@/hooks/chats/use-chat-stream-sync-state", () => ({
  useChatStreamSyncState: (
    epicId: string,
    chatId: string,
    hostId: string | null,
  ) => {
    chatSyncMock.calls.push([epicId, chatId, hostId]);
    return chatSyncMock.current.value;
  },
}));

const SPEC_TILE: EpicCanvasTileRef = {
  id: "spec-1",
  instanceId: "inst-1",
  type: "spec",
  name: "Life Philosophy",
  hostId: "host-A",
};

const CHAT_TILE: EpicCanvasTileRef = {
  id: "chat-1",
  instanceId: "inst-2",
  type: "chat",
  name: "Chat title",
  hostId: "host-A",
};

const TERMINAL_TILE: EpicCanvasTileRef = {
  id: "terminal-1",
  instanceId: "inst-4",
  type: "terminal",
  name: "Local presentation",
  titleSource: "manual",
  hostId: "host-A",
  cwd: "/ws",
};

const terminalDirectory = new Map<
  string,
  { readonly displayName: string; readonly avatarUrl: string | null }
>();
const terminalDirectoryResolver: MemberResolver = (userId) =>
  terminalDirectory.get(userId) ?? null;

/** A live session for "epic-1" with no nodes seeded. */
function newSession(permissionRole: LanePermissionRole): OpenedStoreForTest {
  const lanes = createLaneSessionDriver({
    onLanesOpened: null,
    unaries: answeringWorkspaceContext(
      emptyWorkspaceContext({
        epicId: "epic-1",
        title: "Epic test",
        permissionRole,
      }),
    ),
  });
  const handle = openStoreForTest({
    epicId: "epic-1",
    userId: null,
    factories: lanes.factories,
    // Explicit: `null` means this suite never writes, so a write in
    // one that said so fails rather than resolving quietly.
    writeCommand: null,
  });
  lanes.serve(laneTask({ title: "Epic test", permissionRole }));
  return handle;
}

describe("<MobileCurrentTileBar trailing={null} />", () => {
  beforeEach(() => {
    queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    mocks.handle.current = newSession("editor");
    useSelectionAuthorityStore.getState().reset();
    terminalAuthority.capability = "legacy";
    terminalAuthority.displayTitle = null;
    terminalAuthority.canMutate = false;
    terminalAuthority.renames.length = 0;
  });
  afterEach(() => {
    cleanup();
    queryClient.clear();
    terminalDirectory.clear();
    mocks.handle.current?.dispose();
    mocks.handle.current = null;
    useSelectionAuthorityStore.getState().reset();
  });

  it("shows the current tile title and icon", () => {
    render(
      <MobileCurrentTileBar
        epicId="epic-1"
        tabId="tab-1"
        inHeader={false}
        tile={SPEC_TILE}
        onSwitch={null}
        trailing={null}
      />,
    );
    const bar = screen.getByTestId("mobile-current-tile-bar");
    expect(bar.textContent).toContain("Life Philosophy");
    expect(screen.getByTestId("tab-icon")).not.toBeNull();
  });

  describe("renaming from the title", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    function hold(title: HTMLElement): void {
      fireEvent.pointerDown(title, {
        pointerType: "touch",
        pointerId: 1,
        isPrimary: true,
        button: 0,
      });
      act(() => {
        vi.advanceTimersByTime(LONG_PRESS_MS);
      });
    }

    function seedOwnedChat(): void {
      mocks.handle.current?.store.setState({
        chats: {
          byId: {
            [CHAT_TILE.id]: {
              id: CHAT_TILE.id,
              title: "Chat title",
              parentId: null,
              createdAt: 1,
              updatedAt: 2,
              userId: "u",
              ownedByViewer: true,
              hostId: "host-A",
              isTitleEditedByUser: false,
              docResident: false,
              pendingMove: false,
              settings: null,
              archivedAt: null,
            },
          },
          allIds: [CHAT_TILE.id],
        },
      });
    }

    describe("the assistant's own chat", () => {
      const assistantId = assistantTaskIdFor("user-1");

      beforeEach(() => {
        useAuthStore
          .getState()
          .setSignedIn(
            { userId: "user-1", userName: "Person", email: "p@example.test" },
            { userId: "user-1", username: "Person" },
            [],
          );
        seedOwnedChat();
        mountWriteGateFleet({
          servedBy: { computer: "host-A" },
          computers: { "host-A": "ready" },
        });
      });
      afterEach(() => {
        useAuthStore.getState().setSignedOut();
      });

      function renderBar(epicId: string, onSwitch: (() => void) | null): void {
        render(
          <MobileCurrentTileBar
            epicId={epicId}
            tabId="tab-1"
            inHeader={false}
            tile={CHAT_TILE}
            onSwitch={onSwitch}
            trailing={null}
          />,
        );
      }

      function avatarButton(): HTMLElement {
        return screen.getByRole("button", {
          name: "Bot actions for Chat title",
        });
      }

      function press(button: HTMLElement): void {
        fireEvent.pointerDown(button, { button: 0, ctrlKey: false });
        fireEvent.click(button);
      }

      it("has the avatar's menu in place of the icon, and still renames on a hold", () => {
        renderBar("epic-1", null);
        expect(
          screen.getByTestId("bot-mascot-chat-1").closest("button"),
        ).toBeNull();
        cleanup();

        renderBar(assistantId, null);
        expect(screen.getByTestId("bot-mascot-chat-1").closest("button")).toBe(
          avatarButton(),
        );

        press(avatarButton());
        expect(
          screen.getAllByRole("menuitem").map((item) => item.textContent),
        ).toEqual(["Edit bot", "Skills"]);
        fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });

        hold(screen.getByTestId("mobile-current-tile-title"));
        expect(
          screen.getByRole<HTMLInputElement>("textbox", { name: "Tab title" })
            .value,
        ).toBe("Chat title");
        cleanup();

        const onSwitch = vi.fn();
        renderBar(assistantId, onSwitch);
        press(avatarButton());
        expect(screen.getByRole("menu")).toBeTruthy();
        expect(onSwitch).not.toHaveBeenCalled();
      });
    });

    it("opens the title for editing on a hold, never on a tap", () => {
      seedOwnedChat();
      mountWriteGateFleet({
        servedBy: { computer: "host-A" },
        computers: { "host-A": "ready" },
      });
      render(
        <MobileCurrentTileBar
          epicId="epic-1"
          tabId="tab-1"
          inHeader={false}
          tile={CHAT_TILE}
          onSwitch={null}
          trailing={null}
        />,
      );
      fireEvent.click(screen.getByTestId("mobile-current-tile-title"));
      expect(screen.queryByRole("textbox")).toBeNull();

      hold(screen.getByTestId("mobile-current-tile-title"));
      const input = screen.getByRole<HTMLInputElement>("textbox", {
        name: "Tab title",
      });
      expect(input.value).toBe("Chat title");
    });

    it("sends a held terminal title's edit to the terminal's host", () => {
      terminalAuthority.capability = "capable";
      terminalAuthority.canMutate = true;
      terminalAuthority.displayTitle = "Authority title";
      render(
        <MobileCurrentTileBar
          epicId="epic-1"
          tabId="tab-1"
          inHeader={false}
          tile={TERMINAL_TILE}
          onSwitch={null}
          trailing={null}
        />,
      );
      hold(screen.getByTestId("mobile-current-tile-title"));
      const input = screen.getByRole("textbox", { name: "Tab title" });
      fireEvent.change(input, { target: { value: "  Build log  " } });
      fireEvent.keyDown(input, { key: "Enter" });
      expect(terminalAuthority.renames).toEqual([
        {
          hostId: "host-A",
          terminalId: "terminal-1",
          manualTitle: "Build log",
        },
      ]);
    });

    it.each(["Enter", "blur"])(
      "keeps a terminal title draft when its capability becomes unknown before %s",
      (action) => {
        terminalAuthority.capability = "capable";
        terminalAuthority.canMutate = true;
        terminalAuthority.displayTitle = "Authority title";
        const bar = () => (
          <MobileCurrentTileBar
            epicId="epic-1"
            tabId="tab-1"
            inHeader={false}
            tile={TERMINAL_TILE}
            onSwitch={null}
            trailing={null}
          />
        );
        const view = render(bar());
        hold(screen.getByTestId("mobile-current-tile-title"));
        const input = () =>
          screen.getByRole<HTMLInputElement>("textbox", { name: "Tab title" });
        fireEvent.change(input(), { target: { value: "Unsent title" } });
        terminalAuthority.capability = "unknown";
        terminalAuthority.canMutate = false;
        view.rerender(bar());
        if (action === "blur") fireEvent.blur(input());
        else fireEvent.keyDown(input(), { key: "Enter" });

        expect(terminalAuthority.renames).toEqual([]);
        expect(input().value).toBe("Unsent title");
        terminalAuthority.capability = "capable";
        terminalAuthority.canMutate = true;
        view.rerender(bar());
        fireEvent.keyDown(input(), { key: "Enter" });
        expect(terminalAuthority.renames).toEqual([
          {
            hostId: "host-A",
            terminalId: "terminal-1",
            manualTitle: "Unsent title",
          },
        ]);
      },
    );

    it("drops an open edit when another tile takes the bar", () => {
      seedOwnedChat();
      mountWriteGateFleet({
        servedBy: { computer: "host-A" },
        computers: { "host-A": "ready" },
      });
      const view = render(
        <MobileCurrentTileBar
          epicId="epic-1"
          tabId="tab-1"
          inHeader={false}
          tile={CHAT_TILE}
          onSwitch={null}
          trailing={null}
        />,
      );
      hold(screen.getByTestId("mobile-current-tile-title"));
      fireEvent.change(screen.getByRole("textbox", { name: "Tab title" }), {
        target: { value: "Meant for the chat" },
      });
      view.rerender(
        <MobileCurrentTileBar
          epicId="epic-1"
          tabId="tab-1"
          inHeader={false}
          tile={SPEC_TILE}
          onSwitch={null}
          trailing={null}
        />,
      );
      expect(screen.queryByRole("textbox")).toBeNull();
      expect(screen.getByTestId("mobile-current-tile-title").textContent).toBe(
        "Life Philosophy",
      );
    });

    describe("a chat whose computer cannot take the rename", () => {
      function renderChatBar(): void {
        render(
          <MobileCurrentTileBar
            epicId="epic-1"
            tabId="tab-1"
            inHeader={false}
            tile={CHAT_TILE}
            onSwitch={null}
            trailing={null}
          />,
        );
      }

      beforeEach(seedOwnedChat);

      it("keeps the title a label on Traycer cloud while the chat's computer is not ready", () => {
        mountWriteGateFleet({
          servedBy: "cloud",
          computers: { "host-A": "offline" },
        });
        renderChatBar();
        hold(screen.getByTestId("mobile-current-tile-title"));
        expect(screen.queryByRole("textbox")).toBeNull();
      });

      it("keeps the title a label on a computer while the chat's computer is offline", () => {
        mountWriteGateFleet({
          servedBy: { computer: "host-B" },
          computers: { "host-A": "offline", "host-B": "ready" },
        });
        renderChatBar();
        hold(screen.getByTestId("mobile-current-tile-title"));
        expect(screen.queryByRole("textbox")).toBeNull();
      });

      it("opens the title on a computer that is not yet dialed", () => {
        mountWriteGateFleet({
          servedBy: { computer: "host-B" },
          computers: { "host-A": "connecting", "host-B": "ready" },
        });
        renderChatBar();
        hold(screen.getByTestId("mobile-current-tile-title"));
        expect(
          screen.getByRole<HTMLInputElement>("textbox", { name: "Tab title" })
            .value,
        ).toBe("Chat title");
      });
    });

    it("keeps the title a label while the person's role is not known", () => {
      mocks.handle.current?.dispose();
      mocks.handle.current = newSession(null);
      render(
        <MobileCurrentTileBar
          epicId="epic-1"
          tabId="tab-1"
          inHeader={false}
          tile={SPEC_TILE}
          onSwitch={null}
          trailing={null}
        />,
      );
      hold(screen.getByTestId("mobile-current-tile-title"));
      expect(screen.queryByRole("textbox")).toBeNull();
    });

    it("keeps the wide pane's title a control that opens the tab list", () => {
      const onSwitch = vi.fn();
      render(
        <MobileCurrentTileBar
          epicId="epic-1"
          tabId="tab-1"
          inHeader={false}
          tile={SPEC_TILE}
          onSwitch={onSwitch}
          trailing={null}
        />,
      );
      hold(screen.getByTestId("mobile-current-tile-title"));
      expect(screen.queryByRole("textbox")).toBeNull();
      fireEvent.click(screen.getByTestId("mobile-tile-title-trigger"));
      expect(onSwitch).toHaveBeenCalledTimes(1);
    });
  });

  describe("renaming from the phone header's title (#4588)", () => {
    beforeEach(() => {
      vi.useFakeTimers();
      const slot = document.createElement("div");
      document.body.append(slot);
      useMobileHeaderStore.setState({ frontTabSlot: slot });
    });
    afterEach(() => {
      vi.useRealTimers();
      useMobileHeaderStore.getState().frontTabSlot?.remove();
      useMobileHeaderStore.setState({ frontTabSlot: null });
    });

    function renderInHeader(tile: EpicCanvasTileRef) {
      return render(
        <MobileCurrentTileBar
          epicId="epic-1"
          tabId="tab-1"
          inHeader
          tile={tile}
          onSwitch={null}
          trailing={null}
        />,
      );
    }

    function touch(type: "pointerDown" | "pointerUp", target: HTMLElement) {
      fireEvent[type](target, {
        pointerType: "touch",
        pointerId: 1,
        isPrimary: true,
        button: 0,
        ctrlKey: false,
      });
    }

    it("opens the title for editing on a hold, and sends the edit as the tab's rename", () => {
      terminalAuthority.capability = "capable";
      terminalAuthority.canMutate = true;
      terminalAuthority.displayTitle = "Authority title";
      renderInHeader(TERMINAL_TILE);
      const front = screen.getByTestId("mobile-front-tab");
      touch("pointerDown", front);
      // The press opens nothing while it is held.
      expect(screen.queryByTestId("mobile-open-tabs")).toBeNull();
      act(() => {
        vi.advanceTimersByTime(LONG_PRESS_MS);
      });
      expect(screen.queryByTestId("mobile-open-tabs")).toBeNull();
      touch("pointerUp", front);
      fireEvent.click(front);

      expect(screen.queryByTestId("mobile-open-tabs")).toBeNull();
      const input = screen.getByRole<HTMLInputElement>("textbox", {
        name: "Tab title",
      });
      expect(input.value).toBe("Authority title");
      fireEvent.change(input, { target: { value: "  Build log  " } });
      fireEvent.keyDown(input, { key: "Enter" });
      expect(terminalAuthority.renames).toEqual([
        {
          hostId: "host-A",
          terminalId: "terminal-1",
          manualTitle: "Build log",
        },
      ]);
    });

    it("never edits after a mouse press that leaves the title and is released elsewhere", () => {
      renderInHeader(SPEC_TILE);
      const front = screen.getByTestId("mobile-front-tab");
      fireEvent.pointerDown(front, {
        pointerType: "mouse",
        pointerId: 1,
        isPrimary: true,
        button: 0,
        ctrlKey: false,
      });
      fireEvent.pointerLeave(front, { pointerType: "mouse", pointerId: 1 });
      act(() => {
        vi.advanceTimersByTime(LONG_PRESS_MS);
      });
      fireEvent.pointerUp(document.body, {
        pointerType: "mouse",
        pointerId: 1,
        isPrimary: true,
        button: 0,
      });

      expect(screen.queryByRole("textbox")).toBeNull();
      expect(screen.queryByTestId("mobile-open-tabs")).toBeNull();
    });

    it("opens the tab list on a tap, and no edit", () => {
      renderInHeader(SPEC_TILE);
      const front = screen.getByTestId("mobile-front-tab");
      touch("pointerDown", front);
      touch("pointerUp", front);
      fireEvent.click(front);

      expect(screen.queryByRole("textbox")).toBeNull();
      expect(screen.getByTestId("mobile-open-tabs")).not.toBeNull();
    });

    it("keeps the title a tap that opens the tab list while the person's role is not known", () => {
      mocks.handle.current?.dispose();
      mocks.handle.current = newSession(null);
      renderInHeader(SPEC_TILE);
      const front = screen.getByTestId("mobile-front-tab");
      touch("pointerDown", front);
      act(() => {
        vi.advanceTimersByTime(LONG_PRESS_MS);
      });

      expect(screen.queryByRole("textbox")).toBeNull();
      expect(screen.getByTestId("mobile-open-tabs")).not.toBeNull();
    });
  });

  it("keeps an opened chat title header free of the pool label while the pool serves", () => {
    mountTestSelectionAuthority({ hosts: [] });
    render(
      <MobileCurrentTileBar
        epicId="epic-1"
        tabId="tab-1"
        inHeader={false}
        tile={CHAT_TILE}
        onSwitch={null}
        trailing={null}
      />,
    );

    expect(screen.getByTestId("mobile-current-tile-bar").textContent).toContain(
      "Chat title",
    );
    expect(screen.queryByText(POOL_HOST_LABEL, { exact: true })).toBeNull();
  });

  describe("a terminal tile", () => {
    beforeEach(() => {
      terminalAuthority.capability = "legacy";
      terminalAuthority.displayTitle = null;
      terminalAuthority.tabHostIds.length = 0;
      terminalLegacy.titleReadClients.length = 0;
    });

    it("binds the terminal's own host for the authority read it mounts outside any tile", () => {
      // Regression: the bar rendered the terminal control outside a
      // `<TabHostProvider>`, so selecting a terminal tile on a phone threw
      // above the tile's error boundary - and kept throwing on every reload,
      // since the same tile was re-selected.
      render(
        <MobileCurrentTileBar
          epicId="epic-1"
          tabId="tab-1"
          inHeader={false}
          tile={TERMINAL_TILE}
          onSwitch={null}
          trailing={null}
        />,
      );
      expect(terminalAuthority.tabHostIds.length).toBeGreaterThan(0);
      expect(
        terminalAuthority.tabHostIds.every((hostId) => hostId === "host-A"),
      ).toBe(true);
    });

    it("on a capable host shows the authority's title and makes no legacy terminal.list read", () => {
      terminalAuthority.capability = "capable";
      terminalAuthority.displayTitle = "Authority title";
      render(
        <MobileCurrentTileBar
          epicId="epic-1"
          tabId="tab-1"
          inHeader={false}
          tile={TERMINAL_TILE}
          onSwitch={null}
          trailing={null}
        />,
      );
      expect(screen.getByTestId("mobile-current-tile-title").textContent).toBe(
        "Authority title",
      );
      expect(terminalLegacy.titleReadClients.length).toBeGreaterThan(0);
      expect(
        terminalLegacy.titleReadClients.every((client) => client === null),
      ).toBe(true);
    });

    it("on a legacy host keeps the legacy title read", () => {
      terminalAuthority.capability = "legacy";
      render(
        <MobileCurrentTileBar
          epicId="epic-1"
          tabId="tab-1"
          inHeader={false}
          tile={TERMINAL_TILE}
          onSwitch={null}
          trailing={null}
        />,
      );
      expect(screen.getByTestId("mobile-current-tile-title").textContent).toBe(
        "Local presentation",
      );
      expect(terminalLegacy.titleReadClients).toContain(terminalLegacy.client);
    });

    it("while the capability is still unknown shows the authority's title and makes no legacy read", () => {
      terminalAuthority.capability = "unknown";
      terminalAuthority.displayTitle = "Deciding";
      render(
        <MobileCurrentTileBar
          epicId="epic-1"
          tabId="tab-1"
          inHeader={false}
          tile={TERMINAL_TILE}
          onSwitch={null}
          trailing={null}
        />,
      );
      expect(terminalLegacy.titleReadClients.length).toBeGreaterThan(0);
      expect(
        terminalLegacy.titleReadClients.every((client) => client === null),
      ).toBe(true);
      expect(screen.getByTestId("mobile-current-tile-title").textContent).toBe(
        "Deciding",
      );
    });

    it("draws no pictures of attached people in the phone's current-tile bar", () => {
      terminalDirectory.set("phone-viewer", {
        displayName: "Phone Viewer",
        avatarUrl: "https://images.example.test/phone-viewer.png",
      });

      render(
        <PersonMembersContext.Provider value={terminalDirectoryResolver}>
          <MobileCurrentTileBar
            epicId="epic-1"
            tabId="tab-1"
            inHeader={false}
            tile={TERMINAL_TILE}
            onSwitch={null}
            trailing={null}
          />
        </PersonMembersContext.Provider>,
      );

      expect(screen.getByTestId("mobile-current-tile-title")).toBeTruthy();
      expect(screen.queryByTestId("terminal-viewers")).toBeNull();
      expect(screen.queryAllByTestId("person-avatar")).toHaveLength(0);
    });
  });

  describe("stream-syncing report", () => {
    beforeEach(() => {
      chatSyncMock.current.value = {
        status: "closed",
        hasContent: false,
        wake: chatWakeSpy,
      };
      chatSyncMock.calls.length = 0;
      chatWakeSpy.mockClear();
      useSurfaceSyncStore.setState({ entries: {} });
    });

    function renderChatBar(input: {
      readonly chat: ChatStreamSyncState;
      readonly tile: EpicCanvasTileRef;
    }): void {
      chatSyncMock.current.value = input.chat;
      render(
        <MobileCurrentTileBar
          epicId="epic-1"
          tabId="tab-1"
          inHeader={false}

          tile={input.tile}
          onSwitch={null}
          trailing={null}
        />,
      );
    }

    // Entries are keyed by PUBLISHER token, not by surface, so a lookup finds
    // the one whose `key` names this surface.
    function publishedFor(surfaceKey: string): SurfaceSyncEntry | undefined {
      return Object.values(useSurfaceSyncStore.getState().entries).find(
        (entry) => entry.key === surfaceKey,
      );
    }

    function published(): SurfaceSyncEntry | undefined {
      return publishedFor(`chat:host-A:${CHAT_TILE.id}`);
    }

    it("renders no bar of its own - it reports instead", () => {
      // The one element lives in the app shell, so a hand-off changes what the
      // indicator says rather than which element is saying it.
      renderChatBar({
        tile: CHAT_TILE,
        chat: { status: "reconnecting", hasContent: true, wake: chatWakeSpy },
      });
      expect(screen.queryByTestId("chat-stream-syncing-bar")).toBeNull();
      expect(screen.queryByTestId("session-connectivity-strip-bar")).toBeNull();
    });

    it("reports a running spell while its own stream is away with content up", () => {
      renderChatBar({
        tile: CHAT_TILE,
        chat: { status: "reconnecting", hasContent: true, wake: chatWakeSpy },
      });
      expect(published()?.spell.syncing).toBe(true);
      expect(published()?.label).toBe("Agent");
      expect(published()?.rank).toBe(SURFACE_SYNC_RANK.chat);
    });

    it("reports nothing running while the stream is healthy", () => {
      renderChatBar({
        tile: CHAT_TILE,
        chat: { status: "open", hasContent: true, wake: chatWakeSpy },
      });
      expect(published()?.spell.syncing).toBe(false);
    });

    it("reports nothing running on a cold chat with nothing on screen", () => {
      renderChatBar({
        tile: CHAT_TILE,
        chat: { status: "connecting", hasContent: false, wake: chatWakeSpy },
      });
      expect(published()?.spell.syncing).toBe(false);
    });

    it("carries the chat's OWN wake, so Retry reaches this chat's socket", () => {
      renderChatBar({
        tile: CHAT_TILE,
        chat: { status: "reconnecting", hasContent: true, wake: chatWakeSpy },
      });
      published()?.wake?.();
      expect(chatWakeSpy).toHaveBeenCalledTimes(1);
    });

    it("never reports a running spell for a tile that is not a chat", () => {
      // Its stream is either covered by the Epic's report or already narrated
      // by the tile itself.
      renderChatBar({
        tile: SPEC_TILE,
        chat: { status: "reconnecting", hasContent: true, wake: chatWakeSpy },
      });
      expect(publishedFor(`chat:host-A:${SPEC_TILE.id}`)?.spell.syncing).toBe(
        false,
      );
      expect(chatSyncMock.calls.every((call) => call[2] === null)).toBe(true);
    });

    it("reads the chat stream on the tile's OWN host, not the app's", () => {
      renderChatBar({
        tile: CHAT_TILE,
        chat: { status: "open", hasContent: true, wake: chatWakeSpy },
      });
      expect(chatSyncMock.calls).toContainEqual([
        "epic-1",
        CHAT_TILE.id,
        "host-A",
      ]);
    });

    it("withdraws its report when the tile goes away", () => {
      // A closed surface is no longer a claim about anything; leaving the entry
      // behind would hold the indicator open over a stream nobody is watching.
      const view = render(
        <MobileCurrentTileBar
          epicId="epic-1"
          tabId="tab-1"
          inHeader={false}
          tile={CHAT_TILE}
          onSwitch={null}
          trailing={null}
        />,
      );
      expect(published()).toBeDefined();
      view.unmount();
      expect(published()).toBeUndefined();
    });

    it("does not inherit a prior chat's escalation when the same content id is shown on another host", () => {
      vi.useFakeTimers();
      try {
        const aTile: EpicCanvasTileRef = { ...CHAT_TILE, hostId: "host-A" };
        const bTile: EpicCanvasTileRef = {
          ...CHAT_TILE,
          instanceId: "inst-2-host-b",
          hostId: "host-B",
        };
        chatSyncMock.current.value = {
          status: "reconnecting",
          hasContent: true,
          wake: chatWakeSpy,
        };
        const view = render(
          <MobileCurrentTileBar
            epicId="epic-1"
            tabId="tab-1"
            inHeader={false}
            tile={aTile}
            onSwitch={null}
            trailing={null}
          />,
        );
        act(() => {
          vi.advanceTimersByTime(LINK_DOWN_ESCALATION_MS);
        });
        expect(
          publishedFor(`chat:host-A:${CHAT_TILE.id}`)?.spell.escalated,
        ).toBe(true);

        view.rerender(
          <MobileCurrentTileBar
            epicId="epic-1"
            tabId="tab-1"
            inHeader={false}
            tile={bTile}
            onSwitch={null}
            trailing={null}
          />,
        );
        expect(publishedFor(`chat:host-A:${CHAT_TILE.id}`)).toBeUndefined();
        const bEntry = publishedFor(`chat:host-B:${CHAT_TILE.id}`);
        expect(bEntry?.spell.syncing).toBe(true);
        expect(bEntry?.spell.escalated).toBe(false);

        act(() => {
          vi.advanceTimersByTime(LINK_DOWN_ESCALATION_MS);
        });
        expect(
          publishedFor(`chat:host-B:${CHAT_TILE.id}`)?.spell.escalated,
        ).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
