import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

const mocks = vi.hoisted(() => ({ openTile: vi.fn() }));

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
vi.mock("@/components/chat/segments/use-approval-settings-reach", () => ({
  useApprovalSettingsReach: () => ({ canOpenJudge: true, canDraftRule: true }),
  useApprovalSettingsReachOn: () => ({
    canOpenJudge: true,
    canDraftRule: true,
  }),
}));
vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({ openSettings: () => undefined }),
}));

import { ChatAttachmentScopeContext } from "@/components/chat/chat-attachment-scope-context";
import {
  approvalRow,
  EPIC,
  EpicSession,
  holdSession,
  requestRow,
  seedRows,
  setApprovals,
  waitingCommand,
  warmTaskServedBy,
} from "@/components/chat/__tests__/child-request-support";
import { AnsweredAbove } from "@/components/chat/segments/answered-above";
import { RequestPermissionCard } from "@/components/chat/segments/request-permission-card";
import {
  chatProjection,
  coolAllEpics,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TooltipProvider } from "@/components/ui/tooltip";
import { disposeAllChatSessions } from "@/lib/registries/chat-session-registry";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  permissionRequest,
  settlement,
  stampOf,
} from "@/stores/chats/__tests__/request-test-support";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { __resetHostNotificationsStoreForTests } from "@/stores/notifications/host-notifications-store";
import { useTaskMoveDialogStore } from "@/stores/task-move/task-move-dialog-store";

const BOT = chatProjection("bot", { title: "Lead", chatKind: "bot" });
const THREAD = chatProjection("thread", {
  title: "Side talk",
  parentId: "bot",
  threadOf: "bot",
  chatKind: "thread",
});

function worker(id: string, parentId: string): ChatProjection {
  return chatProjection(id, {
    title: `Worker ${id}`,
    parentId,
    chatKind: "agent",
    hostId: "host-b",
  });
}

function warm(chats: ReadonlyArray<ChatProjection>): void {
  warmTaskServedBy("host-a", chats);
}

function inChat(chatId: string, children: ReactNode): ReactNode {
  return (
    <TooltipProvider>
      <EpicSession>
        <ChatAttachmentScopeContext.Provider
          value={{
            epicId: EPIC,
            chatId,
            hostId: "host-b",
            servingHostId: "host-b",
            computerOutOfReach: false,
            imageWaitsFor: null,
            hostVersion: null,
            client: null,
          }}
        >
          {children}
        </ChatAttachmentScopeContext.Provider>
      </EpicSession>
    </TooltipProvider>
  );
}

function renderCardIn(chatId: string, waiting: boolean) {
  return render(
    inChat(
      chatId,
      <AnsweredAbove waiting={waiting} kept={<p>Checking…</p>}>
        <button type="button">Approve</button>
      </AnsweredAbove>,
    ),
  );
}

const line = () => screen.queryByTestId("answered-above");
const approve = () => screen.queryByRole("button", { name: "Approve" });

beforeEach(() => {
  mocks.openTile.mockReset();
});

afterEach(() => {
  cleanup();
  disposeAllChatSessions();
  coolAllEpics();
  __resetHostNotificationsStoreForTests();
  useSelectionAuthorityStore.getState().reset();
  useTaskMoveDialogStore.getState().setFrozenTask(EPIC, null);
});

