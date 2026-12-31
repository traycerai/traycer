import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type {
  DeferredTriggerProposalStamp,
  TriggerProposalStamp,
} from "@traycer/protocol/persistence/epic/connector-proposal";
import { AssistantMessageBody } from "@/components/chat/chat-message-assistant-body";
import { ChatExpansionTestProviders } from "@/components/chat/__tests__/chat-expansion-test-providers";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import { ChatViewerContext } from "@/components/chat/chat-status-capabilities";
import { DeferredTriggerProposal } from "@/components/chat/segments/deferred-trigger-proposal";
import {
  ProposalRequestShell,
  type RenderProposalRequest,
} from "@/components/chat/segments/request-shell";
import { SCOPE_UNAVAILABLE } from "@/components/chat/segments/trigger-proposal-policy";
import { TriggerProposalProvider } from "@/components/chat/segments/trigger-proposal-provider";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { NO_EXCHANGE_PEERS } from "@/components/courier/courier-bot-exchanges";
import { personSend } from "@/components/courier/__tests__/courier-person-send-fixture";
import { projectCourierTranscript } from "@/components/courier/courier-transcript-projection";
import type { ToolSegment } from "@/stores/composer/chat-store";
import {
  ACCEPTED,
  ALLOWED,
  attend,
  blur,
  changeAccess,
  CHAT_ID,
  connect,
  disposeOpened,
  dismissFrames,
  dropConnection,
  holdConnection,
  continueConnection,
  emitStatus,
  emitStatusForOtherChat,
  EPIC_ID,
  FULL_LINE,
  HOST_ID,
  NOT_OWNER,
  openWaitingSession,
  OWNER_ID,
  RESOLVE_FRAME,
  resolveFrames,
  rowWith,
  settle,
  snapshot,
  SURFACE,
  VIEWER,
  WAITING_STAMP,
  waitingTriggersOf,
  type WaitingSession,
} from "@/stores/chats/__tests__/waiting-trigger-test-support";

const connectorReads = vi.hoisted(() => ({ send: vi.fn() }));

vi.mock(
  "@/hooks/bot-connectors/bot-connector-settings-read",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/bot-connectors/bot-connector-settings-read")
    >()),
    useBotConnectorViewer: () => ({
      client: {
        signIn: () => ({ identity: "user-1", session: 1, credential: 1 }),
        subscribe: () => () => undefined,
        send: connectorReads.send,
      },
      userId: "user-1",
      signIn: { identity: "user-1", session: 1, credential: 1 },
      ready: true,
    }),
  }),
);

const BOT: ConnectorBotKey = {
  taskId: EPIC_ID,
  botOwnerKey: OWNER_ID,
  botChatId: CHAT_ID,
};
const BLOCK_ID = "waiting-block-1";

const PASSIVE = "Waiting for someone who can approve.";
const FAILED = "Couldn't check this trigger. Reopen the chat to try again.";
const CHECKING = "Checking…";
const DISCONNECTED = "Sentry is disconnected. Reconnect it in Connectors.";
const FALLBACK = "Disconnected. Reconnect it in Connectors.";
const COULD_NOT_DISMISS = /Couldn.t dismiss/;
const ACTIONS = /^(Allow|Connect|Manage|Retry)$/;

type Role = "editor" | "viewer" | "reader";
type View = "detailed" | "focused";
type State = DeferredTriggerProposalStamp["state"];

const VIEWS = [{ view: "detailed" }, { view: "focused" }] as const;

function stamped(
  state: State,
  overrides: Partial<DeferredTriggerProposalStamp>,
): DeferredTriggerProposalStamp {
  return { ...WAITING_STAMP, ...overrides, state };
}

const focusedShell: RenderProposalRequest = (request) => (
  <ProposalRequestShell
    blockId="proposal-block"
    request={request}
    askedAt={1}
  />
);

function Tile(props: {
  readonly session: WaitingSession;
  readonly person: Role;
  readonly children: ReactNode;
}) {
  const [queryClient] = useState(() => new QueryClient());
  return (
    <QueryClientProvider client={queryClient}>
      <ChatViewerContext value={props.person === "viewer"}>
        <TriggerProposalProvider
          bot={BOT}
          hostId={HOST_ID}
          canEdit={props.person !== "reader"}
          canWrite={props.person !== "reader"}
          canDismissConnect={false}
          surfaceId={SURFACE}
          waitingTriggers={waitingTriggersOf(props.session)}
        >
          {props.children}
        </TriggerProposalProvider>
      </ChatViewerContext>
    </QueryClientProvider>
  );
}

