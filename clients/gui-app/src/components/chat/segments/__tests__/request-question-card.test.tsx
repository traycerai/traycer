import { markedLine } from "@/components/chat/__tests__/marked-line-matcher";
import {
  act,
  cleanup,
  fireEvent,
  render,
  type RenderResult,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { Editor } from "@tiptap/core";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type {
  ChatRequestSettlement,
  ChatRequestStamp,
} from "@traycer/protocol/persistence/epic/content-blocks";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { ChatAttachmentScopeContext } from "@/components/chat/chat-attachment-scope-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";
import {
  requestAnswerMessageId,
  updateRequestDraft,
} from "@/components/chat/segments/use-request-session";
import {
  choiceField,
  inputRequest,
  OWNER_ACCESS,
  openRequestSession,
  plainOption,
  questionInput,
  REQUEST_IDS,
  seatRequests,
  settlement,
  stampOf,
  VIEWER_ACCESS,
  type RequestSession,
} from "@/stores/chats/__tests__/request-test-support";

const NOW = 1_700_000_000_000;

const mockSession = vi.hoisted<{ handle: ChatSessionStoreHandle | null }>(
  () => ({ handle: null }),
);

vi.mock("@/lib/registries/chat-session-registry", () => ({
  useExistingChatSessionHandle: () => mockSession.handle,
}));
vi.mock("@/hooks/epics/use-collaborator-display-name", () => ({
  useCollaboratorDisplayName: () => "Priya",
}));
// The live answer editor reads the tile's host; there is none here to list
// mentions from.
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));
vi.mock("@/components/epic-canvas/hooks/use-tab-host-id", () => ({
  useTabHostId: () => "host-a",
}));
vi.mock("@/components/chat/composer/picker/use-mention-items", async () => ({
  ...(await vi.importActual<
    typeof import("@/components/chat/composer/picker/use-mention-items")
  >("@/components/chat/composer/picker/use-mention-items")),
  useMentionItems: () => undefined,
}));

import { RequestQuestionCard } from "@/components/chat/segments/request-question-card";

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

function withScope(children: ReactNode): ReactNode {
  return (
    <TooltipProvider>
      <ChatAttachmentScopeContext.Provider value={SCOPE}>
        {children}
      </ChatAttachmentScopeContext.Provider>
    </TooltipProvider>
  );
}

/** On a team's computer every member settles as the owner. */
const BY_MIA = {
  by: "owner",
  byName: "Mia Chen",
  byUserId: "user-mia",
} as const;

let session: RequestSession;

beforeEach(() => {
  useAuthStore.setState({
    profile: {
      userId: REQUEST_IDS.userId,
      userName: "Priya",
      email: "priya@example.com",
    },
  });
  vi.useFakeTimers({ now: NOW });
  session = openRequestSession(true);
  mockSession.handle = session.handle;
});

afterEach(() => {
  cleanup();
  session.handle.dispose();
  mockSession.handle = null;
  useAuthStore.setState({ profile: null });
  vi.useRealTimers();
});

const CURRENCY = questionInput("Currency", [
  choiceField("currency", {
    label: "Currency",
    pick: { optionIds: ["orig"], text: null },
    options: [
      plainOption("orig", "Original currency"),
      plainOption("usd", "US dollars"),
    ],
  }),
]);

/** Each option of an opened frozen question, with whether it is pressed. */
function frozenOptions(): ReadonlyArray<{
  name: string;
  pressed: string | null;
}> {
  return screen.getAllByRole("listitem").map((item) => ({
    name: item.textContent,
    pressed: item.querySelector("button")?.getAttribute("aria-pressed") ?? null,
  }));
}

function press(name: string): HTMLElement {
  return screen.getByRole("button", { name });
}

