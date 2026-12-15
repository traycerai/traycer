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
import { ChatDockLineSegment } from "@/components/chat/chat-dock-compact-strip";
import { ChatTileSessionContext } from "@/components/chat/chat-tile-session-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import { DEFAULT_THEME_PRESET } from "@/lib/theme-presets";
import { ResolvedThemeContext } from "@/providers/use-resolved-theme";
import { disposeAllChatSessions } from "@/lib/registries/chat-session-registry";
import { coolAllEpics } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { useChatDockOpenStore } from "@/stores/chats/chat-dock-open-store";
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
  acquired: [] as Array<readonly [string, string, boolean]>,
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
    return null;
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

import { ChildRequestStack } from "@/components/chat/open-requests-bar";
import { OpenRequestsReader } from "@/components/chat/open-requests-reader";
import {
  OpenRequestsShownContext,
  useOpenRequestsShown,
  useOpenRequestsShownSlot,
} from "@/components/chat/open-requests-shown";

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

function SurfaceProbe(): ReactNode {
  const shown = useOpenRequestsShown();
  if (shown === null) return null;
  const hasChildCards =
    !mocks.phone &&
    shown.line.list === null &&
    shown.entries.some((entry) => entry.child !== null);
  return (
    <>
      {hasChildCards ? <ChildRequestStack entries={shown.entries} /> : null}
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

function renderSurface(parentHandle: ChatSessionStoreHandle | undefined) {
  const tileSession =
    parentHandle === undefined
      ? null
      : {
          epicId: EPIC,
          hostId: "host-a",
          address: { chatId: PARENT, tileInstanceId: "parent-bound-tile" },
          boundHandle: parentHandle,
        };
  return render(
    <ResolvedThemeContext.Provider
      value={{ resolvedTheme: "light", themePreset: DEFAULT_THEME_PRESET }}
    >
      <TooltipProvider>
        <EpicSession>
          <ChatTileSessionContext value={tileSession}>
            <ChatAttachmentScopeContext.Provider value={SCOPE}>
              <Surface />
            </ChatAttachmentScopeContext.Provider>
          </ChatTileSessionContext>
        </EpicSession>
      </TooltipProvider>
    </ResolvedThemeContext.Provider>,
  );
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
  mocks.phone = false;
  useChatTranscriptJumpStore.setState({ requestsByChatId: {} });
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
    const parent = holdSession(PARENT, "host-a", [NO_PICK]);
    holdSession("child", "host-b", [permissionRequest("child-perm", {})]);
    renderSurface(parent);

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
    expect(screen.queryByTestId("child-request-stack")).toBeNull();
    const list = screen.getByTestId("open-requests-list");
    fireEvent.click(within(list).getByRole("button", { name: "Next request" }));
    fireEvent.click(within(list).getByRole("button", { name: "Next request" }));
    expect(
      within(list).getByRole("button", { name: "Allow once" }),
    ).toBeDefined();
    expect(
      useChatTranscriptJumpStore.getState().requestsByChatId[
        chatTranscriptJumpKey("host-a", PARENT)
      ]?.target,
    ).toMatchObject({ blockId: NO_PICK.blockId });
  });

  it("on a phone draws no stack: the list's row for the child opens its card to decide from", () => {
    mocks.phone = true;
    seedRows([asking("child")]);
    const parent = holdSession(PARENT, "host-a", []);
    const child = holdSession("child", "host-b", [
      permissionRequest("child-perm", {}),
    ]);
    renderSurface(parent);

    expect(screen.queryByTestId("child-request-stack")).toBeNull();
    expect(screen.queryByRole("button", { name: "Allow once" })).toBeNull();

    fireEvent.click(screen.getByTestId("chat-dock-requests-chip"));
    const list = screen.getByTestId("open-requests-list");
    fireEvent.click(
      within(list).getByRole("button", { name: /Permission · Builder/ }),
    );
    fireEvent.click(within(list).getByRole("button", { name: "Allow once" }));

    expect(child.store.getState().decideRequest).toHaveBeenCalledWith(
      "child-perm",
      "allowOnce",
      null,
    );
  });

  it("draws Previous/Next and the child stack off a phone, and neither on one", () => {
    seedRows([asking("child")]);
    const parent = holdSession(PARENT, "host-a", [NO_PICK]);
    holdSession("child", "host-b", [permissionRequest("child-perm", {})]);
    const view = renderSurface(parent);

    expect(screen.getByTestId("child-request-stack")).toBeDefined();
    expect(screen.getByRole("button", { name: "Allow once" })).toBeDefined();

    fireEvent.click(screen.getByTestId("chat-dock-requests-chip"));
    expect(screen.queryByTestId("child-request-stack")).toBeNull();
    const list = screen.getByTestId("open-requests-list");
    expect(
      within(list).getByRole("button", { name: "Previous request" }),
    ).toBeDefined();
    expect(
      within(list).getByRole("button", { name: "Next request" }),
    ).toBeDefined();
    fireEvent.click(
      within(list).getByRole("button", { name: /Permission · Builder/ }),
    );
    expect(
      within(list).getByRole("button", { name: "Allow once" }),
    ).toBeDefined();

    view.unmount();
    resetDockStore();
    mocks.phone = true;
    renderSurface(parent);

    fireEvent.click(screen.getByTestId("chat-dock-requests-chip"));
    expect(
      screen.queryByRole("button", { name: "Previous request" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Next request" })).toBeNull();
    expect(screen.queryByTestId("child-request-stack")).toBeNull();
    expect(screen.queryByRole("button", { name: "Allow once" })).toBeNull();
  });

  it("decides on the child's session, not the parent's", () => {
    seedRows([asking("child")]);
    const parent = holdSession(PARENT, "host-a", []);
    const child = holdSession("child", "host-b", [
      permissionRequest("child-perm", {}),
    ]);
    renderSurface(parent);

    fireEvent.click(screen.getByRole("button", { name: "Allow once" }));

    expect(child.store.getState().decideRequest).toHaveBeenCalledWith(
      "child-perm",
      "allowOnce",
      null,
    );
    expect(parent.store.getState().decideRequest).not.toHaveBeenCalled();
  });

  it("routes Allow and Deny to each sibling chat under the parent's bound surface", () => {
    seedRows([asking("child"), asking("child-b")]);
    const parent = holdSession(PARENT, "host-a", []);
    const childA = holdSession("child", "host-b", [
      permissionRequest("child-perm", {}),
    ]);
    const childB = holdSession("child-b", "host-c", [
      permissionRequest("child-b-perm", {}),
    ]);
    renderSurface(parent);

    const allowButtons = screen.getAllByRole("button", { name: "Allow once" });
    expect(allowButtons).toHaveLength(2);
    fireEvent.click(allowButtons[0]);
    const denyButtons = screen.getAllByRole("button", { name: "Deny…" });
    expect(denyButtons).toHaveLength(2);
    fireEvent.click(denyButtons[1]);
    fireEvent.click(screen.getByRole("button", { name: "Deny" }));

    expect(childA.store.getState().decideRequest).toHaveBeenCalledWith(
      "child-perm",
      "allowOnce",
      null,
    );
    expect(childB.store.getState().decideRequest).toHaveBeenCalledWith(
      "child-b-perm",
      "deny",
      null,
    );
    expect(parent.store.getState().decideRequest).not.toHaveBeenCalled();
    expect(childA.store.getState().decideRequest).toHaveBeenCalledTimes(1);
    expect(childB.store.getState().decideRequest).toHaveBeenCalledTimes(1);
  });

  it("draws a child's file-edit request with its paths", () => {
    seedRows([asking("child")]);
    holdSession(PARENT, "host-a", []);
    holdSession("child", "host-b", [
      fileEditPermissionRequest("child-edit", ["/repo/a.ts", "/repo/b.ts"], {}),
    ]);
    renderSurface(undefined);

    expect(screen.getByText("For Builder")).toBeDefined();
    expect(screen.getByText("a.ts")).toBeDefined();
    expect(screen.getByText("b.ts")).toBeDefined();
  });

  it("opens the child's tile from its card", () => {
    seedRows([asking("child")]);
    holdSession(PARENT, "host-a", []);
    holdSession("child", "host-b", [permissionRequest("child-perm", {})]);
    renderSurface(undefined);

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
    renderSurface(undefined);

    expect(
      screen.getByText(/another way to do something you have not answered/),
    ).toBeDefined();
    expect(screen.queryByRole("button", { name: "Show it" })).toBeNull();
  });

  it("V7: Escape in a child card's denial note returns to the card's choices and keeps the phone list open; a second Escape closes the list", () => {
    mocks.phone = true;
    seedRows([asking("child")]);
    const parent = holdSession(PARENT, "host-a", []);
    holdSession("child", "host-b", [permissionRequest("child-perm", {})]);
    renderSurface(parent);

    fireEvent.click(screen.getByTestId("chat-dock-requests-chip"));
    const list = screen.getByTestId("open-requests-list");
    fireEvent.click(
      within(list).getByRole("button", { name: /Permission · Builder/ }),
    );
    fireEvent.click(within(list).getByRole("button", { name: "Deny…" }));

    const noteInput = within(list).getByRole("textbox");
    fireEvent.change(noteInput, { target: { value: "not now" } });
    fireEvent.keyDown(noteInput, { key: "Escape" });

    expect(screen.getByTestId("open-requests-list")).toBeDefined();
    expect(within(list).queryByRole("textbox")).toBeNull();
    expect(
      within(list).getByRole("button", { name: "Allow once" }),
    ).toBeDefined();

    fireEvent.keyDown(
      within(list).getByRole("button", { name: /Permission · Builder/ }),
      {
        key: "Escape",
      },
    );
    expect(screen.queryByTestId("open-requests-list")).toBeNull();
  });
});
