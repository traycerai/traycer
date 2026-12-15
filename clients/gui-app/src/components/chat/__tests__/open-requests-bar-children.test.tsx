import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { ChatAttachmentScopeContext } from "@/components/chat/chat-attachment-scope-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import { DEFAULT_THEME_PRESET } from "@/lib/theme-presets";
import { ResolvedThemeContext } from "@/providers/use-resolved-theme";
import { disposeAllChatSessions } from "@/lib/registries/chat-session-registry";
import { coolAllEpics } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  chatTranscriptJumpKey,
  useChatTranscriptJumpStore,
} from "@/stores/chats/chat-transcript-jump-store";
import {
  choiceField,
  fileEditPermissionRequest,
  inputRequest,
  permissionRequest,
  questionInput,
} from "@/stores/chats/__tests__/request-test-support";
import { __resetHostNotificationsStoreForTests } from "@/stores/notifications/host-notifications-store";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";
import {
  EPIC,
  EpicSession,
  holdSession,
  PARENT,
  requestRow,
  seedRows,
  warmTree,
} from "./child-request-support";

const mocks = vi.hoisted(() => ({
  openTile: vi.fn(),
  scrolled: vi.fn(),
  acquired: [] as Array<readonly [string, string, boolean]>,
  handles: new Map<string, ChatSessionStoreHandle>(),
  phone: false,
}));

vi.mock("@/components/chat/segments/use-approval-settings-reach", () => ({
  useApprovalSettingsReach: () => ({ canOpenJudge: true, canDraftRule: true }),
}));
vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => mocks.phone,
}));

vi.mock("@/lib/registries/chat-session-registry", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/registries/chat-session-registry")
  >()),
  useChatSessionHandle: (chatId: string, hostId: string, enabled: boolean) => {
    mocks.acquired.push([chatId, hostId, enabled]);
    return mocks.handles.get(chatId) ?? null;
  },
}));
vi.mock("@/lib/bots-in-tasks/use-set-aside-chat", () => ({
  useSetAsideChat: () => false,
}));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: mocks.openTile }),
}));
vi.mock("@/hooks/epic/use-epic-agent-open-ref", () => ({
  useEpicAgentOpenRef: (input: { readonly nodeId: string }) => () => ({
    openedFor: input.nodeId,
  }),
}));
vi.mock("@/hooks/epics/use-collaborator-display-name", () => ({
  useCollaboratorDisplayName: () => "Priya",
}));
vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({ openSettings: () => undefined }),
}));

import { ChatSurfaceAttentionContext } from "@/components/chat/chat-surface-attention-context";
import {
  ChildRequestSessions,
  OpenRequestsBar,
} from "@/components/chat/open-requests-bar";
import {
  useChildChatRequests,
  useOpenChatRequests,
} from "@/components/chat/use-open-chat-requests";

const SCOPE = {
  epicId: EPIC,
  chatId: PARENT,
  hostId: "host-a",
  servingHostId: "host-a",
  computerOutOfReach: false,
  hostVersion: null,
  client: null,
};

const NO_PICK = inputRequest(
  "no-pick",
  questionInput("Account", [choiceField("a", { pick: null })]),
  {},
);

/** What the composer slot draws: the child sessions, then the bar. */
function Surface(): ReactNode {
  const own = useOpenChatRequests();
  const children = useChildChatRequests();
  return (
    <>
      <ChildRequestSessions chats={children.asking} />
      {own.length + children.requests.length === 0 ? null : (
        <OpenRequestsBar requests={own} childRequests={children.requests} />
      )}
    </>
  );
}