describe("RequestQuestionCard open", () => {
  it("sends a short two-choice answer directly, with descriptions and its recommendation but no Skip or previews", () => {
    const compact = questionInput("Choose a region", [
      choiceField("region", {
        label: "Region",
        allowsCustomAnswer: false,
        pick: { optionIds: ["west"], text: null },
        options: [
          {
            id: "west",
            label: "West",
            description: "Oregon and nearby states",
            preview: null,
          },
          {
            id: "east",
            label: "East",
            description: "Virginia and nearby states",
            preview: null,
          },
        ],
      }),
    ]);
    const request = inputRequest("compact-region", compact, {});
    seatRequests(session, OWNER_ACCESS, [request]);
    render(
      withScope(
        <RequestQuestionCard
          askedAt={null}
          stamp={stampOf(request.id, compact, null)}
        />,
      ),
    );

    expect(press("West").getAttribute("aria-pressed")).toBeNull();
    expect(press("West").getAttribute("aria-description")).toBe(
      "Oregon and nearby states. Recommended",
    );
    expect(screen.queryByRole("button", { name: "Skip" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Send answer" })).toBeNull();
    expect(screen.queryByText(/Preview/i)).toBeNull();

    fireEvent.click(press("East"));
    expect(session.sent).toContainEqual(
      expect.objectContaining({
        kind: "requestAnswer",
        requestId: request.id,
        answers: [
          { fieldId: "region", value: { optionIds: ["east"], text: null } },
        ],
      }),
    );
  });

  it("offers Other only when allowed and opens the typed answer path when picked", () => {
    const custom = questionInput("Project name", [
      choiceField("name", {
        label: "Project name",
        allowsCustomAnswer: true,
        options: [plainOption("apollo", "Apollo"), plainOption("zeus", "Zeus")],
        pick: null,
      }),
    ]);
    renderCard("custom-choice-other", custom, "open");
    expect(liveEditor()).toBeNull();

    fireEvent.click(press("Other…"));

    expect(document.activeElement).toBe(theLiveEditor().dom);
    act(() => {
      theLiveEditor().editor.commands.setContent(
        paragraphOf({ type: "text", text: "Zeus" }),
      );
    });
    fireEvent.click(press("Send answer"));
    expect(answersSent()).toEqual([
      [{ fieldId: "name", value: { optionIds: [], text: "Zeus" } }],
    ]);
  });

  it("keeps an Other draft through a pending direct choice and a refused send", () => {
    const custom = questionInput("Currency", [
      choiceField("currency", {
        label: "Currency",
        allowsCustomAnswer: true,
        options: [
          plainOption("eur", "Euros"),
          plainOption("usd", "US dollars"),
        ],
        pick: null,
      }),
    ]);
    const { requestId } = renderCard("other-then-choice", custom, "open");

    fireEvent.click(press("Other…"));
    act(() => {
      theLiveEditor().editor.commands.setContent(
        paragraphOf({ type: "text", text: "Euros" }),
      );
    });
    fireEvent.click(press("US dollars"));

    const usd = press("US dollars");
    expect(usd.getAttribute("aria-busy")).toBe("true");
    expect(screen.queryByRole("textbox", { name: "Other answer" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Send answer" })).toBeNull();
    const [answer] = session.sent.filter(
      (frame) => frame.kind === "requestAnswer",
    );
    expect(answer).toMatchObject({
      kind: "requestAnswer",
      requestId,
      answers: [
        { fieldId: "currency", value: { optionIds: ["usd"], text: null } },
      ],
    });

    act(() => {
      session.callbacks().onActionAck({
        kind: "actionAck",
        hasBinaryPayload: false,
        ...REQUEST_IDS,
        clientActionId: answer.clientActionId,
        action: "requestAnswer",
        status: "rejected",
        reason: null,
        code: null,
        backgroundStopTaskIds: [],
        token: null,
      });
    });

    const otherAnswer = screen.getByRole("textbox", { name: "Other answer" });
    expect(otherAnswer.textContent).toContain("Euros");
    expect(press("US dollars").getAttribute("aria-busy")).toBeNull();
  });

  it("tags the recommended option without choosing it, and keeps the label while its answer is sent", () => {
    const request = inputRequest("open-pick", CURRENCY, {});
    seatRequests(session, OWNER_ACCESS, [request]);
    render(
      withScope(
        <RequestQuestionCard
          askedAt={null}
          stamp={stampOf(request.id, CURRENCY, null)}
        />,
      ),
    );

    expect(press("Original currency").getAttribute("aria-pressed")).toBeNull();
    expect(press("Original currency").getAttribute("aria-description")).toBe(
      "Recommended",
    );
    expect(screen.queryByRole("button", { name: "Send answer" })).toBeNull();

    fireEvent.click(press("US dollars"));

    expect(session.sent).toContainEqual(
      expect.objectContaining({
        kind: "requestAnswer",
        requestId: request.id,
        answers: [
          { fieldId: "currency", value: { optionIds: ["usd"], text: null } },
        ],
      }),
    );
  });

  it("draws the recommended answer for a text field on its own line under the input", () => {
    const typed = questionInput("Name", [
      choiceField("name", {
        label: "Project name",
        type: "text",
        options: [],
        pick: { optionIds: [], text: "Apollo" },
      }),
    ]);
    const request = inputRequest("open-text-pick", typed, {});
    seatRequests(session, OWNER_ACCESS, [request]);
    render(
      withScope(
        <RequestQuestionCard
          askedAt={null}
          stamp={stampOf(request.id, typed, null)}
        />,
      ),
    );

    const input = screen.getByRole("textbox", { name: "Project name" });
    const recommended = screen.getByText(markedLine("Recommended: Apollo"));

    expect(recommended.parentElement?.contains(input)).toBe(true);
    expect(input.contains(recommended)).toBe(false);
    expect(
      input.compareDocumentPosition(recommended) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("offers Skip and no Send for a field with no recommendation, and Skip sends no answers", () => {
    const bare = questionInput("Region", [
      choiceField("region", {
        label: "Region",
        pick: null,
        allowsCustomAnswer: false,
        options: [
          plainOption("northwest", "Northwest territories and nearby areas"),
          plainOption("south", "Southern states and territories"),
          plainOption("international", "Outside the United States"),
        ],
      }),
    ]);
    const request = inputRequest("open-bare", bare, {});
    seatRequests(session, OWNER_ACCESS, [request]);
    render(
      withScope(
        <RequestQuestionCard
          askedAt={null}
          stamp={stampOf(request.id, bare, null)}
        />,
      ),
    );

    expect(screen.queryByText("Recommended")).toBeNull();
    expect(press("Send answer").hasAttribute("disabled")).toBe(true);

    fireEvent.click(press("Skip"));

    expect(session.sent).toContainEqual(
      expect.objectContaining({
        kind: "requestAnswer",
        requestId: request.id,
        answers: null,
      }),
    );
  });

  it("shows a typed recommendation on a choice field", () => {
    const typed = questionInput("Region", [
      choiceField("region", {
        label: "Region",
        pick: { optionIds: [], text: "eu-west" },
      }),
    ]);
    const request = inputRequest("open-choice-typed", typed, {});
    seatRequests(session, OWNER_ACCESS, [request]);
    render(
      withScope(
        <RequestQuestionCard
          askedAt={null}
          stamp={stampOf(request.id, typed, null)}
        />,
      ),
    );

    expect(screen.getByText(markedLine("Recommended: eu-west"))).toBeTruthy();
  });

  it("describes the recommended option by its badge, and the others by nothing", () => {
    const request = inputRequest("open-described", CURRENCY, {});
    seatRequests(session, OWNER_ACCESS, [request]);
    render(
      withScope(
        <RequestQuestionCard
          askedAt={null}
          stamp={stampOf(request.id, CURRENCY, null)}
        />,
      ),
    );

    expect(press("Original currency").getAttribute("aria-description")).toBe(
      "Recommended",
    );
    expect(
      screen.getByRole("button", { name: "Original currency" }),
    ).toBeTruthy();
    expect(press("US dollars").getAttribute("aria-description")).toBeNull();
  });

  it("shows one question at a time when a card has several", () => {
    const fields = questionInput("Import", [
      choiceField("batch", { label: "Batch" }),
      choiceField("stop", { label: "Stop" }),
    ]);
    const request = inputRequest("open-paged", fields, {});
    seatRequests(session, OWNER_ACCESS, [request]);

    render(
      withScope(
        <RequestQuestionCard
          askedAt={null}
          stamp={stampOf(request.id, fields, null)}
        />,
      ),
    );
    expect(screen.getAllByRole("button", { name: "Option A" })).toHaveLength(1);
    expect(screen.getByText("1 of 2")).toBeDefined();
    expect(press("Skip all")).toBeDefined();
    fireEvent.click(press("Next"));
    expect(screen.getByText("2 of 2")).toBeDefined();
    expect(press("Send answers")).toBeDefined();
  });

  it("lets a viewer answer a question opened to members and not an owner-only one", () => {
    const owner = inputRequest("open-owner-only", CURRENCY, {
      responders: "owner",
    });
    const members = inputRequest("open-members", CURRENCY, {
      responders: "members",
    });
    seatRequests(session, VIEWER_ACCESS, [owner, members]);
    render(
      withScope(
        <>
          <RequestQuestionCard
            askedAt={null}
            stamp={stampOf(owner.id, CURRENCY, null)}
          />
          <RequestQuestionCard
            askedAt={null}
            stamp={stampOf(members.id, CURRENCY, null)}
          />
        </>,
      ),
    );

    const [ownerOnly, open] = screen.getAllByRole("region", {
      name: "Question from the agent",
    });
    expect(
      within(ownerOnly).getByText("Only Priya can answer this."),
    ).toBeDefined();
    expect(
      within(ownerOnly)
        .getByRole("button", { name: "US dollars" })
        .hasAttribute("disabled"),
    ).toBe(true);

    fireEvent.click(within(open).getByRole("button", { name: "US dollars" }));
    expect(
      session.sent.filter((frame) => frame.kind === "requestAnswer"),
    ).toEqual([expect.objectContaining({ requestId: members.id })]);
  });
});

/** Two questions on one card, with details, option descriptions and a preview. */
const LAYOUT = questionInput("Layout", [
  choiceField("nav", {
    label: "Navigation",
    details: "Where the **main links** live.",
    pick: { optionIds: ["top"], text: null },
    options: [
      {
        id: "top",
        label: "Top bar",
        description: "Links across the top",
        preview: "```text\n[Home] [Docs] [Pricing]\n```",
      },
      plainOption("side", "Side rail"),
    ],
  }),
  choiceField("theme", {
    label: "Theme",
    pick: { optionIds: ["light"], text: null },
    options: [
      { ...plainOption("dark", "Dark"), description: "For late work" },
      plainOption("light", "Light"),
    ],
  }),
]);

describe("RequestQuestionCard option details", () => {
  it("shows each field's details and each option's description, and opens a preview inline", () => {
    const request = inputRequest("rich-open", LAYOUT, {});
    seatRequests(session, OWNER_ACCESS, [request]);
    render(
      withScope(
        <RequestQuestionCard
          askedAt={null}
          stamp={stampOf(request.id, LAYOUT, null)}
        />,
      ),
    );

    expect(screen.getByText("main links")).toBeDefined();
    expect(press("Top bar").getAttribute("aria-describedby")).not.toBeNull();
    expect(screen.getByText("Links across the top")).toBeDefined();
    expect(screen.queryByText(/\[Home\]/)).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Side rail details" }),
    ).toBeNull();

    fireEvent.click(press("Top bar details"));
    expect(screen.getByText(/\[Home\] \[Docs\] \[Pricing\]/)).toBeDefined();

    fireEvent.click(press("Top bar"));
    fireEvent.click(press("Next"));
    expect(screen.getByText("For late work")).toBeDefined();
    fireEvent.click(press("Dark"));
    fireEvent.click(press("Send answers"));
    expect(session.sent).toContainEqual(
      expect.objectContaining({
        kind: "requestAnswer",
        answers: [
          { fieldId: "nav", value: { optionIds: ["top"], text: null } },
          { fieldId: "theme", value: { optionIds: ["dark"], text: null } },
        ],
      }),
    );
  });
});

describe("RequestQuestionCard settled", () => {
  const answeredUsd = settlement({
    outcome: "answered",
    by: "owner",
    answers: [
      { fieldId: "currency", value: { optionIds: ["usd"], text: null } },
    ],
  });

  it.each([
    ["answered", answeredUsd, "You answered", "Currency US dollars"],
    ["skipped", settlement({ outcome: "skipped" }), "Skipped", "Currency"],
    [
      "answeredInChat",
      settlement({ outcome: "answeredInChat" }),
      "Answered in chat",
      "Currency",
    ],
    [
      "withdrawn",
      settlement({ outcome: "withdrawn", by: "agent" }),
      "Taken back",
      "Currency",
    ],
  ] as const)(
    "draws a %s question as a closed bubble with its verdict, question and answer",
    (_outcome, settled, verdict, subject) => {
      seatRequests(session, OWNER_ACCESS, []);
      render(
        withScope(
          <RequestQuestionCard
            askedAt={null}
            stamp={stampOf("folded", CURRENCY, settled)}
          />,
        ),
      );

      expect(document.querySelector("[data-request-line]")).toBeNull();
      expect(document.querySelector("section[data-settled]")).not.toBeNull();
      const line = screen.getByRole("button", { expanded: false });
      expect(within(line).getByText(verdict)).toBeDefined();
      expect(line.textContent).toContain(subject);
    },
  );

  it.each([
    [
      "the owner answered under a name",
      { ...answeredUsd, byName: "Mia Chen" },
      "Answered",
      " · answered by Mia Chen",
    ],
    ["the owner answered under no name", answeredUsd, "You answered", ""],
    [
      "was skipped under a name",
      settlement({ outcome: "skipped", byName: "Mia Chen" }),
      "Skipped",
      "",
    ],
  ] as const)(
    "names on the closed line of a bot's conversation who answered: a question %s",
    (_case, settled, verdict, named) => {
      seatRequests(session, OWNER_ACCESS, []);
      render(
        withScope(
          <CourierSkinContext value>
            <RequestQuestionCard
              askedAt={null}
              stamp={stampOf("named", CURRENCY, settled)}
            />
          </CourierSkinContext>,
        ),
      );

      const line = screen.getByRole("button", { expanded: false });
      expect(within(line).getByText(verdict)).toBeDefined();
      expect(/ · answered by \D+/.exec(line.textContent)?.[0] ?? "").toBe(
        named,
      );
    },
  );

  it("opens to the frozen card: every option disabled with the answer pressed, 'Answer sent' marked, who gave it, and no way to change it", () => {
    render(
      withScope(
        <RequestQuestionCard
          askedAt={null}
          stamp={stampOf("opened", CURRENCY, answeredUsd)}
        />,
      ),
    );

    const toggle = screen.getByRole("button", { expanded: false });
    fireEvent.click(toggle);

    expect(frozenOptions()).toEqual([
      { name: "Original currencyRecommended", pressed: "false" },
      { name: "US dollars", pressed: "true" },
    ]);
    const sent = screen.getByRole("button", { name: "Answer sent" });
    expect(sent.querySelector(".lucide-check")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Skip" })).toBeDefined();
    expect(screen.getByText("Decided by")).toBeDefined();
    expect(
      screen
        .getAllByRole("button")
        .filter((button) => button !== toggle)
        .every((button) => button.hasAttribute("disabled")),
    ).toBe(true);

    fireEvent.click(screen.getByRole("button", { expanded: true }));
    expect(screen.getByRole("button", { expanded: false })).toBeDefined();
  });

  it.each([
    ["the owner", { by: "owner" }, "You skipped it."],
    ["a member", { by: "member" }, "A teammate skipped it."],
    ["a colleague it names", BY_MIA, "Mia Chen skipped it."],
    [
      "the viewer, whom it names",
      { ...BY_MIA, byUserId: REQUEST_IDS.userId },
      "You skipped it.",
    ],
  ] as const)(
    "says who skipped a question settled by %s, shows nothing chosen and marks Skipped",
    (_case, settledBy, sentence) => {
      seatRequests(session, OWNER_ACCESS, []);
      render(
        withScope(
          <RequestQuestionCard
            askedAt={null}
            stamp={stampOf(
              "opened",
              CURRENCY,
              settlement({ outcome: "skipped", ...settledBy }),
            )}
          />,
        ),
      );
      fireEvent.click(screen.getByRole("button", { expanded: false }));

      expect(screen.getByText(sentence)).toBeDefined();
      expect(frozenOptions()).toEqual([
        { name: "Original currencyRecommended", pressed: "false" },
        { name: "US dollars", pressed: "false" },
      ]);
      expect(
        screen
          .getByRole("button", { name: "Skipped" })
          .querySelector(".lucide-check"),
      ).not.toBeNull();
    },
  );

  it.each([
    ["the owner, by role", { by: "owner" }, "Priya skipped it."],
    [
      "the owner, by role and id",
      { by: "owner", byUserId: REQUEST_IDS.userId },
      "Priya skipped it.",
    ],
    [
      "the reader, by role and id",
      { by: "member", byUserId: "user-dana" },
      "You skipped it.",
    ],
  ] as const)(
    "names %s to a member reading another person's chat",
    (_case, settledBy, sentence) => {
      useAuthStore.setState({
        profile: {
          userId: "user-dana",
          userName: "Dana",
          email: "dana@example.com",
        },
      });
      seatRequests(session, VIEWER_ACCESS, []);
      render(
        withScope(
          <RequestQuestionCard
            askedAt={null}
            stamp={stampOf(
              "opened",
              CURRENCY,
              settlement({ outcome: "skipped", ...settledBy }),
            )}
          />,
        ),
      );
      fireEvent.click(screen.getByRole("button", { expanded: false }));

      expect(screen.getByText(/skipped it\.$/).textContent).toBe(sentence);
    },
  );

  it.each<[string, ChatRequestSettlement["answers"], string, string]>([
    [
      "the answer the agent recorded",
      [{ fieldId: "currency", value: { optionIds: ["usd"], text: null } }],
      "true",
      "Currency US dollars",
    ],
    ["no recorded answer", [], "false", "Currency"],
  ])(
    "shows %s on a question answered in chat, still labelled as answered in chat",
    (_label, answers, usdPressed, subject) => {
      render(
        withScope(
          <RequestQuestionCard
            askedAt={null}
            stamp={stampOf(
              "opened",
              CURRENCY,
              settlement({ outcome: "answeredInChat", by: "agent", answers }),
            )}
          />,
        ),
      );
      const toggle = screen.getByRole("button", { expanded: false });
      expect(within(toggle).getByText("Answered in chat")).toBeDefined();
      expect(toggle.textContent).toContain(subject);
      fireEvent.click(toggle);

      expect(frozenOptions()[1]).toEqual({
        name: "US dollars",
        pressed: usdPressed,
      });
    },
  );

  it("shows no Decided by fact for a question answered in chat", () => {
    render(
      withScope(
        <RequestQuestionCard
          askedAt={null}
          stamp={stampOf(
            "opened",
            CURRENCY,
            settlement({ outcome: "answeredInChat" }),
          )}
        />,
      ),
    );
    fireEvent.click(screen.getByRole("button", { expanded: false }));

    expect(screen.queryByText("Decided by")).toBeNull();
  });

  describe("an answer the agent has not received", () => {
    const showQueued = (
      id: string,
      access: typeof OWNER_ACCESS | typeof VIEWER_ACCESS,
    ) => {
      const request = inputRequest(id, CURRENCY, { settlement: answeredUsd });
      seatRequests(session, access, [request]);
      session.handle.store.setState({ runStatus: "running" });
      render(
        withScope(
          <RequestQuestionCard
            askedAt={null}
            stamp={stampOf(id, CURRENCY, answeredUsd)}
          />,
        ),
      );
      return screen.getByRole("button", {
        expanded: false,
        name: /^Answer queued\s*US dollars$/,
      });
    };

    it("keeps timing and the owner's interrupt inside the expandable answer", () => {
      const toggle = showQueued("queued-owner", OWNER_ACCESS);
      const timing = screen.getByText(
        "Your answer will be sent after this step.",
      );
      expect(timing.closest("[inert]")).not.toBeNull();
      expect(
        screen.getByText("Interrupt now").closest("[inert]"),
      ).not.toBeNull();
      expect(screen.queryByText("Answer sent")).toBeNull();

      fireEvent.click(toggle);
      expect(timing.closest("[inert]")).toBeNull();
      fireEvent.click(press("Interrupt now"));
      expect(
        session.sent.filter((frame) => frame.kind === "requestInterruptNow"),
      ).toEqual([expect.objectContaining({ requestId: "queued-owner" })]);
    });

    it("does not call a colleague's answer the viewer's", () => {
      const settled = { ...answeredUsd, ...BY_MIA };
      seatRequests(session, OWNER_ACCESS, [
        inputRequest("queued-other", CURRENCY, { settlement: settled }),
      ]);
      session.handle.store.setState({ runStatus: "running" });
      render(
        withScope(
          <RequestQuestionCard
            askedAt={null}
            stamp={stampOf("queued-other", CURRENCY, settled)}
          />,
        ),
      );

      expect(
        screen.getByText(
          "The agent gets this when it finishes its current step.",
        ),
      ).toBeDefined();
      expect(screen.queryByText(/Your answer/)).toBeNull();
    });

    it("offers a viewer no interrupt", () => {
      fireEvent.click(showQueued("queued-viewer", VIEWER_ACCESS));
      expect(
        screen.queryByRole("button", { name: "Interrupt now" }),
      ).toBeNull();
    });

    it("updates the same row when the answer reaches the transcript", () => {
      const id = "queued-delivered";
      const toggle = showQueued(id, OWNER_ACCESS);
      act(() => {
        session.callbacks().onRequestFrame({
          kind: "requestClosed",
          hasBinaryPayload: false,
          ...REQUEST_IDS,
          requestId: id,
        });
        session.handle.store.setState({
          messages: [
            {
              role: "user",
              messageId: requestAnswerMessageId(id),
              sender: { type: "user", userId: REQUEST_IDS.userId },
              message: {
                kind: "user",
                content: paragraphOf({ type: "text", text: "US dollars" }),
                browserAnnotations: [],
              },
              timestamp: NOW,
              sessionAnchor: null,
            },
          ],
        });
      });
      expect(
        screen.getByRole("button", { name: /^Delivered\s*US dollars$/ }),
      ).toBe(toggle);
      expect(screen.queryByText("Interrupt now")).toBeNull();
    });
  });

  it("stays answered when the request closes before its settled row is read", () => {
    const request = inputRequest("closed-first", CURRENCY, {});
    seatRequests(session, OWNER_ACCESS, [request]);
    render(
      withScope(
        <RequestQuestionCard
          askedAt={null}
          stamp={stampOf(request.id, CURRENCY, null)}
        />,
      ),
    );
    act(() => {
      session.callbacks().onRequestFrame({
        kind: "requestChanged",
        hasBinaryPayload: false,
        ...REQUEST_IDS,
        request: {
          ...request,
          settlement: settlement({
            answers: [
              {
                fieldId: "currency",
                value: { optionIds: ["usd"], text: null },
              },
            ],
          }),
        },
      });
      session.callbacks().onRequestFrame({
        kind: "requestClosed",
        hasBinaryPayload: false,
        ...REQUEST_IDS,
        requestId: request.id,
      });
    });
    expect(screen.queryByText("Needs you")).toBeNull();
    expect(
      screen.getByRole("button", { expanded: false, name: /US dollars/ }),
    ).toBeDefined();
  });

  it("stays answered when only a snapshot carried the settlement before the request closed", () => {
    const request = {
      ...inputRequest("snapshot-settled", CURRENCY, {}),
      settlement: settlement({
        answers: [
          { fieldId: "currency", value: { optionIds: ["usd"], text: null } },
        ],
      }),
    };
    seatRequests(session, OWNER_ACCESS, [request]);
    render(
      withScope(
        <RequestQuestionCard
          askedAt={null}
          stamp={stampOf(request.id, CURRENCY, null)}
        />,
      ),
    );
    act(() => {
      session.callbacks().onRequestFrame({
        kind: "requestClosed",
        hasBinaryPayload: false,
        ...REQUEST_IDS,
        requestId: request.id,
      });
    });
    expect(screen.queryByText("Needs you")).toBeNull();
    expect(
      screen.getByRole("button", { expanded: false, name: /US dollars/ }),
    ).toBeDefined();
  });

  it("counts an answer the host refused as not sent", () => {
    const request = inputRequest("refused", CURRENCY, {
      responders: "members",
    });
    seatRequests(session, OWNER_ACCESS, [request]);
    const { rerender } = render(
      withScope(
        <RequestQuestionCard
          askedAt={null}
          stamp={stampOf(request.id, CURRENCY, null)}
        />,
      ),
    );
    fireEvent.click(press("US dollars"));
    const [answer] = session.sent.filter(
      (frame) => frame.kind === "requestAnswer",
    );
    act(() => {
      session.callbacks().onActionAck({
        kind: "actionAck",
        hasBinaryPayload: false,
        ...REQUEST_IDS,
        clientActionId: answer.clientActionId,
        action: "requestAnswer",
        status: "rejected",
        reason: null,
        code: null,
        backgroundStopTaskIds: [],
        token: null,
      });
    });

    session.callbacks().onRequestFrame({
      kind: "requestClosed",
      hasBinaryPayload: false,
      ...REQUEST_IDS,
      requestId: request.id,
    });
    rerender(
      withScope(
        <RequestQuestionCard
          askedAt={null}
          stamp={stampOf(
            request.id,
            CURRENCY,
            settlement({ by: "member", answers: [] }),
          )}
        />,
      ),
    );

    expect(
      screen.getByText(
        "A teammate answered this a moment ago. Your answer was not sent.",
      ),
    ).toBeDefined();
  });

  it.each([
    ["a teammate", { by: "member" }, "A teammate"],
    ["a colleague it names", BY_MIA, "Mia Chen"],
  ] as const)(
    "tells the person their draft was not sent when %s settled first",
    (_case, settledBy, who) => {
      const nonCompact = questionInput("Currency", [
        choiceField("currency", {
          label: "Currency",
          pick: { optionIds: ["orig"], text: null },
          allowsCustomAnswer: false,
          options: [
            plainOption("orig", "Original currency for the selected region"),
            plainOption("usd", "US dollars for the selected region"),
            plainOption("eur", "Euros for the selected region"),
          ],
        }),
      ]);
      const request = inputRequest("preempted", nonCompact, {
        responders: "members",
      });
      seatRequests(session, OWNER_ACCESS, [request]);
      const { rerender } = render(
        withScope(
          <RequestQuestionCard
            askedAt={null}
            stamp={stampOf(request.id, nonCompact, null)}
          />,
        ),
      );
      fireEvent.click(press("US dollars for the selected region"));

      const byTeammate: ChatRequestStamp = stampOf(
        request.id,
        nonCompact,
        settlement({ ...settledBy, answers: [] }),
      );
      session.callbacks().onRequestFrame({
        kind: "requestClosed",
        hasBinaryPayload: false,
        ...REQUEST_IDS,
        requestId: request.id,
      });
      rerender(
        withScope(<RequestQuestionCard askedAt={null} stamp={byTeammate} />),
      );

      expect(
        screen.getByText(
          `${who} answered this a moment ago. Your answer was not sent.`,
        ),
      ).toBeDefined();
    },
  );
});

const TYPED_NAME = questionInput("Name", [
  choiceField("name", {
    label: "Project name",
    type: "text",
    options: [],
    pick: { optionIds: [], text: "Apollo" },
  }),
]);

const liveEditor = (): HTMLElement | null =>
  document.querySelector<HTMLElement>("[data-composer-editor]");

function theLiveEditor(): { dom: HTMLElement; editor: Editor } {
  const dom = liveEditor();
  if (dom === null) throw new Error("no live editor");
  const editor: unknown = Reflect.get(dom, "editor");
  if (!(editor instanceof Editor)) throw new Error("no tiptap editor on dom");
  return { dom, editor };
}

function renderCard(
  id: string,
  input: typeof TYPED_NAME,
  stamp: "open" | "settled",
): RenderResult & { requestId: string } {
  const request = inputRequest(id, input, {});
  seatRequests(session, OWNER_ACCESS, [request]);
  const shown =
    stamp === "open"
      ? stampOf(request.id, input, null)
      : stampOf(request.id, input, settlement({ outcome: "skipped" }));
  return {
    ...render(withScope(<RequestQuestionCard askedAt={null} stamp={shown} />)),
    requestId: request.id,
  };
}

function paragraphOf(...content: JsonContent[]): JsonContent {
  return { type: "doc", content: [{ type: "paragraph", content }] };
}

const answersSent = () =>
  session.sent
    .filter((frame) => frame.kind === "requestAnswer")
    .map((frame) => frame.answers);

describe("RequestQuestionCard typed answers", () => {
  it("mounts no editor for a text field until it is activated, and leaves the recommended answer out of it", () => {
    renderCard("static-text", TYPED_NAME, "open");
    expect(liveEditor()).toBeNull();
    expect(
      screen.getByRole("textbox", { name: "Project name" }).textContent,
    ).not.toContain("Apollo");
  });

  it("shows an empty text field as a focusable box that names where to type, and opens the editor on focus", () => {
    renderCard("empty-text", TYPED_NAME, "open");
    const box = screen.getByRole("textbox", { name: "Project name" });

    expect(box.tabIndex).toBe(0);
    expect(within(box).getByText("Type your answer…")).toBeTruthy();

    fireEvent.focus(box);

    expect(document.activeElement).toBe(theLiveEditor().dom);
  });

  it("goes live and focused on focus, takes typing, sends on Enter, and ignores Enter while Send is off", () => {
    renderCard("live-text", TYPED_NAME, "open");
    fireEvent.focus(screen.getByRole("textbox", { name: "Project name" }));

    const { dom, editor } = theLiveEditor();
    expect(document.activeElement).toBe(dom);

    act(() => {
      editor.commands.setContent(paragraphOf({ type: "text", text: "Zeus" }));
    });
    fireEvent.keyDown(dom, { key: "Enter" });
    expect(answersSent()).toEqual([
      [{ fieldId: "name", value: { optionIds: [], text: "Zeus" } }],
    ]);

    // Sent: the card's primary button is off, so Enter does nothing more.
    fireEvent.keyDown(dom, { key: "Enter" });
    expect(answersSent()).toHaveLength(1);
  });

  it("mounts the Other editor live and focused the moment Other is picked", () => {
    const account = questionInput("Account", [
      choiceField("account", { label: "Account" }),
    ]);
    renderCard("pick-other", account, "open");
    expect(liveEditor()).toBeNull();

    fireEvent.click(press("Other…"));

    expect(document.activeElement).toBe(theLiveEditor().dom);
  });

  it("keeps a typed draft across the card unmounting: back static with the text, and Send carries it", () => {
    const first = renderCard("survives", TYPED_NAME, "open");
    fireEvent.focus(screen.getByRole("textbox", { name: "Project name" }));
    act(() => {
      theLiveEditor().editor.commands.setContent(
        paragraphOf({ type: "text", text: "Zeus" }),
      );
    });
    first.unmount();

    render(
      withScope(
        <RequestQuestionCard
          askedAt={null}
          stamp={stampOf(first.requestId, TYPED_NAME, null)}
        />,
      ),
    );

    expect(liveEditor()).toBeNull();
    expect(
      screen.getByRole("textbox", { name: "Project name" }).textContent,
    ).toBe("Zeus");
    fireEvent.click(press("Send answer"));
    expect(answersSent()).toEqual([
      [{ fieldId: "name", value: { optionIds: [], text: "Zeus" } }],
    ]);
  });

  it("draws a mention as a chip in the static view and sends it as @path", () => {
    const { requestId } = renderCard("mention", TYPED_NAME, "open");
    const mention = {
      type: "mention",
      attrs: {
        contextType: "file",
        id: "/repo/src/app.ts",
        path: "/repo/src/app.ts",
        pathKind: "file",
        relPath: "src/app.ts",
        absolutePath: "/repo/src/app.ts",
        workspacePath: "/repo",
        label: "app.ts",
        description: "src/app.ts",
      },
    };
    act(() => {
      updateRequestDraft(requestId, (current) => ({
        ...current,
        fields: {
          ...current.fields,
          name: {
            optionIds: [],
            otherSelected: false,
            content: paragraphOf({ type: "text", text: "see " }, mention),
            text: "see @/repo/src/app.ts",
          },
        },
      }));
    });

    const box = screen.getByRole("textbox", { name: "Project name" });
    expect(liveEditor()).toBeNull();
    expect(
      box.querySelector('[data-composer-chip="mention"]')?.textContent,
    ).toContain("app.ts");
    fireEvent.click(press("Send answer"));
    expect(answersSent()).toEqual([
      [
        {
          fieldId: "name",
          value: { optionIds: [], text: "see @/repo/src/app.ts" },
        },
      ],
    ]);
  });

  it("takes an image attachment back out of the doc and does not count it as an answer", () => {
    renderCard("image", TYPED_NAME, "open");
    fireEvent.focus(screen.getByRole("textbox", { name: "Project name" }));
    const { editor } = theLiveEditor();

    act(() => {
      editor.commands.setContent({
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "x" }] },
          { type: "imageAttachment", attrs: {} },
        ],
      });
    });

    expect(JSON.stringify(editor.getJSON())).not.toContain("imageAttachment");
  });

  it("never mounts an editor on a settled card, even when its box is focused", () => {
    renderCard("settled-text", TYPED_NAME, "settled");
    fireEvent.click(screen.getByRole("button", { expanded: false }));

    fireEvent.focus(screen.getByRole("textbox", { name: "Project name" }));

    expect(liveEditor()).toBeNull();
  });

  it("sends Enter in a paged card's typed answer to the next page, not to Send", () => {
    const paged = questionInput("Deploy", [
      choiceField("name", {
        label: "Project name",
        type: "text",
        options: [],
        pick: { optionIds: [], text: "Apollo" },
      }),
      choiceField("region", {
        label: "Region",
        options: [
          plainOption("1", "Dev"),
          plainOption("2", "Staging"),
          plainOption("3", "Prod"),
        ],
      }),
    ]);
    renderCard("paged", paged, "open");
    fireEvent.focus(screen.getByRole("textbox", { name: "Project name" }));

    fireEvent.keyDown(theLiveEditor().dom, { key: "Enter" });

    expect(screen.getByText("2 of 2")).toBeDefined();
    expect(answersSent()).toEqual([]);
  });
});