const flush = () =>
  act(async () => {
    await settle();
  });

async function mount(
  proposal: DeferredTriggerProposalStamp,
  options: {
    readonly role: Role;
    readonly view: View;
    readonly attending: boolean;
  },
): Promise<WaitingSession> {
  const session = openWaitingSession(FULL_LINE);
  if (options.attending) attend(session, SURFACE);
  connect(session, options.role === "viewer" ? VIEWER : ACCEPTED);
  render(
    <Tile session={session} person={options.role}>
      <DeferredTriggerProposal
        blockId={BLOCK_ID}
        proposal={proposal}
        renderRequest={options.view === "focused" ? focusedShell : undefined}
      />
    </Tile>,
  );
  await flush();
  return session;
}

function declineButton(): HTMLButtonElement {
  return screen.getByRole<HTMLButtonElement>("button", { name: "Not now" });
}

/** Runs a store change that re-renders mounted cards. */
function change(action: () => void): void {
  act(action);
}

function ackDismissal(
  session: WaitingSession,
  outcome: {
    readonly status: "accepted" | "rejected";
    readonly code: string | null;
  },
): void {
  const frame = dismissFrames(session).at(0);
  if (frame === undefined) throw new Error("Expected a dismissal on the wire");
  change(() => {
    session.callbacks().onActionAck({
      kind: "actionAck",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      clientActionId: frame.clientActionId,
      action: "dismissWaitingTrigger",
      ...outcome,
      reason: null,
      backgroundStopTaskIds: [],
      token: null,
    });
  });
}

beforeEach(() => {
  connectorReads.send.mockReset();
});

afterEach(() => {
  cleanup();
  disposeOpened();
});