function surfaceTree(
  attention: { readonly surfaceId: string; readonly attending: boolean } | null,
): ReactNode {
  return (
    <ResolvedThemeContext.Provider
      value={{ resolvedTheme: "light", themePreset: DEFAULT_THEME_PRESET }}
    >
      <TooltipProvider>
        <EpicSession>
          <ChatAttachmentScopeContext.Provider value={SCOPE}>
            <ChatSurfaceAttentionContext value={attention}>
              <Surface />
            </ChatSurfaceAttentionContext>
          </ChatAttachmentScopeContext.Provider>
        </EpicSession>
      </TooltipProvider>
    </ResolvedThemeContext.Provider>
  );
}

function renderSurface() {
  return render(surfaceTree(null));
}

function asking(chatId: string) {
  return requestRow({
    chatId,
    requestKind: "permission",
    epicId: EPIC,
    resolvedAt: null,
  });
}

beforeEach(() => {
  warmTree();
  mocks.openTile.mockReset();
  mocks.acquired.length = 0;
  mocks.handles.clear();
  mocks.phone = false;
  useChatTranscriptJumpStore.setState({ requestsByChatId: {} });
  mocks.scrolled.mockReset();
  Element.prototype.scrollIntoView = mocks.scrolled;
});

afterEach(() => {
  cleanup();
  disposeAllChatSessions();
  coolAllEpics();
  __resetHostNotificationsStoreForTests();
});