describe("AnsweredAbove", () => {
  it("in a worker's chat names the bot in the card's place and opens it", () => {
    warm([BOT, worker("w", "bot")]);
    seedRows([approvalRow("w")]);
    renderCardIn("w", true);

    expect(approve()).toBeNull();
    expect(line()?.textContent).toContain("Waiting for your approval in Lead");
    fireEvent.click(screen.getByRole("button", { name: "Open Lead" }));
    expect(mocks.openTile.mock.calls[0][0]).toMatchObject({
      node: { openedFor: "bot" },
      target: { epicId: EPIC },
    });
  });

  it.each([
    {
      label: "a worker under a worker",
      chats: [worker("up", "bot")],
      up: "up",
    },
    { label: "a worker under a thread", chats: [THREAD], up: "thread" },
  ])("names the nearest chat that is no worker for $label", ({ chats, up }) => {
    warm([BOT, ...chats, worker("w", up)]);
    seedRows([approvalRow("w")]);
    renderCardIn("w", true);

    expect(approve()).toBeNull();
    expect(line()?.textContent).toContain(
      `Waiting for your approval in ${up === "thread" ? "Side talk" : "Lead"}`,
    );
  });

  it("keeps the card in the bot's own chat", () => {
    warm([BOT, worker("w", "bot")]);
    seedRows([approvalRow("bot")]);
    renderCardIn("bot", true);

    expect(approve()).not.toBeNull();
    expect(line()).toBeNull();
  });

  it("keeps what is drawn while there is nothing to answer", () => {
    warm([BOT, worker("w", "bot")]);
    seedRows([approvalRow("w")]);
    renderCardIn("w", false);

    expect(approve()).not.toBeNull();
    expect(line()).toBeNull();
  });

  it.each<{ readonly label: string; readonly bot: Partial<ChatProjection> }>([
    { label: "is archived", bot: { archivedAt: 5 } },
    { label: "is moving", bot: { pendingMove: true } },
    { label: "is a teammate's", bot: { ownedByViewer: false } },
    { label: "has not been checked", bot: { chatKind: undefined } },
  ])("keeps the card where the bot above $label", ({ bot }) => {
    warm([{ ...BOT, ...bot }, worker("w", "bot")]);
    seedRows([approvalRow("w")]);
    renderCardIn("w", true);

    expect(approve()).not.toBeNull();
    expect(line()).toBeNull();
  });

  it.each<{
    readonly label: string;
    readonly chats: ReadonlyArray<ChatProjection>;
  }>([
    {
      label: "the task lists a chat of the worker's id on another computer",
      chats: [BOT, { ...worker("w", "bot"), hostId: "host-c" }],
    },
    {
      label: "the task names no computer for the worker",
      chats: [BOT, { ...worker("w", "bot"), hostId: null }],
    },
    {
      label: "the bot is on a computer this window can't reach",
      chats: [{ ...BOT, hostId: "host-gone" }, worker("w", "bot")],
    },
  ])("keeps the card where $label", ({ chats }) => {
    warm(chats);
    seedRows([approvalRow("w")]);
    renderCardIn("w", true);

    expect(approve()).not.toBeNull();
    expect(line()).toBeNull();
  });

  it("gives the card back while Traycer cloud serves and the bot's computer doesn't answer", () => {
    warm([BOT, worker("w", "bot")]);
    seedRows([approvalRow("w")]);
    renderCardIn("w", true);
    expect(line()).not.toBeNull();

    act(() => {
      mountTestSelectionAuthority({ hosts: [] }).openPool();
    });
    expect(approve()).not.toBeNull();
    expect(line()).toBeNull();
  });

  it.each<Pick<ChatSessionState, "accessVerdict">>([
    { accessVerdict: { kind: "refused", code: "conflict" } },
    { accessVerdict: { kind: "unavailable", reason: "read-error" } },
  ])(
    "gives the card back while the bot's open chat takes nothing from the person ($accessVerdict.kind)",
    ({ accessVerdict }) => {
      warm([BOT, worker("w", "bot")]);
      seedRows([approvalRow("w")]);
      renderCardIn("w", true);
      expect(line()).not.toBeNull();

      const bot = holdSession("bot", "host-a", []);
      expect(line()).not.toBeNull();
      act(() => {
        bot.store.setState({ accessVerdict, accessVerdictEpoch: 1 });
      });
      expect(approve()).not.toBeNull();
      expect(line()).toBeNull();

      act(() => {
        bot.store.setState({
          accessVerdict: { kind: "allowed" },
          accessVerdictEpoch: 1,
        });
      });
      expect(approve()).toBeNull();
      expect(line()).not.toBeNull();
    },
  );

  it("follows the bot's chat when the task tells of the bot only later", () => {
    // All on one computer: only the chat to follow changes, not its computer.
    warmTaskServedBy("host-b", [worker("w", "bot")]);
    seedRows([approvalRow("w")]);
    const bot = holdSession("bot", "host-b", []);
    renderCardIn("w", true);
    expect(approve()).not.toBeNull();

    act(() => {
      __getOpenEpicRegistryForTests()
        .peek(EPIC)
        ?.store.setState((state) => ({
          chats: {
            ...state.chats,
            allIds: ["bot", ...state.chats.allIds],
            byId: { ...state.chats.byId, bot: { ...BOT, hostId: "host-b" } },
          },
        }));
    });
    expect(line()).not.toBeNull();

    act(() => {
      bot.store.setState({
        accessVerdict: { kind: "refused", code: "conflict" },
        accessVerdictEpoch: 1,
      });
    });
    expect(approve()).not.toBeNull();
    expect(line()).toBeNull();
  });

  it("gives the card back while the task moves, which closes the bot's chat", () => {
    warm([BOT, worker("w", "bot")]);
    seedRows([approvalRow("w")]);
    renderCardIn("w", true);
    const { setFrozenTask } = useTaskMoveDialogStore.getState();

    act(() => {
      setFrozenTask(EPIC, { moveId: "move", toName: "Team", line: "Moving" });
    });
    expect(approve()).not.toBeNull();
    expect(line()).toBeNull();

    act(() => {
      setFrozenTask(EPIC, null);
    });
    expect(line()).not.toBeNull();
  });

  it("keeps under the line what nobody answers", () => {
    warm([BOT, worker("w", "bot")]);
    seedRows([approvalRow("w")]);
    renderCardIn("w", true);
    expect(screen.getByText("Checking…")).toBeDefined();
  });

  it("keeps the card until the bot's chat has the notice it lists by", () => {
    warm([BOT, worker("w", "bot")]);
    renderCardIn("w", true);
    expect(approve()).not.toBeNull();

    seedRows([approvalRow("w")]);
    expect(approve()).toBeNull();
    expect(line()).not.toBeNull();
  });

  it("never shows the card while the notice is on its way, as the worker's open chat knows first", () => {
    warm([BOT, worker("w", "bot")]);
    const session = holdSession("w", "host-b", []);
    renderCardIn("w", true);
    expect(approve()).not.toBeNull();

    setApprovals(
      session,
      [waitingCommand("a-1", { reviewing: "checking" })],
      [],
    );
    expect(approve()).not.toBeNull();
    setApprovals(session, [waitingCommand("a-1", {})], []);
    expect(approve()).toBeNull();
    expect(line()).not.toBeNull();
  });

  it("gives the card back when the bot is archived meanwhile", () => {
    warm([BOT, worker("w", "bot")]);
    seedRows([approvalRow("w")]);
    renderCardIn("w", true);
    expect(line()).not.toBeNull();

    act(() => {
      __getOpenEpicRegistryForTests()
        .peek(EPIC)
        ?.store.setState((state) => ({
          chats: {
            ...state.chats,
            byId: { ...state.chats.byId, bot: { ...BOT, archivedAt: 5 } },
          },
        }));
    });
    expect(line()).toBeNull();
    expect(approve()).not.toBeNull();
  });
});

