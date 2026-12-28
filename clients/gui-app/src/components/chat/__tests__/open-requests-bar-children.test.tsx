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
import { TooltipProvider } from "@/components/ui/tooltip";
import { DEFAULT_THEME_PRESET } from "@/lib/theme-presets";
import { ResolvedThemeContext } from "@/providers/use-resolved-theme";
import { disposeAllChatSessions } from "@/lib/registries/chat-session-registry";
import { coolAllEpics } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { useChatDockOpenStore } from "@/stores/chats/chat-dock-open-store";
import { useChatTranscriptJumpStore } from "@/stores/chats/chat-transcript-jump-store";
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
  approvalRow,
  EPIC,
  EpicSession,
  holdSession,
  PARENT,
  requestRow,
  seedRows,
  setApprovals,
  waitingCommand,
  waitingEdit,
  warmTree,
} from "./child-request-support";

const mocks = vi.hoisted(() => ({
  openTile: vi.fn(),
  acquired: [] as Array<readonly [string, string, boolean]>,
  handles: new Map<string, ChatSessionStoreHandle>(),
  phone: false,
  settingsHost: null as string | null,
}));

vi.mock("@/components/chat/segments/use-approval-settings-reach", () => ({
  useApprovalSettingsReach: () => ({ canOpenJudge: true, canDraftRule: true }),
  useApprovalSettingsReachOn: (hostId: string) => {
    const reached =
      mocks.settingsHost === null || mocks.settingsHost === hostId;
    return { canOpenJudge: reached, canDraftRule: reached };
  },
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

import {
  ChatSurfaceAttentionContext,
  createChatSurfaceAttention,
  type ChatSurfaceAttention,
} from "@/components/chat/chat-surface-attention-context";
import { ChildRequestSlot } from "@/components/chat/open-requests-bar";
import { OpenRequestsReader } from "@/components/chat/open-requests-reader";
import {
  OpenRequestsShownContext,
  useOpenRequestsShown,
  useOpenRequestsShownSlot,
  useStandingChild,
} from "@/components/chat/open-requests-shown";

const SCOPE = {
  transcriptJump: { tileInstanceId: "request-fixture-tile", publicId: null },
  epicId: EPIC,
  chatId: PARENT,
  hostId: "host-a",
  servingHostId: "host-a",
  computerOutOfReach: false,
  imageWaitsFor: null,
  hostVersion: null,
  client: null,
};

const NO_PICK = inputRequest(
  "no-pick",
  questionInput("Account", [choiceField("a", { pick: null })]),
  {},
);

function SurfaceProbe(): ReactNode {
  const standing = useStandingChild();
  const shown = useOpenRequestsShown();
  if (shown === null) return null;
  const child = shown.line.list === null ? standing : null;
  return (
    <>
      {child === null ? null : <ChildRequestSlot entry={child} />}
      <ChatDockLineSegment section={shown.line.section} wordsShown={false} />
      {shown.line.list}
    </>
  );
}

/** What the lower surfaces draw: the reader, desktop child stack, and the line's chip + list. */
function Surface(): ReactNode {
  const slot = useOpenRequestsShownSlot(EPIC, PARENT);
  return (
    <OpenRequestsShownContext value={slot}>
      <div data-chat-lower-surfaces="">
        <OpenRequestsReader />
        <SurfaceProbe />
      </div>
    </OpenRequestsShownContext>
  );
}

function surfaceTree(attention: ChatSurfaceAttention | null): ReactNode {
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

function resetDockStore(): void {
  useChatDockOpenStore.setState({
    openByChat: new Map(),
    queueCollapsedByHostChat: new Map(),
  });
}

beforeEach(() => {
  warmTree();
  mocks.openTile.mockReset();
  mocks.acquired.length = 0;
  mocks.handles.clear();
  mocks.phone = false;
  mocks.settingsHost = null;
  useChatTranscriptJumpStore.setState({ requestsByTileId: {} });
  resetDockStore();
});

afterEach(() => {
  cleanup();
  disposeAllChatSessions();
  coolAllEpics();
  __resetHostNotificationsStoreForTests();
  resetDockStore();
});

describe("OpenRequestsReader with a child agent's request", () => {
  it("counts it, draws its card for the child, and steps to it without a transcript jump", () => {
    seedRows([asking("child")]);
    holdSession(PARENT, "host-a", [NO_PICK]);
    holdSession("child", "host-b", [permissionRequest("child-perm", {})]);
    renderSurface();

    const chip = screen.getByTestId("chat-dock-requests-chip");
    expect(chip.querySelector("[data-chip-count]")?.textContent).toBe("2");
    expect(chip.getAttribute("aria-label")).toBe(
      "2 need you: 1 Permission, 1 Question",
    );
    expect(screen.getByText("For Builder")).toBeDefined();
    expect(screen.getByRole("button", { name: "Open Builder" })).toBeDefined();
    expect(mocks.acquired).toContainEqual(["child", "host-b", true]);
    expect(mocks.acquired.map(([chatId]) => chatId)).not.toContain(
      "grandchild",
    );

    fireEvent.click(chip);
    expect(screen.queryByTestId("child-request-slot")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Next request" }));
    expect(screen.queryByTestId("child-request-slot")).toBeNull();
    const parentJump =
      useChatTranscriptJumpStore.getState().requestsByTileId[
        "request-fixture-tile"
      ]?.target;
    fireEvent.click(screen.getByRole("button", { name: "Next request" }));
    expect(screen.getByTestId("child-request-slot")).toBeDefined();
    expect(
      useChatTranscriptJumpStore.getState().requestsByTileId[
        "request-fixture-tile"
      ]?.target,
    ).toEqual(parentJump);
  });

  it("on a phone draws no stack: the list's row for the child opens its card to decide from", () => {
    mocks.phone = true;
    seedRows([asking("child")]);
    holdSession(PARENT, "host-a", []);
    const child = holdSession("child", "host-b", [
      permissionRequest("child-perm", {}),
    ]);
    renderSurface();

    expect(screen.queryByTestId("child-request-slot")).toBeNull();
    expect(screen.queryByRole("button", { name: "Allow once" })).toBeNull();

    fireEvent.click(screen.getByTestId("chat-dock-requests-chip"));
    const list = screen.getByTestId("open-requests-list");
    fireEvent.click(
      within(list).getByRole("button", { name: /Permission · Builder/ }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Allow once" }));

    expect(child.store.getState().decideRequest).toHaveBeenCalledWith(
      "child-perm",
      "allowOnce",
      null,
    );
  });

  it("shows the child's card at rest on desktop and the arrows on both layouts", () => {
    seedRows([asking("child")]);
    holdSession(PARENT, "host-a", [NO_PICK]);
    holdSession("child", "host-b", [permissionRequest("child-perm", {})]);
    const view = renderSurface();

    expect(screen.getByTestId("child-request-slot")).toBeDefined();
    expect(screen.getByRole("button", { name: "Allow once" })).toBeDefined();

    fireEvent.click(screen.getByTestId("chat-dock-requests-chip"));
    expect(screen.queryByTestId("child-request-slot")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Previous request" }),
    ).toBeDefined();
    expect(screen.getByRole("button", { name: "Next request" })).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Next request" }));
    expect(screen.queryByTestId("child-request-slot")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Previous request" }));
    expect(screen.getByTestId("child-request-slot")).toBeDefined();
    expect(screen.getByRole("button", { name: "Allow once" })).toBeDefined();

    view.unmount();
    resetDockStore();
    mocks.phone = true;
    renderSurface();

    fireEvent.click(screen.getByTestId("chat-dock-requests-chip"));
    expect(
      screen.getByRole("button", { name: "Previous request" }),
    ).toBeDefined();
    expect(screen.getByRole("button", { name: "Next request" })).toBeDefined();
    expect(screen.queryByTestId("child-request-slot")).toBeNull();
    expect(screen.queryByRole("button", { name: "Allow once" })).toBeNull();
  });

  it("starts the next request at the top of its scroll box", () => {
    warmTree();
    seedRows([asking("child")]);
    holdSession(PARENT, "host-a", []);
    const worker = holdSession("child", "host-b", [
      permissionRequest("first-worker-permission", {}),
      permissionRequest("next-worker-permission", {}),
    ]);
    mocks.handles.set("child", worker);
    renderSurface();

    fireEvent.click(screen.getByTestId("chat-dock-requests-chip"));
    const list = screen.getByTestId("open-requests-list");
    const firstRow = list.querySelector<HTMLElement>(
      '[data-request-row="first-worker-permission"]',
    );
    if (firstRow === null)
      throw new Error("the first worker request is missing");
    fireEvent.click(firstRow);
    const firstSlot = screen.getByTestId("child-request-slot");
    expect(firstSlot.textContent).toContain("For Builder");
    const firstBox = firstSlot.querySelector<HTMLElement>(":scope > div");
    if (firstBox === null) throw new Error("the worker scroll box is missing");
    firstBox.scrollTop = 80;
    fireEvent.scroll(firstBox);
    expect(firstBox.scrollTop).toBe(80);

    fireEvent.click(screen.getByRole("button", { name: "Next request" }));

    const nextSlot = screen.getByTestId("child-request-slot");
    expect(nextSlot.textContent).toContain("For Builder");
    const nextBox = nextSlot.querySelector<HTMLElement>(":scope > div");
    if (nextBox === null)
      throw new Error("the next worker scroll box is missing");
    expect(nextBox.scrollTop).toBe(0);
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
    const attention = createChatSurfaceAttention("tab-1");
    const view = render(surfaceTree(attention));
    expect(attend).not.toHaveBeenCalled();

    act(() => {
      attention.setAttending(true);
    });
    expect(attend).toHaveBeenLastCalledWith("child-requests:tab-1", true);

    act(() => {
      attention.setAttending(false);
    });
    expect(attend).toHaveBeenLastCalledWith("child-requests:tab-1", false);

    act(() => {
      attention.setAttending(true);
    });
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

  it("keeps the earlier-request warning on a stepped-to worker card", () => {
    seedRows([asking("child")]);
    holdSession(PARENT, "host-a", [NO_PICK]);
    holdSession("child", "host-b", [
      permissionRequest("earlier", {}),
      permissionRequest("later", { linkedRequestId: "earlier" }),
    ]);
    renderSurface();

    fireEvent.click(screen.getByRole("button", { name: "Next request" }));
    fireEvent.click(screen.getByRole("button", { name: "Next request" }));
    fireEvent.click(screen.getByRole("button", { name: "Next request" }));

    expect(
      screen.getByText(/another way to do something you have not answered/),
    ).toBeDefined();
    expect(screen.queryByRole("button", { name: "Show it" })).toBeNull();
  });

  it("Escape in a worker denial note closes the editor and keeps its reason for the next Deny", () => {
    mocks.phone = true;
    seedRows([asking("child")]);
    holdSession(PARENT, "host-a", []);
    holdSession("child", "host-b", [permissionRequest("child-perm", {})]);
    renderSurface();

    fireEvent.click(screen.getByTestId("chat-dock-requests-chip"));
    const list = screen.getByTestId("open-requests-list");
    fireEvent.click(
      within(list).getByRole("button", { name: /Permission · Builder/ }),
    );
    expect(screen.queryByTestId("open-requests-list")).toBeNull();
    expect(screen.getByTestId("child-request-slot")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Deny…" }));

    const noteInput = screen.getByRole("textbox");
    fireEvent.change(noteInput, { target: { value: "not now" } });
    fireEvent.keyDown(noteInput, { key: "Escape" });

    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByRole("button", { name: "Allow once" })).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Deny…" }));
    expect(screen.getByRole<HTMLInputElement>("textbox").value).toBe("not now");
  });
});

describe("OpenRequestsReader with an approval a child agent's turn waits on", () => {
  function holdWaitingChild() {
    seedRows([approvalRow("child")]);
    const parent = holdSession(PARENT, "host-a", []);
    const child = holdSession("child", "host-b", []);
    setApprovals(parent, [], []);
    return { parent, child };
  }

  it("counts it, names the child, and sends the decision to the child's session alone", () => {
    const { parent, child } = holdWaitingChild();
    setApprovals(child, [waitingCommand("run", {})], []);
    renderSurface();

    expect(
      screen.getByTestId("chat-dock-requests-chip").getAttribute("aria-label"),
    ).toBe("1 needs you: 1 Permission");
    expect(screen.getByText("For Builder")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Open Builder" }));
    expect(mocks.openTile).toHaveBeenCalledWith(
      expect.objectContaining({ node: { openedFor: "child" } }),
      "user",
    );

    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(child.store.getState().approvalDecision).toHaveBeenCalledWith(
      "run",
      { approved: true },
    );
    expect(parent.store.getState().approvalDecision).not.toHaveBeenCalled();
  });

  it("denies a child's command on the child's session", () => {
    const { parent, child } = holdWaitingChild();
    setApprovals(child, [waitingCommand("run", {})], []);
    renderSurface();

    fireEvent.click(screen.getByRole("button", { name: "Deny" }));
    expect(child.store.getState().approvalDecision).toHaveBeenCalledWith(
      "run",
      { approved: false },
    );
    expect(parent.store.getState().approvalDecision).not.toHaveBeenCalled();
  });

  it.each([
    { reached: "the child's", settingsHost: "host-b", offered: true },
    { reached: "the parent's", settingsHost: "host-a", offered: false },
  ])(
    "offers a rule for a child's command when only the Settings of $reached computer can be opened: $offered",
    ({ settingsHost, offered }) => {
      mocks.settingsHost = settingsHost;
      const { child } = holdWaitingChild();
      const reason = {
        rule: "Force Push",
        text: "This rewrites remote history.",
        tier: "soft",
      } as const;
      setApprovals(child, [waitingCommand("run", { reason })], []);
      renderSurface();

      expect(screen.queryByTestId("approval-allow-from-now-on") !== null).toBe(
        offered,
      );
    },
  );

  it("denies a child's file edit on the child's session", () => {
    const { child } = holdWaitingChild();
    setApprovals(child, [], [waitingEdit("edit", ["/repo/a.ts"])]);
    renderSurface();

    fireEvent.click(screen.getByRole("button", { name: "Deny" }));
    expect(
      child.store.getState().fileEditApprovalDecision,
    ).toHaveBeenCalledWith("edit", { approved: false });
  });

  it("offers no decision while the child's computer is out of reach or lets nobody here act", () => {
    const { child } = holdWaitingChild();
    setApprovals(child, [waitingCommand("run", {})], []);
    renderSurface();
    const approve = () => screen.getByRole("button", { name: "Approve" });
    expect(approve().hasAttribute("disabled")).toBe(false);

    act(() => {
      child.store.setState({ connectionStatus: "reconnecting" });
    });
    expect(approve().hasAttribute("disabled")).toBe(true);

    act(() => {
      child.store.setState({
        connectionStatus: "open",
        subscriberMayAct: false,
      });
    });
    expect(approve().hasAttribute("disabled")).toBe(true);
  });

  it("goes when the child's session no longer waits", () => {
    const { child } = holdWaitingChild();
    setApprovals(child, [waitingCommand("run", {})], []);
    renderSurface();
    expect(screen.getByTestId("child-request-slot")).toBeDefined();

    setApprovals(child, [], []);
    expect(screen.queryByTestId("chat-dock-requests-chip")).toBeNull();
    expect(screen.queryByTestId("child-request-slot")).toBeNull();
  });

  it("opens from its row in the list on a phone", () => {
    mocks.phone = true;
    const { child } = holdWaitingChild();
    setApprovals(child, [waitingCommand("run", {})], []);
    renderSurface();
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();

    fireEvent.click(screen.getByTestId("chat-dock-requests-chip"));
    const list = screen.getByTestId("open-requests-list");
    fireEvent.click(
      within(list).getByRole("button", { name: /Permission · Builder/ }),
    );
    expect(screen.queryByTestId("open-requests-list")).toBeNull();
    const slot = screen.getByTestId("child-request-slot");
    fireEvent.click(within(slot).getByRole("button", { name: "Approve" }));
    expect(child.store.getState().approvalDecision).toHaveBeenCalledWith(
      "run",
      { approved: true },
    );
  });
});
