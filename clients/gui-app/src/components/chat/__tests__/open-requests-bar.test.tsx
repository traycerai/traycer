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
import { TileMinimapContext } from "@/components/epic-canvas/tile-minimap/tile-minimap-context";
import { DEFAULT_THEME_PRESET } from "@/lib/theme-presets";
import { ResolvedThemeContext } from "@/providers/use-resolved-theme";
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
  phone: boolean;
}>(() => ({ handle: null, phone: false }));

vi.mock("@/components/chat/segments/use-approval-settings-reach", () => ({
  useApprovalSettingsReach: () => ({ canOpenJudge: true, canDraftRule: true }),
}));
vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => mockSession.phone,
}));
vi.mock("@/lib/registries/chat-session-registry", () => ({
  useExistingChatSessionHandle: () => mockSession.handle,
}));

import { OpenRequestsBar } from "@/components/chat/open-requests-bar";
import { useOpenChatRequests } from "@/components/chat/use-open-chat-requests";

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

beforeEach(() => {
  session = openRequestSession(true);
  mockSession.handle = session.handle;
  useChatTranscriptJumpStore.setState({ requestsByChatId: {} });
});

afterEach(() => {
  cleanup();
  session.handle.dispose();
  mockSession.handle = null;
  mockSession.phone = false;
});

function Bar(): ReactNode {
  const requests = useOpenChatRequests();
  return requests.length === 0 ? null : (
    <OpenRequestsBar requests={requests} childRequests={[]} />
  );
}

function renderBar(tileInstanceId: string | null) {
  return render(
    <ResolvedThemeContext.Provider
      value={{ resolvedTheme: "light", themePreset: DEFAULT_THEME_PRESET }}
    >
      <ChatAttachmentScopeContext.Provider value={SCOPE}>
        <TileMinimapContext.Provider value={tileInstanceId}>
          <Bar />
        </TileMinimapContext.Provider>
      </ChatAttachmentScopeContext.Provider>
    </ResolvedThemeContext.Provider>,
  );
}

function jumpRequest() {
  return useChatTranscriptJumpStore.getState().requestsByChatId[
    chatTranscriptJumpKey("host-a", REQUEST_IDS.chatId)
  ];
}

describe("OpenRequestsBar", () => {
  it("counts the open requests by kind while the agent carries on with its picks", () => {
    seatRequests(session, OWNER_ACCESS, [WITH_PICK, OTHER_WITH_PICK]);
    renderBar(null);

    expect(screen.getAllByText("2 need you")).not.toHaveLength(0);
    expect(screen.getByText("2 Questions")).toBeDefined();
  });

  it("steps through the requests, scrolling only its own tile", () => {
    seatRequests(session, OWNER_ACCESS, [WITH_PICK, NO_PICK]);
    renderBar("tile-1");

    fireEvent.click(screen.getByRole("button", { name: "Next request" }));
    expect(jumpRequest()).toMatchObject({
      target: { kind: "block", blockId: WITH_PICK.blockId },
      tileInstanceId: "tile-1",
    });

    fireEvent.click(screen.getByRole("button", { name: "Next request" }));
    expect(jumpRequest()).toMatchObject({
      target: { kind: "block", blockId: NO_PICK.blockId },
    });

    fireEvent.click(screen.getByRole("button", { name: "Previous request" }));
    expect(jumpRequest()).toMatchObject({
      target: { kind: "block", blockId: WITH_PICK.blockId },
    });
  });

  it("names a file edit's request in the phone sheet by its path under the workspace folder", () => {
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
    renderBar(null);

    fireEvent.click(screen.getByRole("button", { name: /1 needs you/ }));

    expect(
      within(screen.getByTestId("open-requests-sheet")).getByText(
        "Edit src/a.ts",
      ),
    ).toBeDefined();
  });

  it("lists every open request in the phone sheet, and closes it on a row tap", () => {
    seatRequests(session, OWNER_ACCESS, [WITH_PICK, NO_PICK]);
    mockSession.phone = true;
    renderBar("tile-1");

    fireEvent.click(screen.getByRole("button", { name: /2 need you/ }));
    const sheet = screen.getByTestId("open-requests-sheet");

    fireEvent.click(within(sheet).getByRole("button", { name: /Currency/ }));

    expect(screen.queryByTestId("open-requests-sheet")).toBeNull();
    expect(jumpRequest()).toMatchObject({
      target: { kind: "block", blockId: WITH_PICK.blockId },
    });
  });
});