describe.each(VIEWS)("DeferredTriggerProposal in the $view view", (target) => {
  const { view } = target;
  const attending = true;

  describe("for someone who cannot approve", () => {
    it("keeps a task reader passive even with chat owner access", async () => {
      const session = await mount(WAITING_STAMP, {
        role: "reader",
        view,
        attending,
      });
      expect(screen.getByText(PASSIVE)).not.toBeNull();
      expect(screen.queryAllByRole("button")).toEqual([]);
      expect(resolveFrames(session)).toEqual([]);
    });

    it.each([
      ["waiting", PASSIVE],
      ["unavailable", SCOPE_UNAVAILABLE],
      ["disconnected", DISCONNECTED],
    ] as const)(
      "shows a %s request as text, with no control, request or connector read",
      async (state, text) => {
        const session = await mount(stamped(state, {}), {
          role: "viewer",
          view,
          attending,
        });

        expect(screen.getByText(text)).not.toBeNull();
        expect(screen.queryByText("Needs you")).toBeNull();
        expect(screen.queryAllByRole("button")).toEqual([]);
        expect(resolveFrames(session)).toEqual([]);
        expect(dismissFrames(session)).toEqual([]);
        expect(connectorReads.send).not.toHaveBeenCalled();
      },
    );
  });

  describe("for an editor", () => {
    it("shows the waiting line and a disabled decline until the tile attends", async () => {
      const session = await mount(stamped("waiting", {}), {
        role: "editor",
        view,
        attending: false,
      });

      expect(screen.getByText(PASSIVE)).not.toBeNull();
      expect(declineButton().disabled).toBe(true);
      expect(screen.queryByText("Needs you")).toBeNull();
      expect(screen.queryAllByRole("button", { name: ACTIONS })).toEqual([]);
      expect(resolveFrames(session)).toEqual([]);

      change(() => attend(session, SURFACE));
      await flush();

      expect(declineButton().disabled).toBe(false);
      expect(resolveFrames(session)).toEqual([RESOLVE_FRAME]);
      expect(screen.getByText(PASSIVE)).not.toBeNull();
    });

    it("shows a refusal as waiting and a failed check as its own sentence", async () => {
      const session = await mount(stamped("waiting", {}), {
        role: "editor",
        view,
        attending,
      });

      change(() => {
        emitStatus(session, "another-block", "failed");
        emitStatusForOtherChat(session, BLOCK_ID);
      });
      expect(screen.queryByText(FAILED)).toBeNull();
      change(() => emitStatus(session, BLOCK_ID, "failed"));
      await flush();
      expect(resolveFrames(session)).toEqual([RESOLVE_FRAME]);
      expect(screen.getByText(FAILED)).not.toBeNull();
      expect(screen.queryByText(SCOPE_UNAVAILABLE)).toBeNull();
      expect(screen.queryByText("Needs you")).toBeNull();
      expect(screen.queryByText(PASSIVE)).toBeNull();
      change(() => emitStatus(session, BLOCK_ID, "refused"));
      expect(screen.getByText(PASSIVE)).not.toBeNull();
      expect(screen.queryByText(FAILED)).toBeNull();
      expect(screen.queryByText("Needs you")).toBeNull();
      expect(screen.queryByText(SCOPE_UNAVAILABLE)).toBeNull();
      expect(declineButton().disabled).toBe(false);
    });

    it("keeps a private failure across a blur, with the decline disabled", async () => {
      const session = await mount(stamped("waiting", {}), {
        role: "editor",
        view,
        attending,
      });
      change(() => emitStatus(session, BLOCK_ID, "failed"));

      change(() => blur(session, SURFACE));
      expect(screen.getByText(FAILED)).not.toBeNull();
      expect(declineButton().disabled).toBe(true);

      change(() => attend(session, SURFACE));
      expect(screen.getByText(FAILED)).not.toBeNull();
      expect(declineButton().disabled).toBe(false);
    });

    it("keeps the decline and the waiting line while the stream is reconnecting", async () => {
      const session = await mount(stamped("waiting", {}), {
        role: "editor",
        view,
        attending,
      });

      change(() => dropConnection(session));

      expect(screen.getByText(PASSIVE)).not.toBeNull();
      expect(declineButton().disabled).toBe(true);
    });

    it("shows the loading status once the host is checking, drops it on a blur and does not bring it back", async () => {
      const session = await mount(stamped("waiting", {}), {
        role: "editor",
        view,
        attending,
      });
      change(() => emitStatus(session, BLOCK_ID, "failed"));
      expect(screen.queryByText(CHECKING)).toBeNull();
      change(() => emitStatus(session, BLOCK_ID, "checking"));
      expect(screen.queryByText(FAILED)).toBeNull();
      expect(screen.queryByText(PASSIVE)).toBeNull();
      expect(screen.getByText(CHECKING)).not.toBeNull();
      expect(connectorReads.send).not.toHaveBeenCalled();
      expect(screen.queryByText("Needs you")).toBeNull();

      change(() => blur(session, SURFACE));
      expect(screen.queryByText(CHECKING)).toBeNull();
      expect(screen.getByText(PASSIVE)).not.toBeNull();
      expect(declineButton().disabled).toBe(true);

      change(() => attend(session, SURFACE));
      expect(screen.queryByText(CHECKING)).toBeNull();
    });

    it.each(["checking", "failed"] as const)(
      "drops a private %s when the connection drops or the person is refused, and does not restore it",
      async (status) => {
        const session = await mount(stamped("waiting", {}), {
          role: "editor",
          view,
          attending,
        });
        const text = status === "checking" ? CHECKING : FAILED;
        change(() => emitStatus(session, BLOCK_ID, status));
        expect(screen.getByText(text)).not.toBeNull();

        change(() => changeAccess(session, NOT_OWNER));
        expect(screen.queryByText(text)).toBeNull();
        change(() => changeAccess(session, ALLOWED));
        expect(screen.queryByText(text)).toBeNull();

        change(() => emitStatus(session, BLOCK_ID, status));
        expect(screen.getByText(text)).not.toBeNull();
        change(() => dropConnection(session));
        expect(screen.queryByText(text)).toBeNull();
        expect(screen.getByText(PASSIVE)).not.toBeNull();
      },
    );

    it.each(["unavailable", "disconnected"] as const)(
      "shows the shared %s outcome with a decline and no way to connect or allow",
      async (state) => {
        await mount(stamped(state, {}), { role: "editor", view, attending });

        expect(
          screen.getByText(
            state === "unavailable" ? SCOPE_UNAVAILABLE : DISCONNECTED,
          ),
        ).not.toBeNull();
        expect(screen.queryByText("Needs you") !== null).toBe(
          view === "focused",
        );
        expect(declineButton().disabled).toBe(false);
        expect(screen.queryAllByRole("button", { name: ACTIONS })).toEqual([]);
      },
    );

    it.each(["waiting", "unavailable", "disconnected"] as const)(
      "sends one exact dismissal for a %s card however often it is pressed",
      async (state) => {
        const session = await mount(stamped(state, {}), {
          role: "editor",
          view,
          attending,
        });

        fireEvent.click(declineButton());
        fireEvent.click(declineButton());

        const sent = dismissFrames(session);
        expect(sent).toHaveLength(1);
        const clientActionId = sent[0].clientActionId;
        expect(clientActionId.length).toBeGreaterThan(0);
        expect(sent).toEqual([
          {
            kind: "dismissWaitingTrigger",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            blockId: BLOCK_ID,
            clientActionId,
          },
        ]);
        expect(connectorReads.send).not.toHaveBeenCalled();
      },
    );

    it.each(["during", "after"] as const)(
      "keeps the decline disabled when the accepted ack arrives %s a transport hold",
      async (timing) => {
        const session = await mount(WAITING_STAMP, {
          role: "editor",
          view,
          attending,
        });
        fireEvent.click(declineButton());
        const [first] = dismissFrames(session);
        change(() => holdConnection(session));
        if (timing === "during")
          ackDismissal(session, { status: "accepted", code: null });
        expect(declineButton().disabled).toBe(true);
        change(() => continueConnection(session));
        await flush();
        if (timing === "after")
          ackDismissal(session, { status: "accepted", code: null });
        expect(declineButton().disabled).toBe(true);
        fireEvent.click(declineButton());
        expect(dismissFrames(session)).toEqual([first]);
        expect(resolveFrames(session)).toHaveLength(2);
      },
    );

    it.each(["during", "after"] as const)(
      "does not replay a dismissal rejected as stale %s a transport hold",
      async (timing) => {
        const session = await mount(WAITING_STAMP, {
          role: "editor",
          view,
          attending,
        });
        fireEvent.click(declineButton());
        const reject = () =>
          ackDismissal(session, {
            status: "rejected",
            code: "WAITING_TRIGGER_STALE",
          });
        change(() => holdConnection(session));
        if (timing === "during") reject();
        expect(declineButton().disabled).toBe(true);
        change(() => continueConnection(session));
        await flush();
        if (timing === "after") reject();
        expect(dismissFrames(session)).toHaveLength(1);
        expect(declineButton().disabled).toBe(false);
        expect(screen.queryByText(COULD_NOT_DISMISS)).toBeNull();
        fireEvent.click(declineButton());
        const sent = dismissFrames(session);
        expect(sent).toHaveLength(2);
        expect(sent[1].clientActionId).not.toBe(sent[0].clientActionId);
      },
    );

    it("holds the decline through a blur and an accepted ack, until the settled card arrives", async () => {
      const session = await mount(stamped("waiting", {}), {
        role: "editor",
        view,
        attending,
      });
      fireEvent.click(declineButton());

      change(() => blur(session, SURFACE));
      change(() => attend(session, SURFACE));
      expect(declineButton().disabled).toBe(true);
      ackDismissal(session, { status: "accepted", code: null });
      fireEvent.click(declineButton());

      expect(declineButton().disabled).toBe(true);
      expect(dismissFrames(session)).toHaveLength(1);
    });

    it.each([
      ["stale", "WAITING_TRIGGER_STALE", false],
      ["any other", null, true],
    ] as const)(
      "re-enables the decline after a %s refusal, and says so only for the other",
      async (_name, code, says) => {
        const session = await mount(stamped("waiting", {}), {
          role: "editor",
          view,
          attending,
        });
        fireEvent.click(declineButton());

        ackDismissal(session, { status: "rejected", code });

        expect(declineButton().disabled).toBe(false);
        expect(screen.queryByText(COULD_NOT_DISMISS) !== null).toBe(says);
        fireEvent.click(declineButton());
        expect(dismissFrames(session)).toHaveLength(2);
      },
    );
  });

  describe("when the host replaces the card", () => {
    it("clears a dismissal error when the waiting row becomes disconnected", async () => {
      const session = await mount(WAITING_STAMP, {
        role: "editor",
        view,
        attending,
      });
      fireEvent.click(declineButton());
      ackDismissal(session, { status: "rejected", code: null });
      change(() =>
        snapshot(session, {
          ...ACCEPTED,
          messages: [rowWith(BLOCK_ID, WAITING_STAMP)],
        }),
      );
      expect(screen.getByText(COULD_NOT_DISMISS)).not.toBeNull();
      change(() =>
        snapshot(session, {
          ...ACCEPTED,
          messages: [rowWith(BLOCK_ID, stamped("disconnected", {}))],
        }),
      );
      expect(screen.queryByText(COULD_NOT_DISMISS)).toBeNull();
      expect(declineButton().disabled).toBe(false);
    });

    it.each([
      ["waiting", WAITING_STAMP, true, true],
      ["an ordinary block", null, false, false],
      [
        "disconnected",
        { ...WAITING_STAMP, state: "disconnected" },
        false,
        true,
      ],
      ["dismissed", { ...WAITING_STAMP, state: "dismissed" }, false, false],
    ] as const)(
      "keeps a private status and a held dismissal only while the row is %s",
      async (_name, stamp, keepsStatus, keepsDismissal) => {
        const session = await mount(stamped("waiting", {}), {
          role: "editor",
          view,
          attending,
        });
        change(() => emitStatus(session, BLOCK_ID, "failed"));
        fireEvent.click(declineButton());

        change(() =>
          snapshot(session, {
            ...ACCEPTED,
            messages: [rowWith(BLOCK_ID, stamp)],
          }),
        );

        expect(screen.queryByText(FAILED) !== null).toBe(keepsStatus);
        expect(declineButton().disabled).toBe(keepsDismissal);
      },
    );
  });

  describe("what the card shows", () => {
    it("names the service, the requested scope key, the event and the filters, not the reason", async () => {
      await mount(stamped("waiting", {}), { role: "viewer", view, attending });

      for (const text of ["Sentry", /checkout-web/, /Issue created/, /Fatal/]) {
        expect(screen.getAllByText(text).length).toBeGreaterThan(0);
      }
      expect(screen.queryByText(WAITING_STAMP.reason)).toBeNull();
    });

    it("does not direct someone to connect a hidden service", async () => {
      await mount(
        stamped("disconnected", {
          catalogueId: "pagerduty",
          scopeKey: "all",
          eventKind: "incident.triggered",
          filters: {},
        }),
        { role: "viewer", view, attending },
      );
      expect(screen.getByText("Not connected")).not.toBeNull();
    });

    it("falls back to the plain sentence for a service with no known name", async () => {
      await mount(
        stamped("disconnected", { catalogueId: "unlisted-service" }),
        {
          role: "viewer",
          view,
          attending,
        },
      );

      expect(screen.getByText(FALLBACK)).not.toBeNull();
    });
  });
});

