import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { ChatAttachmentScopeContext } from "@/components/chat/chat-attachment-scope-context";
import { ChatDockLineSegment } from "@/components/chat/chat-dock-compact-strip";
import {
  ChatTileSessionContext,
  useChatTileSession,
} from "@/components/chat/chat-tile-session-context";
import { TileMinimapContext } from "@/components/epic-canvas/tile-minimap/tile-minimap-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import { DEFAULT_THEME_PRESET } from "@/lib/theme-presets";
import { ResolvedThemeContext } from "@/providers/use-resolved-theme";
import {
  chatDockKey,
  useChatDockOpenStore,
} from "@/stores/chats/chat-dock-open-store";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";
import {
  chatTranscriptJumpKey,
  useChatTranscriptJumpStore,
} from "@/stores/chats/chat-transcript-jump-store";
import {
  choiceField,
  fileEditPermissionRequest,
  inputRequest,
  OWNER_ACCESS,
  openRequestSession,
  questionInput,
  REQUEST_IDS,
  seatRequests,
  type RequestSession,
} from "@/stores/chats/__tests__/request-test-support";

const mockSession = vi.hoisted<{
  handle: ChatSessionStoreHandle | null;
  byTile: Map<string, ChatSessionStoreHandle>;
  phone: boolean;
}>(() => ({ handle: null, byTile: new Map(), phone: false }));

vi.mock("@/components/chat/segments/use-approval-settings-reach", () => ({
  useApprovalSettingsReach: () => ({ canOpenJudge: true, canDraftRule: true }),
}));
vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => mockSession.phone,
}));
vi.mock("@/lib/registries/chat-session-registry", () => ({
  useExistingChatSessionHandle: () => {
    const address = useChatTileSession()?.address;
    const tileHandle =
      address === undefined || typeof address === "string"
        ? undefined
        : mockSession.byTile.get(address.tileInstanceId);
    return tileHandle ?? mockSession.handle;
  },
  useChatSessionHandle: () => null,
  getChatSessionRegistry: () => ({
    peek: () => null,
    subscribe: () => () => undefined,
  }),
}));

import { OpenRequestsSheetChip } from "@/components/chat/open-requests-bar";
import { OpenRequestsReader } from "@/components/chat/open-requests-reader";
import {
  OpenRequestsShownContext,
  useOpenRequestsShown,
  useOpenRequestsShownSlot,
} from "@/components/chat/open-requests-shown";

const CHAT_KEY = chatDockKey(REQUEST_IDS.epicId, REQUEST_IDS.chatId);

const SCOPE = {
  epicId: REQUEST_IDS.epicId,
  chatId: REQUEST_IDS.chatId,
  hostId: "host-a",
  servingHostId: "host-a",
  computerOutOfReach: false,
  hostVersion: null,
  client: null,
};

const WITH_PICK = inputRequest(
  "with-pick",
  questionInput("Currency", [choiceField("c", {})]),
  {},
);
const OTHER_WITH_PICK = inputRequest(
  "other-with-pick",
  questionInput("Region", [choiceField("r", {})]),
  {},
);
const NO_PICK = inputRequest(
  "no-pick",
  questionInput("Account", [choiceField("a", { pick: null })]),
  {},
);

let session: RequestSession;

function resetStores(): void {
  useChatTranscriptJumpStore.setState({ requestsByChatId: {} });
  useChatDockOpenStore.setState({
    openByChat: new Map(),
    queueCollapsedByHostChat: new Map(),
  });
}

beforeEach(() => {
  session = openRequestSession(true);
  mockSession.handle = session.handle;
  resetStores();
});

afterEach(() => {
  cleanup();
  session.handle.dispose();
  mockSession.handle = null;
  mockSession.byTile.clear();
  mockSession.phone = false;
  resetStores();
});

function RequestsLineProbe(): ReactNode {
  const shown = useOpenRequestsShown();
  if (shown === null) return null;
  return (
    <div>
      <ChatDockLineSegment section={shown.line.section} wordsShown={false} />
      {shown.line.list}
    </div>
  );
}

