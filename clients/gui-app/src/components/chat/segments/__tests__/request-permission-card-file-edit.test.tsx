import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type { ChatRequestStamp } from "@traycer/protocol/persistence/epic/content-blocks";
import type { WorktreeBindingEntry } from "@traycer/protocol/host/worktree-schemas";
import { ChatAttachmentScopeContext } from "@/components/chat/chat-attachment-scope-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";
import {
  fileEditPermissionRequest,
  OWNER_ACCESS,
  openRequestSession,
  REQUEST_IDS,
  seatRequests,
  settlement,
  stampOf,
  type RequestSession,
} from "@/stores/chats/__tests__/request-test-support";

const mockSession = vi.hoisted<{ handle: ChatSessionStoreHandle | null }>(
  () => ({ handle: null }),
);

vi.mock("@/lib/registries/chat-session-registry", () => ({
  useExistingChatSessionHandle: () => mockSession.handle,
}));
vi.mock("@/hooks/epics/use-collaborator-display-name", () => ({
  useCollaboratorDisplayName: () => "Priya",
}));
vi.mock("@/components/chat/segments/use-approval-settings-reach", () => ({
  useApprovalSettingsReach: () => ({ canOpenJudge: true, canDraftRule: true }),
}));
vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({ openSettings: () => undefined }),
}));

import { RequestPermissionCard } from "@/components/chat/segments/request-permission-card";

const SCOPE = {
  epicId: REQUEST_IDS.epicId,
  chatId: REQUEST_IDS.chatId,
  hostId: "host-a",
  servingHostId: "host-a",
  computerOutOfReach: false,
  hostVersion: null,
  client: null,
};

const ROOT_ENTRY: WorktreeBindingEntry = {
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
};

let session: RequestSession;

beforeEach(() => {
  vi.useFakeTimers({ now: 1_700_000_000_000 });
  session = openRequestSession(true);
  mockSession.handle = session.handle;
});

afterEach(() => {
  cleanup();
  session.handle.dispose();
  mockSession.handle = null;
  vi.useRealTimers();
});

function card(
  paths: ReadonlyArray<string>,
  stamp: ChatRequestStamp,
): ReactNode {
  return (
    <TooltipProvider>
      <ChatAttachmentScopeContext.Provider value={SCOPE}>
        <RequestPermissionCard
          subject={{ kind: "fileEdit", paths, operation: "edit" }}
          stamp={stamp}
          forChild={null}
        />
      </ChatAttachmentScopeContext.Provider>
    </TooltipProvider>
  );
}

function press(name: string): HTMLElement {
  return screen.getByRole("button", { name });
}

/** A snapshot carries no binding, so the workspace folder is set after it. */
function seat(requests: Parameters<typeof seatRequests>[2]): void {
  seatRequests(session, OWNER_ACCESS, requests);
  session.handle.store.setState({ worktreeBinding: { entries: [ROOT_ENTRY] } });
}

function openEdit(id: string, paths: ReadonlyArray<string>): void {
  seat([fileEditPermissionRequest(id, paths, {})]);
  render(card(paths, stampOf(id, null, null)));
}

describe("RequestPermissionCard for a file edit", () => {
  it("heads the open request with the edit's description, lists paths under the workspace folder and sends Allow once", () => {
    openEdit("one", ["/repo/src/a.ts"]);

    expect(screen.getByText("Update the config")).toBeDefined();
    expect(screen.getByText("src/a.ts")).toBeDefined();
    fireEvent.click(press("Allow once"));

    expect(
      session.sent.filter((frame) => frame.kind === "requestDecide"),
    ).toEqual([
      expect.objectContaining({ requestId: "one", decision: "allowOnce" }),
    ]);
  });

  it("names the one path, or the several files, an allow in this chat covers", () => {
    openEdit("one", ["/repo/src/a.ts"]);
    fireEvent.click(press("Allow in this chat"));
    expect(
      screen.getByText(
        "The agent can edit src/a.ts again in this chat without asking. This may also cover the chat that started it and that chat's other workers.",
      ),
    ).toBeDefined();
    cleanup();

    openEdit("many", ["/repo/src/a.ts", "/repo/src/b.ts"]);
    fireEvent.click(press("Allow in this chat"));
    expect(
      screen.getByText(
        "The agent can edit these files again in this chat without asking. This may also cover the chat that started it and that chat's other workers.",
      ),
    ).toBeDefined();
  });

  it("promises a settled always-allowed edit only for the chat on a host that saves no rules", () => {
    seat([]);
    render(
      card(
        ["/repo/src/a.ts"],
        stampOf("settled", null, settlement({ outcome: "allowedAlways" })),
      ),
    );

    fireEvent.click(screen.getByRole("button", { expanded: false }));
    expect(
      screen.getByText(
        "The agent can make this edit again in this chat without asking.",
      ),
    ).toBeDefined();
    expect(screen.queryByText(/in this repo/)).toBeNull();
  });

  it("draws a settled edit as a bubble with its verdict and path count, and opens to every path with the answer marked", () => {
    seat([]);
    render(
      card(
        ["/repo/a.ts", "/repo/b.ts", "/repo/c.ts"],
        stampOf("settled", null, settlement({ outcome: "allowedOnce" })),
      ),
    );

    const toggle = screen.getByRole("button", { expanded: false });
    expect(within(toggle).getByText("Allowed once")).toBeDefined();
    expect(within(toggle).getByText("Edit 3 files")).toBeDefined();

    fireEvent.click(toggle);
    for (const path of ["a.ts", "b.ts", "c.ts"]) {
      expect(screen.getByText(path)).toBeDefined();
    }
    const footer = screen
      .getAllByRole("button")
      .filter((button) => button !== toggle);
    for (const button of footer) {
      expect(button.hasAttribute("disabled")).toBe(true);
    }
    expect(
      footer
        .filter((button) => button.querySelector(".lucide-check") !== null)
        .map((button) => button.textContent),
    ).toEqual(["Allow once"]);
  });
});