describe("a worker's own permission request", () => {
  const REQUEST = permissionRequest("perm", {});

  function renderRequest(settled: boolean, noticed: boolean) {
    warm([BOT, worker("w", "bot")]);
    if (noticed) {
      seedRows([
        requestRow({
          chatId: "w",
          requestKind: "permission",
          epicId: EPIC,
          resolvedAt: null,
        }),
      ]);
    }
    holdSession("w", "host-b", settled ? [] : [REQUEST]);
    render(
      inChat(
        "w",
        <RequestPermissionCard
          subject={{
            kind: "fileEdit",
            paths: ["/repo/a.ts"],
            operation: "edit",
          }}
          stamp={
            settled
              ? stampOf("perm", null, settlement({ outcome: "allowedOnce" }))
              : stampOf("perm", null, null)
          }
          forChild={null}
        />,
      ),
    );
  }

  it.each([
    { label: "", noticed: true },
    { label: ", before its notice arrives", noticed: false },
  ])("is the line to its bot while open$label", ({ noticed }) => {
    renderRequest(false, noticed);
    expect(line()).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Allow once" })).toBeNull();
  });

  it("is the closed card once answered", () => {
    renderRequest(true, true);
    expect(line()).toBeNull();
    expect(
      screen.getByLabelText("Permission request from the agent"),
    ).toBeDefined();
  });
});