function RequestsLineHarness(props: { readonly mounted: boolean }): ReactNode {
  const slot = useOpenRequestsShownSlot(REQUEST_IDS.epicId, REQUEST_IDS.chatId);
  return (
    <OpenRequestsShownContext value={slot}>
      {props.mounted ? <OpenRequestsReader /> : null}
      <RequestsLineProbe />
    </OpenRequestsShownContext>
  );
}

function SheetChipProbe(): ReactNode {
  const shown = useOpenRequestsShown();
  return shown === null ? null : (
    <OpenRequestsSheetChip entries={shown.entries} />
  );
}

function SheetChipHarness(): ReactNode {
  const slot = useOpenRequestsShownSlot(REQUEST_IDS.epicId, REQUEST_IDS.chatId);
  return (
    <OpenRequestsShownContext value={slot}>
      <OpenRequestsReader />
      <SheetChipProbe />
    </OpenRequestsShownContext>
  );
}

function withProviders(node: ReactNode, tileInstanceId: string | null) {
  return (
    <ResolvedThemeContext.Provider
      value={{ resolvedTheme: "light", themePreset: DEFAULT_THEME_PRESET }}
    >
      <TooltipProvider>
        <ChatAttachmentScopeContext.Provider value={SCOPE}>
          <TileMinimapContext.Provider value={tileInstanceId}>
            {node}
          </TileMinimapContext.Provider>
        </ChatAttachmentScopeContext.Provider>
      </TooltipProvider>
    </ResolvedThemeContext.Provider>
  );
}

function renderLine(tileInstanceId: string | null, mounted: boolean) {
  return render(
    withProviders(<RequestsLineHarness mounted={mounted} />, tileInstanceId),
  );
}

function jumpRequest() {
  return useChatTranscriptJumpStore.getState().requestsByChatId[
    chatTranscriptJumpKey("host-a", REQUEST_IDS.chatId)
  ];
}

