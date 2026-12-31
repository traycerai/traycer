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
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { TileMinimapContext } from "@/components/epic-canvas/tile-minimap/tile-minimap-context";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import { DEFAULT_THEME_PRESET } from "@/lib/theme-presets";
import { ResolvedThemeContext } from "@/providers/use-resolved-theme";
import {
  chatDockKey,
  useChatDockOpenStore,
} from "@/stores/chats/chat-dock-open-store";
import {
  clearCourierReply,
  readCourierReply,
} from "@/stores/courier/courier-reply-store";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";
import { useChatTranscriptJumpStore } from "@/stores/chats/chat-transcript-jump-store";
import {
  choiceField,
  fileEditPermissionRequest,
  inputRequest,
  OWNER_ACCESS,
  openRequestSession,
  permissionRequest,
  questionInput,
  REQUEST_IDS,
  seatRequests,
  type RequestSession,
} from "@/stores/chats/__tests__/request-test-support";

const mockSession = vi.hoisted<{
  handle: ChatSessionStoreHandle | null;
  byHost: Map<string, ChatSessionStoreHandle>;
  phone: boolean;
}>(() => ({ handle: null, byHost: new Map(), phone: false }));

vi.mock("@/components/chat/segments/use-approval-settings-reach", () => ({
  useApprovalSettingsReach: () => ({ canOpenJudge: true, canDraftRule: true }),
}));
vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => mockSession.phone,
}));
vi.mock("@/lib/registries/chat-session-registry", () => ({
  useExistingChatSessionHandle: (
    _epicId: string,
    _chat: string,
    hostId: string | null,
  ) => mockSession.byHost.get(hostId ?? "") ?? mockSession.handle,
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
  imageWaitsFor: null,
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
  useChatTranscriptJumpStore.setState({ requestsByTileId: {} });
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
  mockSession.byHost.clear();
  mockSession.phone = false;
  clearCourierReply({ hostId: SCOPE.hostId, chatId: SCOPE.chatId });
  coolAllEpics();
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
        <ChatAttachmentScopeContext.Provider
          value={{
            ...SCOPE,
            ...(tileInstanceId === null
              ? {}
              : { transcriptJump: { tileInstanceId, publicId: null } }),
          }}
        >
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
  return Object.values(
    useChatTranscriptJumpStore.getState().requestsByTileId,
  )[0];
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

    fireEvent.click(screen.getByRole("button", { name: "Next request" }));
    expect(jumpRequest()).toMatchObject({
      target: { kind: "block", blockId: WITH_PICK.blockId },
      tileInstanceId: "tile-1",
    });

    fireEvent.click(screen.getByRole("button", { name: "Next request" }));
    expect(jumpRequest()).toMatchObject({
      target: { kind: "block", blockId: NO_PICK.blockId },
      tileInstanceId: "tile-1",
    });

    fireEvent.click(screen.getByRole("button", { name: "Previous request" }));
    expect(jumpRequest()).toMatchObject({
      target: { kind: "block", blockId: WITH_PICK.blockId },
      tileInstanceId: "tile-1",
    });

    fireEvent.click(screen.getByTestId("chat-dock-requests-chip"));
    fireEvent.click(
      within(screen.getByTestId("open-requests-list")).getByRole("button", {
        name: /Account/,
      }),
    );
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

  it("lists a question about a change in a service by that question", () => {
    const base = permissionRequest("change", {});
    seatRequests(session, OWNER_ACCESS, [
      {
        ...base,
        payload: {
          ...base.payload,
          change: {
            provider: "sentry",
            question: "Resolve this issue in Sentry?",
            subject: "CHECKOUT-42 · checkout-web",
            url: null,
            always: null,
          },
        },
      },
    ]);
    renderLine(null, true);

    fireEvent.click(screen.getByTestId("chat-dock-requests-chip"));

    expect(
      within(screen.getByTestId("open-requests-list")).getByRole("button", {
        name: /Resolve this issue in Sentry\?/,
      }),
    ).toBeDefined();
  });

  it("titles a post's request by its question, without the text it sends", () => {
    const base = permissionRequest("post", {});
    seatRequests(session, OWNER_ACCESS, [
      {
        ...base,
        payload: {
          ...base.payload,
          approval: {
            kind: "tool",
            card: {
              approvalId: "approval-post",
              toolName: "mcp__traycer_a2a__traycer_post",
              description: "Post in #run-4?\n\nDeployed.",
              input: null,
              requestedAt: 1,
              kind: "tool",
              planId: null,
              actions: [],
              reason: null,
              reviewing: null,
            },
          },
        },
      },
    ]);
    renderLine(null, true);

    fireEvent.click(screen.getByTestId("chat-dock-requests-chip"));

    const list = screen.getByTestId("open-requests-list");
    expect(within(list).getByText("Post in #run-4?")).toBeDefined();
    expect(within(list).queryByText(/Deployed\./)).toBeNull();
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
      mockSession.byHost.set("host-b", emptySession.handle);
      render(
        withProviders(
          <>
            <RequestsLineHarness mounted />
            <ChatAttachmentScopeContext.Provider
              value={{ ...SCOPE, hostId: "host-b" }}
            >
              <RequestsLineHarness mounted />
            </ChatAttachmentScopeContext.Provider>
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

    fireEvent.click(screen.getByTestId("chat-dock-requests-chip"));
    const liveList = screen.getByTestId("open-requests-list");

    expect(
      within(liveList)
        .getByRole("button", { name: /Region/ })
        .getAttribute("aria-current"),
    ).toBe("true");
    expect(
      within(liveList)
        .getByRole("button", { name: /Account/ })
        .getAttribute("aria-current"),
    ).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Next request" }));

    expect(screen.queryByTestId("open-requests-list")).toBeNull();
    expect(
      screen.getByTestId("chat-dock-requests-chip").getAttribute("aria-label"),
    ).toContain("2 of 2");
    expect(jumpRequest()).toMatchObject({
      target: { kind: "block", blockId: NO_PICK.blockId },
      tileInstanceId: "tile-1",
    });
  });

  it("offers Reply for question rows (not permissions) in the Courier dock list and sheet, and arms the reply bar", () => {
    const permission = fileEditPermissionRequest(
      "perm-1",
      ["/repo/src/a.ts"],
      {},
    );
    seatRequests(session, OWNER_ACCESS, [WITH_PICK, permission]);
    warmEpic(REQUEST_IDS.epicId, [
      chatProjection(REQUEST_IDS.chatId, {
        title: "Release helper",
        userId: "owner-1",
        hostId: SCOPE.hostId,
        chatKind: "bot",
      }),
    ]);
    const epicHandle = __getOpenEpicRegistryForTests().peek(REQUEST_IDS.epicId);
    if (epicHandle === null) throw new Error("epic handle not warm");

    const { unmount } = render(
      withProviders(
        <EpicSessionContext value={epicHandle}>
          <CourierSkinContext value>
            <RequestsLineHarness mounted />
          </CourierSkinContext>
        </EpicSessionContext>,
        "tile-1",
      ),
    );
    fireEvent.click(screen.getByTestId("chat-dock-requests-chip"));
    const list = screen.getByTestId("open-requests-list");
    expect(within(list).getByText(/Edit/)).toBeDefined();
    expect(
      within(list).queryByRole("button", { name: /Reply to Edit/ }),
    ).toBeNull();
    fireEvent.click(
      within(list).getByRole("button", { name: "Reply to Currency" }),
    );
    expect(screen.queryByTestId("open-requests-list")).toBeNull();
    expect(
      readCourierReply({ hostId: SCOPE.hostId, chatId: SCOPE.chatId }),
    ).toEqual({
      author: "Release helper",
      text: "Currency\n\nQuestion c",
      quoted: { kind: "block", blockId: WITH_PICK.blockId },
    });
    unmount();
    clearCourierReply({ hostId: SCOPE.hostId, chatId: SCOPE.chatId });

    mockSession.phone = true;
    render(
      withProviders(
        <EpicSessionContext value={epicHandle}>
          <CourierSkinContext value>
            <SheetChipHarness />
          </CourierSkinContext>
        </EpicSessionContext>,
        "tile-1",
      ),
    );
    fireEvent.click(screen.getByTestId("open-requests-chip"));
    const sheet = screen.getByTestId("open-requests-sheet");
    expect(
      within(sheet).queryByRole("button", { name: /Reply to Edit/ }),
    ).toBeNull();
    fireEvent.click(
      within(sheet).getByRole("button", { name: "Reply to Currency" }),
    );
    expect(screen.queryByTestId("open-requests-sheet")).toBeNull();
    expect(
      readCourierReply({ hostId: SCOPE.hostId, chatId: SCOPE.chatId }),
    ).toEqual({
      author: "Release helper",
      text: "Currency\n\nQuestion c",
      quoted: { kind: "block", blockId: WITH_PICK.blockId },
    });
  });

  it("omits Reply in the open requests list outside Courier view", () => {
    seatRequests(session, OWNER_ACCESS, [WITH_PICK]);
    renderLine("tile-1", true);

    fireEvent.click(screen.getByTestId("chat-dock-requests-chip"));
    const list = screen.getByTestId("open-requests-list");

    expect(
      within(list).queryByRole("button", { name: "Reply to Currency" }),
    ).toBeNull();
  });
});
