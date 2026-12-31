import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { BotConnectorSettingsError } from "@/hooks/bot-connectors/bot-connector-settings-read";
import type {
  ConnectorStandingAction,
  ConnectorStandingRow,
} from "@traycer/protocol/environment/connector-bot-settings";
import type { ChatRequestSettlement } from "@traycer/protocol/persistence/epic/content-blocks";
import type {
  ChatRequestChange,
  ConnectorLine,
} from "@traycer/protocol/persistence/epic/outside-conversation";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { ChatAttachmentScopeContext } from "@/components/chat/chat-attachment-scope-context";
import { ProposalEditContext } from "@/components/chat/segments/trigger-proposal-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { BotStanding } from "@/hooks/bot-triggers/use-bot-standing";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";
import {
  OWNER_ACCESS,
  openRequestSession,
  permissionRequest,
  type PermissionRequest,
  REQUEST_IDS,
  seatRequests,
  settlement,
  stampOf,
  VIEWER_ACCESS,
  type RequestSession,
} from "@/stores/chats/__tests__/request-test-support";

const mockSession = vi.hoisted<{ handle: ChatSessionStoreHandle | null }>(
  () => ({ handle: null }),
);
const standing = vi.hoisted<{
  status: BotStanding["status"];
  rows: ConnectorStandingRow[];
  pending: boolean;
  verify: Mock<BotStanding["verify"]>;
  allow: Mock<BotStanding["allow"]>;
  askAgain: Mock<BotStanding["askAgain"]>;
}>(() => ({
  status: "ready",
  rows: [],
  pending: false,
  verify: vi.fn<BotStanding["verify"]>(),
  allow: vi.fn<BotStanding["allow"]>(),
  askAgain: vi.fn<BotStanding["askAgain"]>(),
}));
const openLink = vi.hoisted(() => vi.fn(() => Promise.resolve()));