describe("OpenRequestsReader", () => {
  it("counts the open requests by kind in the chip label", () => {
    seatRequests(session, OWNER_ACCESS, [WITH_PICK, OTHER_WITH_PICK]);
    renderLine(null, true);

    const chip = screen.getByTestId("chat-dock-requests-chip");
    expect(chip.querySelector("[data-chip-count]")?.textContent).toBe("2");
    expect(chip.getAttribute("aria-label")).toBe("2 need you: 2 Questions");
  });

  it("publishes nothing at zero requests or while unmounted, and clears when the reader unmounts", () => {
    seatRequests(session, OWNER_ACCESS, []);
    const emptyView = renderLine(null, true);
    expect(screen.queryByTestId("chat-dock-requests-chip")).toBeNull();
    emptyView.unmount();

    seatRequests(session, OWNER_ACCESS, [WITH_PICK, OTHER_WITH_PICK]);
    const view = renderLine(null, false);
    expect(screen.queryByTestId("chat-dock-requests-chip")).toBeNull();

    view.rerender(withProviders(<RequestsLineHarness mounted />, null));
    expect(screen.getByTestId("chat-dock-requests-chip")).toBeDefined();

    view.rerender(withProviders(<RequestsLineHarness mounted={false} />, null));
    expect(screen.queryByTestId("chat-dock-requests-chip")).toBeNull();
  });

  it("steps through the requests with rows and Previous/Next, scrolling only its own tile", () => {
    seatRequests(session, OWNER_ACCESS, [WITH_PICK, NO_PICK]);
    renderLine("tile-1", true);

    fireEvent.click(screen.getByTestId("chat-dock-requests-chip"));
    const list = screen.getByTestId("open-requests-list");

    fireEvent.click(within(list).getByRole("button", { name: "Next request" }));
    expect(jumpRequest()).toMatchObject({
      target: { kind: "block", blockId: WITH_PICK.blockId },
      tileInstanceId: "tile-1",
    });

    fireEvent.click(within(list).getByRole("button", { name: "Next request" }));
    expect(jumpRequest()).toMatchObject({
      target: { kind: "block", blockId: NO_PICK.blockId },
      tileInstanceId: "tile-1",
    });

    fireEvent.click(
      within(list).getByRole("button", { name: "Previous request" }),
    );
    expect(jumpRequest()).toMatchObject({
      target: { kind: "block", blockId: WITH_PICK.blockId },
      tileInstanceId: "tile-1",
    });

    fireEvent.click(within(list).getByRole("button", { name: /Account/ }));
    expect(jumpRequest()).toMatchObject({
      target: { kind: "block", blockId: NO_PICK.blockId },
      tileInstanceId: "tile-1",
    });
  });

  it("closes the open list on Escape and returns focus to the chip", () => {
    seatRequests(session, OWNER_ACCESS, [WITH_PICK]);
    renderLine(null, true);

    const chip = screen.getByTestId("chat-dock-requests-chip");
    fireEvent.click(chip);
    const list = screen.getByTestId("open-requests-list");
    const row = within(list).getByRole("button", { name: /Currency/ });
    row.focus();

    fireEvent.keyDown(row, { key: "Escape" });

    expect(screen.queryByTestId("open-requests-list")).toBeNull();
    expect(useChatDockOpenStore.getState().openByChat.has(CHAT_KEY)).toBe(
      false,
    );
    expect(document.activeElement).toBe(chip);
  });

  it("closes the store entry when the requests empty", () => {
    seatRequests(session, OWNER_ACCESS, [WITH_PICK]);
    renderLine(null, true);

    fireEvent.click(screen.getByTestId("chat-dock-requests-chip"));
    expect(screen.getByTestId("open-requests-list")).toBeDefined();
    expect(useChatDockOpenStore.getState().openByChat.has(CHAT_KEY)).toBe(true);

    act(() => {
      seatRequests(session, OWNER_ACCESS, []);
    });

    expect(screen.queryByTestId("open-requests-list")).toBeNull();
    expect(useChatDockOpenStore.getState().openByChat.has(CHAT_KEY)).toBe(
      false,
    );
  });

  it("names a file edit's request on a phone by its path under the workspace folder", () => {
    seatRequests(session, OWNER_ACCESS, [
      fileEditPermissionRequest("edit", ["/repo/src/a.ts"], {}),
    ]);
    session.handle.store.setState({
      worktreeBinding: {
        entries: [
          {
            workspacePath: "/repo",
            mode: "local",
            repoIdentifier: null,
            worktreePath: null,
            branch: null,
            isPrimary: true,
            isImported: false,
            setupState: "not_required",
            setupTerminalSessionId: null,
            setupExitCode: null,
            setupFailedAt: null,
            createdAt: 0,
          },
        ],
      },
    });
    mockSession.phone = true;
    renderLine(null, true);

    fireEvent.click(screen.getByTestId("chat-dock-requests-chip"));

    expect(
      within(screen.getByTestId("open-requests-list")).getByText(
        "Edit src/a.ts",
      ),
    ).toBeDefined();
  });

  it("on a phone, tapping an own request row closes the list and jumps to its card", () => {
    seatRequests(session, OWNER_ACCESS, [WITH_PICK, NO_PICK]);
    mockSession.phone = true;
    renderLine("tile-1", true);

    fireEvent.click(screen.getByTestId("chat-dock-requests-chip"));
    const list = screen.getByTestId("open-requests-list");
    expect(
      within(list).queryByRole("button", { name: "Previous request" }),
    ).toBeNull();
    expect(
      within(list).queryByRole("button", { name: "Next request" }),
    ).toBeNull();

    fireEvent.click(within(list).getByRole("button", { name: /Currency/ }));

    expect(screen.queryByTestId("open-requests-list")).toBeNull();
    expect(useChatDockOpenStore.getState().openByChat.has(CHAT_KEY)).toBe(
      false,
    );
    expect(jumpRequest()).toMatchObject({
      target: { kind: "block", blockId: WITH_PICK.blockId },
      tileInstanceId: "tile-1",
    });
  });

  it("OpenRequestsSheetChip lists every open request in the sheet and closes on a row tap", () => {
    seatRequests(session, OWNER_ACCESS, [WITH_PICK, NO_PICK]);
    mockSession.phone = true;
    render(withProviders(<SheetChipHarness />, "tile-1"));

    fireEvent.click(screen.getByTestId("open-requests-chip"));
    const sheet = screen.getByTestId("open-requests-sheet");
    expect(
      within(sheet).getByRole("button", { name: /Currency/ }),
    ).toBeDefined();
    expect(
      within(sheet).getByRole("button", { name: /Account/ }),
    ).toBeDefined();

    fireEvent.click(within(sheet).getByRole("button", { name: /Currency/ }));

    expect(screen.queryByTestId("open-requests-sheet")).toBeNull();
    expect(jumpRequest()).toMatchObject({
      target: { kind: "block", blockId: WITH_PICK.blockId },
      tileInstanceId: "tile-1",
    });
  });

  it("V5: an empty second pane on the same chat does not close the first pane's open list until the first settles", () => {
    const emptySession = openRequestSession(true);
    try {
      seatRequests(session, OWNER_ACCESS, [WITH_PICK]);
      seatRequests(emptySession, OWNER_ACCESS, []);
      mockSession.byTile.set("t-2", emptySession.handle);
      render(
        withProviders(
          <>
            <ChatTileSessionContext
              value={{
                epicId: REQUEST_IDS.epicId,
                address: { chatId: REQUEST_IDS.chatId, tileInstanceId: "t-1" },
                hostId: "host-a",
              }}
            >
              <RequestsLineHarness mounted />
            </ChatTileSessionContext>
            <ChatTileSessionContext
              value={{
                epicId: REQUEST_IDS.epicId,
                address: { chatId: REQUEST_IDS.chatId, tileInstanceId: "t-2" },
                hostId: "host-a",
              }}
            >
              <RequestsLineHarness mounted />
            </ChatTileSessionContext>
          </>,
          null,
        ),
      );

      fireEvent.click(screen.getByTestId("chat-dock-requests-chip"));
      expect(screen.getByTestId("open-requests-list")).toBeDefined();
      expect(useChatDockOpenStore.getState().openByChat.has(CHAT_KEY)).toBe(
        true,
      );

      act(() => {
        seatRequests(session, OWNER_ACCESS, []);
      });

      expect(screen.queryByTestId("open-requests-list")).toBeNull();
      expect(useChatDockOpenStore.getState().openByChat.has(CHAT_KEY)).toBe(
        false,
      );
    } finally {
      emptySession.handle.dispose();
    }
  });

  it("V6: preserves the current request by identity when an earlier request settles, so Next advances to the following one", () => {
    seatRequests(session, OWNER_ACCESS, [WITH_PICK, OTHER_WITH_PICK, NO_PICK]);
    renderLine("tile-1", true);

    fireEvent.click(screen.getByTestId("chat-dock-requests-chip"));
    const list = screen.getByTestId("open-requests-list");

    fireEvent.click(within(list).getByRole("button", { name: /Region/ }));
    expect(
      within(list)
        .getByRole("button", { name: /Region/ })
        .getAttribute("aria-current"),
    ).toBe("true");

    act(() => {
      seatRequests(session, OWNER_ACCESS, [OTHER_WITH_PICK, NO_PICK]);
    });

    expect(
      within(list)
        .getByRole("button", { name: /Region/ })
        .getAttribute("aria-current"),
    ).toBe("true");
    expect(
      within(list)
        .getByRole("button", { name: /Account/ })
        .getAttribute("aria-current"),
    ).toBeNull();

    fireEvent.click(within(list).getByRole("button", { name: "Next request" }));

    expect(
      within(list)
        .getByRole("button", { name: /Account/ })
        .getAttribute("aria-current"),
    ).toBe("true");
    expect(jumpRequest()).toMatchObject({
      target: { kind: "block", blockId: NO_PICK.blockId },
      tileInstanceId: "tile-1",
    });
  });
});
