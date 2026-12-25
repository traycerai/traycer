import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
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
import type {
  ConnectorStandingAction,
  ConnectorStandingRow,
} from "@traycer/protocol/environment/connector-bot-settings";
import type { ChatRequestSettlement } from "@traycer/protocol/persistence/epic/content-blocks";
import type {
  ChatRequestChange,
  ConnectorLine,
} from "@traycer/protocol/persistence/epic/outside-conversation";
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
  allow: Mock<BotStanding["allow"]>;
  askAgain: Mock<BotStanding["askAgain"]>;
}>(() => ({
  status: "ready",
  rows: [],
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
    pending: () => false,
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
  "Needs you",
];

let session: RequestSession;

beforeEach(() => {
  session = openRequestSession(true);
  mockSession.handle = session.handle;
  standing.status = "ready";
  standing.rows = [];
  standing.allow.mockReset().mockResolvedValue(undefined);
  standing.askAgain.mockReset().mockResolvedValue(undefined);
  openLink.mockClear();
});

afterEach(() => {
  cleanup();
  session.handle.dispose();
  mockSession.handle = null;
});

interface Drawing {
  readonly change: ChatRequestChange;
  readonly settlement: ChatRequestSettlement | null;
  readonly line: ConnectorLine | undefined;
  readonly canEdit: boolean;
}

const OPEN: Drawing = {
  change: CHANGE,
  settlement: null,
  line: undefined,
  canEdit: true,
};

function card(drawing: Drawing): ReactNode {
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
                toolName: "bash",
                description: "Apply the migration",
                inputSummary: "psql -f 0042.sql",
                inputDetail: null,
                decision: null,
                request: stamp,
                connectorLine: drawing.line,
              },
            }}
            stamp={stamp}
            forChild={null}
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

function allHeld(): boolean {
  return buttons().every((button) => button.hasAttribute("disabled"));
}

function decisions() {
  return session.sent.filter((frame) => frame.kind === "requestDecide");
}

describe("the question before a change", () => {
  it("asks in the server's words with No, Always and Yes, and nothing of the ordinary card", () => {
    ask(OWNER_ACCESS, OPEN);

    expect(screen.getByRole("region", { name: CHANGE.question })).toBeDefined();
    expect(screen.getByText(CHANGE.subject)).toBeDefined();
    expect(labels()).toEqual(["No", "Always resolve", "Yes"]);
    for (const words of ORDINARY_CARD_WORDS) {
      expect(document.body.textContent).not.toContain(words);
    }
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

    await act(async () => {
      saved.resolve();
      await saved.promise;
    });

    expect(decisions()).toEqual([
      expect.objectContaining({ decision: "allowOnce" }),
    ]);
    expect(allHeld()).toBe(true);
  });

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
    expect(buttons().some((button) => button.hasAttribute("disabled"))).toBe(
      false,
    );
  });

  it("holds all three after the request settles until the change's line arrives", () => {
    const view = ask(OWNER_ACCESS, OPEN);
    press("Yes");
    const allowed = settlement({ outcome: "allowedOnce" });

    seatRequests(session, OWNER_ACCESS, []);
    view.rerender(card({ ...OPEN, settlement: allowed }));

    expect(labels()).toEqual(["No", "Always resolve", "Yes"]);
    expect(allHeld()).toBe(true);
    expect(waiting()).toEqual(["Yes"]);

    view.rerender(
      card({
        ...OPEN,
        settlement: allowed,
        line: changed("done", "Resolved in Sentry", URL),
      }),
    );

    expect(screen.getByText("Resolved in Sentry")).toBeDefined();
    expect(labels()).toEqual(["Open"]);
  });

  it("holds all three in a chat opened again between the yes and the line", () => {
    reopen({ ...OPEN, settlement: settlement({ outcome: "allowedOnce" }) });

    expect(labels()).toEqual(["No", "Always resolve", "Yes"]);
    expect(allHeld()).toBe(true);
    expect(waiting()).toEqual(["Yes"]);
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
      for (const words of ORDINARY_CARD_WORDS) {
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
      "markdown",
      expect.anything(),
    );
  });

  it("offers Ask again instead of Open while the bot may do it without asking", () => {
    standing.rows = [{ ...KEY, label: "Resolve issues", allowedBy: null }];
    reopen({
      ...OPEN,
      settlement: settlement({ outcome: "allowedOnce" }),
      line: changed("done", "Resolved in Sentry", URL),
    });

    expect(labels()).toEqual(["Ask again"]);
    press("Ask again");

    expect(standing.askAgain).toHaveBeenCalledExactlyOnceWith(KEY);
  });

  it("keeps Open when the saved yes is for another service", () => {
    standing.rows = [
      { ...KEY, provider: "linear", label: "Resolve", allowedBy: null },
    ];
    reopen({
      ...OPEN,
      settlement: settlement({ outcome: "allowedOnce" }),
      line: changed("done", "Resolved in Sentry", URL),
    });

    expect(labels()).toEqual(["Open"]);
  });

  it("reads Taken back for a withdrawn question without a line", () => {
    reopen({ ...OPEN, settlement: settlement({ outcome: "withdrawn" }) });

    expect(screen.getByText("Taken back")).toBeDefined();
    expect(labels()).toEqual([]);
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

  it("tells someone who may not answer who can", () => {
    ask(VIEWER_ACCESS, OPEN);

    expect(screen.getByText("Only Priya can answer this.")).toBeDefined();
    expect(labels()).toEqual([]);
  });
});