vi.mock("@/lib/registries/chat-session-registry", () => ({
  useExistingChatSessionHandle: () => mockSession.handle,
}));
vi.mock("@/hooks/epics/use-collaborator-display-name", () => ({
  useCollaboratorDisplayName: () => "Priya",
}));
vi.mock("@/lib/links/open-link", () => ({ useOpenLink: () => openLink }));
vi.mock("@/hooks/bot-connectors/use-owning-bot-key", () => ({
  useOwningBotKey: () => ({
    taskId: "epic-req",
    botOwnerKey: "owner-req",
    botChatId: "chat-req",
  }),
}));
vi.mock("@/hooks/bot-triggers/use-bot-standing", () => ({
  useBotStanding: (bot: object | null): BotStanding => ({
    status: bot === null ? "unsupported" : standing.status,
    rows: bot === null ? [] : standing.rows,
    retry: null,
    pending: () => standing.pending,
    verify: standing.verify,
    allow: standing.allow,
    askAgain: standing.askAgain,
  }),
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
  imageWaitsFor: null,
};

const REQUEST_ID = "change-1";
const URL = "https://sentry.io/issues/42";
const CHANGE: ChatRequestChange = {
  provider: "sentry",
  question: "Resolve this issue in Sentry?",
  subject: "CHECKOUT-42 · checkout-web",
  url: URL,
  always: { action: "resolve", label: "Always resolve" },
};
const KEY: ConnectorStandingAction = { provider: "sentry", action: "resolve" };
const ORDINARY_CARD_WORDS = [
  "The agent can do this in this repo from now on without asking.",
  "It did not run.",
  "Allow once",
];
/** An answered card stays open, and no longer asks for the person. */
const SETTLED_ABSENT_WORDS = [...ORDINARY_CARD_WORDS, "Needs you"];

let session: RequestSession;

beforeEach(() => {
  session = openRequestSession(true);
  mockSession.handle = session.handle;
  standing.status = "ready";
  standing.rows = [];
  standing.pending = false;
  standing.verify.mockReset();
  standing.allow.mockReset().mockResolvedValue(undefined);
  standing.askAgain.mockReset().mockResolvedValue(undefined);
  openLink.mockClear();
});

afterEach(() => {
  cleanup();
  session.handle.dispose();
  mockSession.handle = null;
  vi.restoreAllMocks();
});

interface Drawing {
  readonly change: ChatRequestChange;
  readonly settlement: ChatRequestSettlement | null;
  readonly line: ConnectorLine | undefined;
  readonly canEdit: boolean;
  /** The worker whose question it is, in the bot's chat. */
  readonly worker: string | null;
}

const OPEN: Drawing = {
  change: CHANGE,
  settlement: null,
  line: undefined,
  canEdit: true,
  worker: null,
};

function card(drawing: Drawing): ReactNode {
  return drawCard(drawing, "bash", "Apply the migration");
}

function drawCard(
  drawing: Drawing,
  toolName: string,
  description: string,
): ReactNode {
  // An open question's change comes from the live request; a settled one's
  // from the block's stamp.
  const stamp = {
    ...stampOf(REQUEST_ID, null, drawing.settlement),
    ...(drawing.settlement === null ? {} : { change: drawing.change }),
  };
  return (
    <TooltipProvider>
      <ChatAttachmentScopeContext.Provider value={SCOPE}>
        <ProposalEditContext value={drawing.canEdit}>
          <RequestPermissionCard
            subject={{
              kind: "tool",
              segment: {
                id: "approval-block",
                kind: "approval",
                toolName,
                description,
                inputSummary: "psql -f 0042.sql",
                inputDetail: null,
                decision: null,
                request: stamp,
                connectorLine: drawing.line,
              },
            }}
            stamp={stamp}
            forChild={
              drawing.worker === null
                ? null
                : { name: drawing.worker, onOpen: () => undefined }
            }
          />
        </ProposalEditContext>
      </ChatAttachmentScopeContext.Provider>
    </TooltipProvider>
  );
}

function request(change: ChatRequestChange): PermissionRequest {
  const base = permissionRequest(REQUEST_ID, {});
  return { ...base, payload: { ...base.payload, change } };
}

function ask(
  access: typeof OWNER_ACCESS | typeof VIEWER_ACCESS,
  over: Drawing,
) {
  seatRequests(session, access, [request(over.change)]);
  return render(card(over));
}

/**
 * An answered request the computer still keeps on the stream, because it has
 * not written the outcome's line yet.
 */
function answered(settled: ChatRequestSettlement): PermissionRequest {
  return { ...request(CHANGE), settlement: settled };
}

/** The card as a chat opened again draws it: nothing left on the stream. */
function reopen(over: Drawing) {
  seatRequests(session, OWNER_ACCESS, []);
  return render(card(over));
}

function changed(
  outcome: "done" | "declined" | "failed" | "unknown",
  line: string,
  url: string | null,
): ConnectorLine {
  return {
    kind: "changed",
    provider: "sentry",
    outcome,
    line,
    url,
    always: null,
  };
}

/** The line of a change whose question was answered "Always". */
const ANSWERED_ALWAYS: ConnectorLine = {
  kind: "changed",
  provider: "sentry",
  outcome: "done",
  line: "Resolved in Sentry",
  url: URL,
  always: "resolve",
};
const SAVED_YES: ConnectorStandingRow = {
  ...KEY,
  label: "Resolve issues",
  allowedBy: null,
};

function press(name: string): void {
  fireEvent.click(screen.getByRole("button", { name }));
}

function buttons(): HTMLElement[] {
  return screen.queryAllByRole("button");
}

function labels(): string[] {
  // A waiting button's spinner is drawn in braille frames after its label.
  return buttons().map((button) =>
    button.textContent.replace(/[\u2800-\u28ff]+$/, ""),
  );
}

/** The labels of the buttons that wait on their answer. */
function waiting(): string[] {
  return labels().filter(
    (label, index) => label !== buttons()[index].textContent,
  );
}

function isHeld(button: HTMLElement): boolean {
  return button.getAttribute("aria-disabled") === "true";
}

function allHeld(): boolean {
  return buttons().every(isHeld);
}

/** The time in the card's header. */
function headerTime(): string | null {
  return document.querySelector("time")?.getAttribute("datetime") ?? null;
}

/** A settled request's closed row, which would hide what became of it. */
function rowToOpen(): Element | null {
  return document.querySelector("button[aria-expanded]");
}

function ackDecision(
  clientActionId: string,
  status: "accepted" | "rejected",
  code: string | null,
): void {
  session.callbacks().onActionAck({
    kind: "actionAck",
    hasBinaryPayload: false,
    ...REQUEST_IDS,
    clientActionId,
    action: "requestDecide",
    status,
    code,
    reason: null,
    backgroundStopTaskIds: [],
    token: null,
  });
}

function settleOnStream(settled: ChatRequestSettlement): void {
  session.callbacks().onRequestFrame({
    kind: "requestChanged",
    hasBinaryPayload: false,
    ...REQUEST_IDS,
    request: answered(settled),
  });
}

function decisions() {
  return session.sent.filter((frame) => frame.kind === "requestDecide");
}

describe("a Jira post customers can read", () => {
  const action = `public:12345:${"a".repeat(64)}`;
  const label = "Always post for customers in Support on help.atlassian.net";
  const change = {
    provider: "jira",
    question: "Post on HELP-42?",
    subject: "HELP-42",
    url: null,
    always: { action, label },
  };
  const key = { provider: "jira", action };
  const text = "First line\n" + "x".repeat(1_100) + "\nLast line";

  function showPost(conversation: boolean): PermissionRequest {
    const toolName = "mcp__traycer_a2a__traycer_post";
    const description = `${change.question}\n\n${text}`;
    const base = permissionRequest(REQUEST_ID, { allowScopes: ["once"] });
    const approval = base.payload.approval;
    if (approval.kind !== "tool") throw new Error("expected a tool");
    const post = {
      ...base,
      payload: {
        ...base.payload,
        change,
        approval: {
          ...approval,
          card: { ...approval.card, toolName, description, input: { text } },
        },
      },
    };
    seatRequests(session, OWNER_ACCESS, [post]);
    render(
      <CourierSkinContext value={conversation}>
        {drawCard({ ...OPEN, change }, toolName, description)}
      </CourierSkinContext>,
    );
    return post;
  }

  it.each([
    { conversation: true, answer: "Yes", decision: "allowOnce" },
    { conversation: false, answer: "No", decision: "deny" },
  ])(
    "shows the whole post before $answer and sends only $decision",
    ({ conversation, answer, decision }) => {
      showPost(conversation);
      expect(document.querySelector("pre")?.textContent).toBe(text);
      expect(labels()).toEqual(["No", label, "Yes"]);
      press(answer);
      expect(decisions()).toEqual([expect.objectContaining({ decision })]);
      expect(standing.allow).not.toHaveBeenCalled();
    },
  );

  beforeEach(() => {
    vi.spyOn(toast, "error").mockReturnValue("error");
    vi.spyOn(toast, "success").mockReturnValue("success");
  });

  function pressAlways(): string {
    press(label);
    expect(decisions()).toEqual([
      expect.objectContaining({ decision: "allowOnce" }),
    ]);
    expect(standing.allow).not.toHaveBeenCalled();
    return decisions()[0].clientActionId;
  }

  function answer(
    post: PermissionRequest,
    outcome: "allowedOnce" | "denied",
  ): void {
    session.callbacks().onRequestFrame({
      kind: "requestChanged",
      hasBinaryPayload: false,
      ...REQUEST_IDS,
      request: { ...post, settlement: settlement({ outcome }) },
    });
  }

  function close(): void {
    session.callbacks().onRequestFrame({
      kind: "requestClosed",
      hasBinaryPayload: false,
      ...REQUEST_IDS,
      requestId: REQUEST_ID,
    });
  }

  async function deliver(frame: () => void): Promise<void> {
    await act(() => Promise.resolve().then(frame));
  }

  it.each(["denied", "allowedOnce"] as const)(
    "does not save or undo when another window won with %s",
    async (outcome) => {
      const post = showPost(true);
      const id = pressAlways();
      standing.askAgain.mockRejectedValue(new Error("offline"));
      await deliver(() => {
        answer(post, outcome);
        close();
        ackDecision(id, "rejected", "REQUEST_SETTLED");
      });
      expect(standing.allow).not.toHaveBeenCalled();
      expect(standing.askAgain).not.toHaveBeenCalled();
    },
  );

  it("never saves on a stale request", async () => {
    showPost(false);
    const id = pressAlways();
    await deliver(() => {
      ackDecision(id, "rejected", "REQUEST_NOT_FOUND");
    });
    expect(standing.allow).not.toHaveBeenCalled();
  });

  it("cannot reuse the acknowledgement of a No sent before the next render", async () => {
    showPost(false);
    const no = screen.getByRole("button", { name: "No" });
    const always = screen.getByRole("button", { name: label });
    await deliver(() => {
      no.click();
      always.click();
      ackDecision(decisions()[0].clientActionId, "accepted", null);
    });
    expect(decisions()).toEqual([
      expect.objectContaining({ decision: "deny" }),
    ]);
    expect(standing.allow).not.toHaveBeenCalled();
  });

  it("does not take a reconnect with allowedOnce as this window's acceptance", async () => {
    const post = showPost(true);
    pressAlways();
    await deliver(() => {
      session.callbacks().onConnectionStatus("reconnecting", null, null, null);
      seatRequests(session, OWNER_ACCESS, [
        { ...post, settlement: settlement({ outcome: "allowedOnce" }) },
      ]);
    });
    expect(standing.allow).not.toHaveBeenCalled();
  });

  it("waits past close for its own accepted answer when Always wins", async () => {
    const post = showPost(false);
    const id = pressAlways();
    act(() => {
      answer(post, "allowedOnce");
      close();
    });
    cleanup();
    expect(standing.allow).not.toHaveBeenCalled();
    await deliver(() => {
      ackDecision(id, "accepted", null);
    });
    expect(standing.allow).toHaveBeenCalledExactlyOnceWith(key);
    expect(standing.askAgain).not.toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledWith("Saved", { description: label });
  });

  it("keeps the one approval and reports a refused grant after the card closes", async () => {
    const saved = Promise.withResolvers<void>();
    standing.allow.mockReturnValue(saved.promise);
    const post = showPost(true);
    const id = pressAlways();
    await deliver(() => {
      answer(post, "allowedOnce");
      ackDecision(id, "accepted", null);
    });
    expect(standing.allow).toHaveBeenCalledExactlyOnceWith(key);
    act(close);
    cleanup();
    await act(async () => {
      saved.reject(new BotConnectorSettingsError({ kind: "forbidden" }));
      await saved.promise.catch(() => undefined);
    });
    expect(standing.verify).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(`Couldn’t save “${label}”`, {
      description: "Check Edit bot → Triggers → Without asking.",
    });
    expect(decisions()).toHaveLength(1);
  });

  it.each(["present", "absent", "unreadable"] as const)(
    "checks a lost save reply after close with the grant %s",
    async (result) => {
      standing.allow.mockRejectedValue(
        new BotConnectorSettingsError({ kind: "unavailable" }),
      );
      if (result === "unreadable")
        standing.verify.mockRejectedValue(new Error("offline"));
      else standing.verify.mockResolvedValue(result === "present");
      const post = showPost(true);
      const id = pressAlways();
      await deliver(() => {
        answer(post, "allowedOnce");
        close();
        ackDecision(id, "accepted", null);
      });
      expect(standing.verify).toHaveBeenCalledExactlyOnceWith(key);
      expect(screen.queryByRole("button", { name: "No" })).toBeNull();
      expect(decisions()).toHaveLength(1);
      expect(standing.askAgain).not.toHaveBeenCalled();
      if (result === "present") {
        expect(toast.success).toHaveBeenCalledWith("Saved", {
          description: label,
        });
        expect(toast.error).not.toHaveBeenCalled();
      } else {
        expect(toast.error).toHaveBeenCalledWith(
          expect.stringContaining("may not"),
          { description: "Check Edit bot → Triggers → Without asking." },
        );
        expect(toast.success).not.toHaveBeenCalled();
      }
    },
  );
});

describe("the question before a change", () => {
  it("asks in the server's words with No, Always and Yes, and nothing of the ordinary card", () => {
    ask(OWNER_ACCESS, OPEN);

    expect(screen.getByRole("region", { name: CHANGE.question })).toBeDefined();
    expect(screen.getByText("Needs you")).toBeDefined();
    expect(screen.getByText("Permission")).toBeDefined();
    expect(headerTime()).toBe(
      new Date(request(CHANGE).payload.approval.card.requestedAt).toISOString(),
    );
    expect(screen.queryByText(/^For /)).toBeNull();
    expect(screen.getByText(CHANGE.subject)).toBeDefined();
    expect(labels()).toEqual(["No", "Always resolve", "Yes"]);
    for (const words of ORDINARY_CARD_WORDS) {
      expect(document.body.textContent).not.toContain(words);
    }
  });

  it("names the worker whose question the bot's chat draws", () => {
    ask(OWNER_ACCESS, { ...OPEN, worker: "Scout" });

    expect(screen.getByText("For Scout")).toBeDefined();
    expect(screen.getByText("Needs you")).toBeDefined();
  });

  it.each([
    { name: "No", decision: "deny" },
    { name: "Yes", decision: "allowOnce" },
  ])("sends $decision on one press of $name", ({ name, decision }) => {
    ask(OWNER_ACCESS, OPEN);

    press(name);

    expect(decisions()).toEqual([
      expect.objectContaining({
        requestId: REQUEST_ID,
        decision,
        note: null,
      }),
    ]);
    expect(allHeld()).toBe(true);
    expect(standing.allow).not.toHaveBeenCalled();
  });

  it("sends one decision for two quick presses", () => {
    ask(OWNER_ACCESS, OPEN);
    const yes = screen.getByRole("button", { name: "Yes" });

    act(() => {
      yes.click();
      yes.click();
    });

    expect(decisions()).toHaveLength(1);
  });

  it("saves Always for the bot before it answers yes", async () => {
    const saved = Promise.withResolvers<void>();
    standing.allow.mockReturnValue(saved.promise);
    ask(OWNER_ACCESS, OPEN);

    press("Always resolve");

    expect(standing.allow).toHaveBeenCalledExactlyOnceWith(KEY);
    expect(decisions()).toEqual([]);
    expect(allHeld()).toBe(true);
    press("Yes");
    press("No");
    expect(decisions()).toEqual([]);

    await act(async () => {
      saved.resolve();
      await saved.promise;
    });

    expect(decisions()).toEqual([
      expect.objectContaining({ decision: "allowOnce" }),
    ]);
    expect(allHeld()).toBe(true);
  });

  it("sends allowAlways when the computer accepts it", async () => {
    const saved = Promise.withResolvers<void>();
    standing.allow.mockReturnValue(saved.promise);
    ask(OWNER_ACCESS, { ...OPEN, change: { ...CHANGE, acceptsAlways: true } });

    press("Always resolve");
    await act(async () => {
      saved.resolve();
      await saved.promise;
    });

    expect(decisions()).toEqual([
      expect.objectContaining({ decision: "allowAlways" }),
    ]);
  });

  it("takes Always back without sending a decision when another window denies while Always is saving", async () => {
    const saved = Promise.withResolvers<void>();
    standing.allow.mockReturnValue(saved.promise);
    ask(OWNER_ACCESS, { ...OPEN, change: { ...CHANGE, acceptsAlways: true } });

    press("Always resolve");
    expect(standing.allow).toHaveBeenCalledExactlyOnceWith(KEY);

    act(() => {
      settleOnStream(settlement({ outcome: "denied" }));
    });
    await act(async () => {
      saved.resolve();
      await saved.promise;
    });

    expect(decisions()).toEqual([]);
    expect(standing.askAgain).toHaveBeenCalledExactlyOnceWith(KEY);
  });

  it.each(["succeeds", "fails"])(
    "handles a rejected Always grant after the card closes (withdrawal %s)",
    async (outcome) => {
      const warn = vi.spyOn(toast, "error").mockReturnValue("error");
      const removal = Promise.withResolvers<void>();
      standing.askAgain.mockReturnValueOnce(removal.promise);
      const view = ask(OWNER_ACCESS, {
        ...OPEN,
        change: { ...CHANGE, acceptsAlways: true },
      });

      press("Always resolve");
      await waitFor(() => expect(decisions()).toHaveLength(1));
      const [{ clientActionId }] = decisions();
      act(() => {
        settleOnStream(settlement({ outcome: "denied" }));
        ackDecision(clientActionId, "rejected", "REQUEST_SETTLED");
      });
      await waitFor(() =>
        expect(standing.askAgain).toHaveBeenCalledExactlyOnceWith(KEY),
      );
      view.unmount();

      if (outcome === "fails") {
        removal.reject(new Error("offline"));
        await removal.promise.catch(() => undefined);
        expect(warn).toHaveBeenCalledExactlyOnceWith(
          "The bot may still have permission. Check its settings.",
        );
      } else {
        removal.resolve();
        await removal.promise;
        expect(warn).not.toHaveBeenCalled();
      }
    },
  );

  /** Always on an older computer, its sent yes swept before the answer. */
  async function reconnectDuringAlways(outcome: "allowedOnce" | "denied") {
    const saved = Promise.withResolvers<void>();
    standing.allow.mockReturnValue(saved.promise);
    const view = ask(OWNER_ACCESS, OPEN);

    press("Always resolve");
    await act(async () => {
      saved.resolve();
      await saved.promise;
    });
    expect(decisions()).toEqual([
      expect.objectContaining({ decision: "allowOnce" }),
    ]);
    const [{ clientActionId }] = decisions();

    await act(async () => {
      session.callbacks().onConnectionStatus("reconnecting", null, null, null);
      seatRequests(session, OWNER_ACCESS, [answered(settlement({ outcome }))]);
      await Promise.resolve();
    });
    return { view, clientActionId };
  }

  it.each([
    { does: "keeps Always", outcome: "allowedOnce", takenBack: 0 },
    { does: "takes Always back", outcome: "denied", takenBack: 1 },
  ] as const)(
    "$does when a reconnect drops the sent yes and the request reads $outcome",
    async ({ outcome, takenBack }) => {
      const { clientActionId } = await reconnectDuringAlways(outcome);

      const state = session.handle.store.getState();
      expect(state.pendingActions).not.toHaveProperty(clientActionId);
      expect(state.acceptedActions).not.toHaveProperty(clientActionId);
      expect(state.errorNotices).toEqual([]);
      expect(standing.askAgain.mock.calls).toHaveLength(takenBack);
    },
  );

  it.each([
    changed("failed", "Sentry refused this", null),
    changed("done", "Resolved in Sentry", URL),
  ])(
    "offers Ask again, not Open, when the $outcome line follows a swept yes",
    async (line) => {
      const { view } = await reconnectDuringAlways("allowedOnce");
      standing.rows = [SAVED_YES];

      view.rerender(
        card({
          ...OPEN,
          settlement: settlement({ outcome: "allowedOnce" }),
          line,
        }),
      );

      expect(labels()).toEqual(["Ask again"]);
    },
  );

  it.each([
    {
      why: "the host accepts this window's decision",
      hadBefore: false,
      settledOutcome: null,
      ackStatus: "accepted",
      ackCode: null,
    },
    {
      why: "another window already settled as allowedAlways",
      hadBefore: false,
      settledOutcome: "allowedAlways",
      ackStatus: "rejected",
      ackCode: "REQUEST_SETTLED",
    },
    {
      why: "standing was already granted before the press",
      hadBefore: true,
      settledOutcome: "denied",
      ackStatus: "rejected",
      ackCode: "REQUEST_SETTLED",
    },
  ] as const)(
    "does not take Always back when $why",
    async ({ hadBefore, settledOutcome, ackStatus, ackCode }) => {
      if (hadBefore) standing.rows = [SAVED_YES];
      const saved = Promise.withResolvers<void>();
      standing.allow.mockReturnValue(saved.promise);
      ask(OWNER_ACCESS, {
        ...OPEN,
        change: { ...CHANGE, acceptsAlways: true },
      });

      press("Always resolve");
      await act(async () => {
        saved.resolve();
        await saved.promise;
      });
      const [{ clientActionId }] = decisions();

      await act(async () => {
        if (settledOutcome !== null) {
          settleOnStream(settlement({ outcome: settledOutcome }));
        }
        ackDecision(clientActionId, ackStatus, ackCode);
        await Promise.resolve();
      });

      expect(standing.askAgain).not.toHaveBeenCalled();
    },
  );

  it("saves once for two quick presses of Always", async () => {
    ask(OWNER_ACCESS, OPEN);
    const always = screen.getByRole("button", { name: "Always resolve" });

    await act(async () => {
      always.click();
      always.click();
      await Promise.resolve();
    });

    expect(standing.allow).toHaveBeenCalledOnce();
    expect(decisions()).toHaveLength(1);
  });

  it("sends nothing and gives the buttons back when Always cannot be saved", async () => {
    const saved = Promise.withResolvers<void>();
    standing.allow.mockReturnValue(saved.promise);
    ask(OWNER_ACCESS, OPEN);
    press("Always resolve");

    await act(async () => {
      saved.reject(new Error("offline"));
      await saved.promise.catch(() => undefined);
    });

    expect(screen.getByRole("alert").textContent).toBe("Couldn't save");
    expect(decisions()).toEqual([]);
    expect(labels()).toEqual(["No", "Always resolve", "Yes"]);
    expect(buttons().some(isHeld)).toBe(false);
  });

  it("holds all three after the request settles until the change's line arrives", () => {
    const view = ask(OWNER_ACCESS, OPEN);
    press("Yes");
    const allowed = settlement({ outcome: "allowedOnce" });

    seatRequests(session, OWNER_ACCESS, [answered(allowed)]);
    view.rerender(card({ ...OPEN, settlement: allowed }));

    expect(labels()).toEqual(["No", "Always resolve", "Yes"]);
    expect(allHeld()).toBe(true);
    expect(waiting()).toEqual(["Yes"]);
    expect(screen.queryByText("Needs you")).toBeNull();
    expect(headerTime()).toBe(new Date(allowed.at).toISOString());
    expect(rowToOpen()).toBeNull();

    view.rerender(
      card({
        ...OPEN,
        settlement: allowed,
        line: changed("done", "Resolved in Sentry", URL),
      }),
    );

    expect(screen.getByText("Resolved in Sentry")).toBeDefined();
    expect(labels()).toEqual(["Open"]);
    expect(screen.queryByText("Needs you")).toBeNull();
  });

  it("holds all three in a chat opened again between the yes and the line", () => {
    const allowed = settlement({ outcome: "allowedOnce" });
    seatRequests(session, OWNER_ACCESS, [answered(allowed)]);
    render(card({ ...OPEN, settlement: allowed }));

    expect(labels()).toEqual(["No", "Always resolve", "Yes"]);
    expect(allHeld()).toBe(true);
    expect(waiting()).toEqual(["Yes"]);
    expect(
      screen.getByRole("button", { name: /^Yes/ }).getAttribute("aria-busy"),
    ).toBe("true");
  });

  it("shows the spinner on Always when reopened with allowedAlways before standing rows load", () => {
    standing.status = "loading";
    standing.rows = [];
    const allowed = settlement({ outcome: "allowedAlways" });
    seatRequests(session, OWNER_ACCESS, [answered(allowed)]);
    render(card({ ...OPEN, settlement: allowed }));

    expect(labels()).toEqual(["No", "Always resolve", "Yes"]);
    expect(allHeld()).toBe(true);
    expect(waiting()).toEqual(["Always resolve"]);
    expect(
      screen
        .getByRole("button", { name: /^Always resolve/ })
        .getAttribute("aria-busy"),
    ).toBe("true");
  });

  it.each([
    { outcome: "allowedOnce", verdict: "Allowed once" },
    { outcome: "allowedAlways", verdict: "Always allowed" },
    { outcome: "denied", verdict: "Denied" },
  ] as const)(
    "reads $verdict once the request is gone without a line",
    ({ outcome, verdict }) => {
      reopen({ ...OPEN, settlement: settlement({ outcome }) });

      expect(screen.getByText(verdict)).toBeDefined();
      expect(labels()).toEqual([]);
      expect(screen.queryByText("Needs you")).toBeNull();
      expect(rowToOpen()).toBeNull();
    },
  );

  it("offers Ask again beside Always allowed once the request is gone without a line while granted", async () => {
    const removed = Promise.resolve();
    standing.rows = [SAVED_YES];
    standing.askAgain.mockImplementation(() => {
      standing.rows = [];
      return removed;
    });
    const drawing: Drawing = {
      ...OPEN,
      settlement: settlement({ outcome: "allowedAlways" }),
    };
    const view = reopen(drawing);

    expect(screen.getByText("Always allowed")).toBeDefined();
    expect(labels()).toEqual(["Ask again"]);

    press("Ask again");
    await act(async () => {
      await removed;
    });
    view.rerender(card(drawing));

    expect(standing.askAgain).toHaveBeenCalledExactlyOnceWith(KEY);
    expect(labels()).toEqual([]);
  });

  it.each([
    {
      name: "a finished",
      settledAs: "allowedAlways",
      outcome: "done",
      line: "Resolved in Sentry",
      url: URL,
      after: ["Open"],
    },
    {
      name: "an unlinked finished",
      settledAs: "allowedOnce",
      outcome: "done",
      line: "Resolved in Sentry",
      url: null,
      after: [],
    },
    {
      name: "a declined",
      settledAs: "denied",
      outcome: "declined",
      line: "Not changed",
      url: null,
      after: [],
    },
    {
      name: "a failed",
      settledAs: "allowedOnce",
      outcome: "failed",
      line: "Sentry refused it",
      url: null,
      after: [],
    },
    {
      name: "an unknown",
      settledAs: "allowedOnce",
      outcome: "unknown",
      line: "Sentry didn't answer",
      url: URL,
      after: ["Open"],
    },
  ] as const)(
    "draws what became of $name change from its line",
    ({ settledAs, outcome, line, url, after }) => {
      reopen({
        ...OPEN,
        settlement: settlement({ outcome: settledAs }),
        line: changed(outcome, line, url),
      });

      expect(screen.getByRole("status").textContent).toBe(line);
      expect(labels()).toEqual(after);
      expect(rowToOpen()).toBeNull();
      for (const words of SETTLED_ABSENT_WORDS) {
        expect(document.body.textContent).not.toContain(words);
      }
    },
  );

  it("opens what was changed", () => {
    reopen({
      ...OPEN,
      settlement: settlement({ outcome: "allowedOnce" }),
      line: changed("done", "Resolved in Sentry", URL),
    });

    press("Open");

    expect(openLink).toHaveBeenCalledExactlyOnceWith(
      URL,
      "service",
      expect.anything(),
    );
  });

  it("offers Ask again instead of Open while the bot may do it without asking", () => {
    standing.rows = [SAVED_YES];
    reopen({
      ...OPEN,
      settlement: settlement({ outcome: "allowedOnce" }),
      line: ANSWERED_ALWAYS,
    });

    expect(labels()).toEqual(["Ask again"]);
    press("Ask again");

    expect(standing.askAgain).toHaveBeenCalledExactlyOnceWith(KEY);
  });

  it.each([
    {
      outcome: "failed",
      line: "Sentry refused it",
      url: null,
      afterTakeBack: [],
    },
    {
      outcome: "unknown",
      line: "Sentry didn't answer",
      url: URL,
      afterTakeBack: ["Open"],
    },
  ] as const)(
    "offers Ask again on a $outcome line from Always, then leaves $afterTakeBack",
    async ({ outcome, line, url, afterTakeBack }) => {
      const removed = Promise.resolve();
      standing.rows = [SAVED_YES];
      standing.askAgain.mockImplementation(() => {
        standing.rows = [];
        return removed;
      });
      const drawing: Drawing = {
        ...OPEN,
        settlement: settlement({ outcome: "allowedAlways" }),
        line: {
          kind: "changed",
          provider: "sentry",
          outcome,
          line,
          url,
          always: "resolve",
        },
      };
      const view = reopen(drawing);

      expect(screen.getByRole("status").textContent).toBe(line);
      expect(labels()).toEqual(["Ask again"]);

      press("Ask again");
      await act(async () => {
        await removed;
      });
      view.rerender(card(drawing));

      expect(standing.askAgain).toHaveBeenCalledExactlyOnceWith(KEY);
      expect(labels()).toEqual(afterTakeBack);
    },
  );

  it.each([
    {
      outcome: "failed",
      line: "Sentry refused it",
      settledAs: "allowedOnce",
      after: ["Ask again"],
    },
    {
      outcome: "declined",
      line: "Not changed",
      settledAs: "denied",
      after: [],
    },
  ] as const)(
    "keeps Ask again on a $outcome line with no always in the window that saved Always, unless declined",
    async ({ outcome, line, settledAs, after }) => {
      const saved = Promise.withResolvers<void>();
      standing.allow.mockImplementation(() => {
        standing.rows = [SAVED_YES];
        return saved.promise;
      });
      const view = ask(OWNER_ACCESS, OPEN);

      press("Always resolve");
      await act(async () => {
        saved.resolve();
        await saved.promise;
      });
      const [{ clientActionId, decision }] = decisions();
      expect(decision).toBe("allowOnce");

      await act(async () => {
        ackDecision(clientActionId, "accepted", null);
        await Promise.resolve();
      });
      seatRequests(session, OWNER_ACCESS, []);
      view.rerender(
        card({
          ...OPEN,
          settlement: settlement({ outcome: settledAs }),
          line: changed(outcome, line, null),
        }),
      );

      expect(labels()).toEqual(after);
    },
  );

  it("keeps Open when the saved yes is for another service", () => {
    standing.rows = [
      { ...KEY, provider: "linear", label: "Resolve", allowedBy: null },
    ];
    reopen({
      ...OPEN,
      settlement: settlement({ outcome: "allowedOnce" }),
      line: ANSWERED_ALWAYS,
    });

    expect(labels()).toEqual(["Open"]);
  });

  it.each([
    {
      outcome: "done",
      line: "Resolved in Sentry",
      url: URL,
      after: ["Open"],
    },
    {
      outcome: "failed",
      line: "Sentry refused it",
      url: null,
      after: [],
    },
    {
      outcome: "unknown",
      line: "Sentry didn't answer",
      url: URL,
      after: ["Open"],
    },
  ] as const)(
    "shows no Ask again on a $outcome line from a plain Yes, whatever the bot may do now",
    ({ outcome, line, url, after }) => {
      standing.rows = [SAVED_YES];
      reopen({
        ...OPEN,
        settlement: settlement({ outcome: "allowedOnce" }),
        line: changed(outcome, line, url),
      });

      expect(labels()).toEqual(after);
    },
  );

  it("goes back to Open once the saved yes is gone", () => {
    reopen({
      ...OPEN,
      settlement: settlement({ outcome: "allowedOnce" }),
      line: ANSWERED_ALWAYS,
    });

    expect(labels()).toEqual(["Open"]);
  });

  it("holds Ask again while it is sent, and takes another press after a failure", async () => {
    const removed = Promise.withResolvers<void>();
    standing.askAgain.mockReturnValueOnce(removed.promise);
    standing.rows = [SAVED_YES];
    const drawing: Drawing = {
      ...OPEN,
      settlement: settlement({ outcome: "allowedOnce" }),
      line: ANSWERED_ALWAYS,
    };
    const view = reopen(drawing);
    press("Ask again");
    standing.pending = true;
    view.rerender(card(drawing));
    const button = screen.getByRole("button", { name: /^Ask again/ });

    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.getAttribute("aria-busy")).toBe("true");
    fireEvent.click(button);
    expect(standing.askAgain).toHaveBeenCalledOnce();

    standing.pending = false;
    await act(async () => {
      removed.reject(new Error("offline"));
      await removed.promise.catch(() => undefined);
    });
    view.rerender(card(drawing));

    expect(screen.getByRole("alert").textContent).toBe("Couldn't save");
    expect(button.getAttribute("aria-disabled")).toBe("false");
    press("Ask again");
    expect(standing.askAgain).toHaveBeenCalledTimes(2);
  });

  it("drops Couldn't save together with Ask again", async () => {
    standing.askAgain.mockRejectedValueOnce(new Error("offline"));
    standing.rows = [SAVED_YES];
    const drawing: Drawing = {
      ...OPEN,
      settlement: settlement({ outcome: "allowedOnce" }),
      line: ANSWERED_ALWAYS,
    };
    const view = reopen(drawing);
    await act(async () => {
      press("Ask again");
      await Promise.resolve();
    });
    expect(screen.getByRole("alert").textContent).toBe("Couldn't save");

    standing.rows = [];
    view.rerender(card(drawing));

    expect(labels()).toEqual(["Open"]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("reads Taken back for a withdrawn question without a line", () => {
    reopen({ ...OPEN, settlement: settlement({ outcome: "withdrawn" }) });

    expect(screen.getByText("Taken back")).toBeDefined();
    expect(labels()).toEqual([]);
    expect(screen.queryByText("Needs you")).toBeNull();
    expect(rowToOpen()).toBeNull();
  });

  it.each([
    {
      why: "the server offers none",
      over: { ...OPEN, change: { ...CHANGE, always: null } },
      status: "ready",
    },
    {
      why: "the server keeps no such list",
      over: OPEN,
      status: "unsupported",
    },
    {
      why: "the person may not edit the bot",
      over: { ...OPEN, canEdit: false },
      status: "ready",
    },
  ] as const)("leaves Always out when $why", ({ over, status }) => {
    standing.status = status;
    ask(OWNER_ACCESS, over);

    expect(labels()).toEqual(["No", "Yes"]);
  });

  it("keeps the place of an Always that turns out not to be offered", () => {
    standing.status = "unsupported";
    ask(OWNER_ACCESS, OPEN);

    expect(
      Array.from(document.querySelectorAll("button"))
        .filter((button) => button.textContent !== "")
        .map((button) => [
          button.textContent,
          button.classList.contains("invisible"),
        ]),
    ).toEqual([
      ["No", false],
      ["Always resolve", true],
      ["Yes", false],
    ]);
  });

  it("tells someone who may not answer who can", () => {
    ask(VIEWER_ACCESS, OPEN);

    expect(screen.getByText("Only Priya can answer this.")).toBeDefined();
    expect(labels()).toEqual([]);
  });
});