describe("a dismissed deferred card", () => {
  it("keeps its Dismissed summary in both views", async () => {
    await mount(stamped("dismissed", {}), {
      role: "viewer",
      view: "detailed",
      attending: true,
    });
    expect(screen.getByText("Dismissed")).not.toBeNull();
    cleanup();

    await mount(stamped("dismissed", {}), {
      role: "viewer",
      view: "focused",
      attending: true,
    });
    expect(screen.getByText("Dismissed")).not.toBeNull();
  });
});

describe("a waiting card in the assistant body", () => {
  const NORMAL: TriggerProposalStamp = {
    catalogueId: "sentry",
    scopeKey: "project:checkout-web",
    scopeLabel: "checkout-web",
    eventKind: "issue.created",
    filters: { levels: ["fatal"] },
    reason: "Find fatal checkout errors.",
    installSnapshot: { state: "connected", installKeys: ["sentry-install-a"] },
    dismissed: false,
  };

  function segmentWith(
    proposal:
      | { readonly deferredTriggerProposal: DeferredTriggerProposalStamp }
      | { readonly triggerProposal: TriggerProposalStamp },
  ): ToolSegment {
    return {
      ...personSend(BLOCK_ID, "", 1),
      toolName: "proposal",
      agentMessageSend: null,
      ...proposal,
    };
  }

  function body(
    session: WaitingSession,
    segment: ToolSegment,
    focused: boolean,
  ): ReactNode {
    const rows = projectCourierTranscript({
      messages: [
        { ...makeMessage(0, "user"), content: "Set up the Sentry trigger." },
        { ...makeMessage(1, "assistant"), segments: [segment] },
      ],
      judgingApprovalIds: new Set(),
      exchangePeers: NO_EXCHANGE_PEERS,
    });
    const assistant = rows.find((row) => row.role === "assistant");
    if (assistant === undefined || assistant.role !== "assistant") {
      throw new Error("Expected the projected bot bubble.");
    }
    return (
      <ChatExpansionTestProviders tileInstanceId="deferred-trigger-body-test">
        <CourierSkinContext value={focused}>
          <Tile session={session} person="viewer">
            <AssistantMessageBody
              turnId={null}
              segments={focused ? assistant.segments : [segment]}
              backgroundToolBlockIds={new Set<string>()}
              runState={null}
              messageId="assistant:deferred-trigger"
              elapsedStartedAt={0}
              turnHasOnlyAutonomousResumeSegments={false}
              autonomousResumeOwed={false}
              foldedBackgroundEvents={undefined}
              showCompletionFooter={false}
              pausedDurationMs={0}
              pausedSinceMs={null}
              completedAt={null}
              stopped={null}
              meta={null}
              manualRungAnchorId={null}
              routingSettledNoticeId={null}
              nextStepActions={null}
              forkAction={null}
              interviewDeliveryRetry={null}
            />
          </Tile>
        </CourierSkinContext>
      </ChatExpansionTestProviders>
    );
  }

  it.each([true, false])(
    "becomes the ordinary card in place on the same block (focused: %s)",
    (focused) => {
      const session = openWaitingSession(FULL_LINE);
      connect(session, VIEWER);
      const view = render(
        body(
          session,
          segmentWith({ deferredTriggerProposal: WAITING_STAMP }),
          focused,
        ),
      );
      expect(screen.getByText(PASSIVE)).not.toBeNull();
      expect(screen.getAllByTestId("trigger-proposal")).toHaveLength(1);

      view.rerender(
        body(session, segmentWith({ triggerProposal: NORMAL }), focused),
      );

      expect(screen.queryByText(PASSIVE)).toBeNull();
      expect(screen.getAllByText(/checkout-web/).length).toBeGreaterThan(0);
      expect(screen.getAllByTestId("trigger-proposal")).toHaveLength(1);
      expect(screen.queryAllByRole("button")).toEqual([]);
    },
  );
});