describe("OpenRequestsBar with a child agent's request", () => {
  it("counts it, draws its card for the child, and steps to it without a transcript jump", () => {
    seedRows([asking("child")]);
    holdSession(PARENT, "host-a", [NO_PICK]);
    holdSession("child", "host-b", [permissionRequest("child-perm", {})]);
    renderSurface();

    expect(screen.getAllByText("2 need you")).not.toHaveLength(0);
    expect(screen.getByRole("button", { name: "Question" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Permission" })).toBeDefined();
    expect(screen.getByText("For Builder")).toBeDefined();
    expect(screen.getByRole("button", { name: "Open Builder" })).toBeDefined();
    expect(mocks.acquired).toContainEqual(["child", "host-b", true]);
    expect(mocks.acquired.map(([chatId]) => chatId)).not.toContain(
      "grandchild",
    );

    fireEvent.click(screen.getByRole("button", { name: "Next request" }));
    fireEvent.click(screen.getByRole("button", { name: "Next request" }));
    expect(mocks.scrolled).toHaveBeenCalledTimes(1);
    expect(
      useChatTranscriptJumpStore.getState().requestsByChatId[
        chatTranscriptJumpKey("host-a", PARENT)
      ]?.target,
    ).toMatchObject({ blockId: NO_PICK.blockId });
  });

  it("on a phone draws no stack: the sheet's row for the child opens its card to decide from", () => {
    mocks.phone = true;
    seedRows([asking("child")]);
    holdSession(PARENT, "host-a", []);
    const child = holdSession("child", "host-b", [
      permissionRequest("child-perm", {}),
    ]);
    renderSurface();

    expect(screen.queryByRole("button", { name: "Allow once" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /1 needs you/ }));
    const sheet = screen.getByTestId("open-requests-sheet");
    fireEvent.click(within(sheet).getByRole("button", { name: /Builder/ }));
    fireEvent.click(within(sheet).getByRole("button", { name: "Allow once" }));

    expect(child.store.getState().decideRequest).toHaveBeenCalledWith(
      "child-perm",
      "allowOnce",
      null,
    );
  });

  it("draws the inline bar with its steps off a phone, and only the sheet's button on one", () => {
    seedRows([asking("child")]);
    holdSession(PARENT, "host-a", [NO_PICK]);
    holdSession("child", "host-b", [permissionRequest("child-perm", {})]);
    const view = renderSurface();

    expect(
      screen.getByRole("button", { name: "Previous request" }),
    ).toBeDefined();
    expect(screen.getByRole("button", { name: "Next request" })).toBeDefined();
    expect(screen.queryByRole("button", { name: /2 need you/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Allow once" })).toBeDefined();

    view.unmount();
    mocks.phone = true;
    renderSurface();

    expect(screen.getByRole("button", { name: /2 need you/ })).toBeDefined();
    expect(
      screen.queryByRole("button", { name: "Previous request" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Next request" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Allow once" })).toBeNull();
  });

  it("decides on the child's session, not the parent's", () => {
    seedRows([asking("child")]);
    const parent = holdSession(PARENT, "host-a", []);
    const child = holdSession("child", "host-b", [
      permissionRequest("child-perm", {}),
    ]);
    renderSurface();

    fireEvent.click(screen.getByRole("button", { name: "Allow once" }));

    expect(child.store.getState().decideRequest).toHaveBeenCalledWith(
      "child-perm",
      "allowOnce",
      null,
    );
    expect(parent.store.getState().decideRequest).not.toHaveBeenCalled();
  });

  it("draws a child's file-edit request with its paths", () => {
    seedRows([asking("child")]);
    holdSession(PARENT, "host-a", []);
    holdSession("child", "host-b", [
      fileEditPermissionRequest("child-edit", ["/repo/a.ts", "/repo/b.ts"], {}),
    ]);
    renderSurface();

    expect(screen.getByText("For Builder")).toBeDefined();
    expect(screen.getByText("a.ts")).toBeDefined();
    expect(screen.getByText("b.ts")).toBeDefined();
  });

  it("shows a child's shell-wrapped command as the command typed, as its own chat does", () => {
    const wrapped = "/bin/zsh -lc 'git status'";
    const base = permissionRequest("child-perm", {});
    if (base.payload.approval.kind !== "tool") throw new Error("tool request");
    seedRows([asking("child")]);
    holdSession(PARENT, "host-a", []);
    holdSession("child", "host-b", [
      {
        ...base,
        payload: {
          ...base.payload,
          approval: {
            kind: "tool",
            card: {
              ...base.payload.approval.card,
              toolName: "command",
              description: wrapped,
              input: { command: wrapped },
            },
          },
        },
      },
    ]);
    renderSurface();

    expect(screen.getByText("git status")).toBeDefined();
    expect(screen.queryByText(wrapped, { exact: false })).toBeNull();
  });

  it("attends the child while the person attends the parent's surface, and stops when it goes", () => {
    seedRows([asking("child")]);
    holdSession(PARENT, "host-a", []);
    const child = holdSession("child", "host-b", [
      permissionRequest("child-perm", {}),
    ]);
    mocks.handles.set("child", child);
    const attend = vi.spyOn(child, "setSurfaceAttending");
    const view = render(surfaceTree({ surfaceId: "tab-1", attending: false }));
    expect(attend).not.toHaveBeenCalled();

    view.rerender(surfaceTree({ surfaceId: "tab-1", attending: true }));
    expect(attend).toHaveBeenLastCalledWith("child-requests:tab-1", true);

    view.unmount();
    expect(attend).toHaveBeenLastCalledWith("child-requests:tab-1", false);
  });

  it("opens the child's tile from its card", () => {
    seedRows([asking("child")]);
    holdSession(PARENT, "host-a", []);
    holdSession("child", "host-b", [permissionRequest("child-perm", {})]);
    renderSurface();

    fireEvent.click(screen.getByRole("button", { name: "Open Builder" }));

    expect(mocks.openTile).toHaveBeenCalledWith(
      expect.objectContaining({
        node: { openedFor: "child" },
        target: { epicId: EPIC },
      }),
      "user",
    );
  });

  it("keeps the earlier-request warning on a child card without a jump to it", () => {
    seedRows([asking("child")]);
    holdSession(PARENT, "host-a", []);
    holdSession("child", "host-b", [
      permissionRequest("earlier", {}),
      permissionRequest("later", { linkedRequestId: "earlier" }),
    ]);
    renderSurface();

    expect(
      screen.getByText(/another way to do something you have not answered/),
    ).toBeDefined();
    expect(screen.queryByRole("button", { name: "Show it" })).toBeNull();
  });
});