describe("the bot tile's registration as an editor", () => {
  function tile(
    session: WaitingSession,
    options: { readonly bot: ConnectorBotKey; readonly canEdit: boolean },
  ) {
    return (
      <QueryClientProvider client={new QueryClient()}>
        <TriggerProposalProvider
          bot={options.bot}
          hostId={HOST_ID}
          canEdit={options.canEdit}
          canWrite={options.canEdit}
          canDismissConnect={options.canEdit}
          surfaceId={SURFACE}
          waitingTriggers={waitingTriggersOf(session)}
        >
          <span />
        </TriggerProposalProvider>
      </QueryClientProvider>
    );
  }

  function seated() {
    const session = openWaitingSession(FULL_LINE);
    attend(session, SURFACE);
    connect(session, ACCEPTED);
    return session;
  }

  it("asks once the tile mounts, and stops when it unmounts", async () => {
    const session = seated();
    const view = render(tile(session, { bot: BOT, canEdit: true }));
    await flush();
    expect(resolveFrames(session)).toEqual([RESOLVE_FRAME]);

    view.unmount();
    blur(session, SURFACE);
    attend(session, SURFACE);
    await flush();

    expect(resolveFrames(session)).toHaveLength(1);
  });

  it.each([
    ["a tile that cannot edit", { bot: BOT, canEdit: false }],
    [
      "a bot owned by someone else",
      { bot: { ...BOT, botOwnerKey: "someone-else" }, canEdit: true },
    ],
    [
      "another task's bot",
      { bot: { ...BOT, taskId: "another-task" }, canEdit: true },
    ],
  ] as const)("registers nothing for %s", async (_name, options) => {
    const session = seated();

    render(tile(session, options));
    await flush();

    expect(resolveFrames(session)).toEqual([]);
  });
});
