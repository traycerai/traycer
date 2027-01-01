import {
  hasUnsentRequestAnswer,
  useRequestDraftStore,
} from "@/stores/composer/request-drafts";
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
import { useRef, type ReactNode } from "react";
import { QuoteArea } from "@/components/chat/quote/quote-area";
import { NATIVE_QUOTE_REQUEST_EVENT } from "@/components/chat/quote/use-native-quote-request";
import {
  selectForQuote,
  selectToQuote,
} from "@/components/chat/quote/__tests__/quote-gesture";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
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
  useRequestDraftStore.setState({ drafts: {} });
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

function expectDots2Frames(control: HTMLElement | null): void {
  if (control === null) throw new Error("the sending control has no frame");
  expect(control.textContent).toContain("⣾");
  expect(control.textContent).not.toContain("⠋");
}

describe("RequestQuestionCard open", () => {
  it.each(["choice", "multiChoice"] as const)(
    'shows the row "Something else…" on a %s question, and the field "Type your answer…" once it is picked',
    (type) => {
      const input = questionInput("Colors", [
        choiceField("colors", { label: "Colors", type }),
      ]);
      renderCard(`typed-row-${type}`, input, "open");

      expect(screen.getByText("Something else…")).toBeTruthy();
      expect(screen.queryByText("Other")).toBeNull();
      expect(screen.queryByText("Type your answer")).toBeNull();

      fireEvent.click(press("Something else"));
      expect(
        screen
          .getByRole("textbox", { name: "Type your answer" })
          .querySelector("[data-placeholder]")
          ?.getAttribute("data-placeholder"),
      ).toBe("Type your answer…");
    },
  );

  it("tags the recommended option without choosing it and keeps the send arrow out until the typed-answer row is picked", () => {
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

    expect(press("Original currency").getAttribute("aria-pressed")).toBe(
      "false",
    );
    expect(screen.getAllByText("Recommended")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Send answer" })).toBeNull();

    fireEvent.click(press("US dollars"));
    finishHighlight();

    expect(session.sent).toContainEqual(
      expect.objectContaining({
        kind: "requestAnswer",
        requestId: request.id,
        answers: [
          { fieldId: "currency", value: { optionIds: ["usd"], text: null } },
        ],
      }),
    );
    expect(screen.queryByRole("button", { name: "Send answer" })).toBeNull();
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

  it("offers Skip without a send arrow before the typed-answer row is picked, and Skip sends no answers", () => {
    const bare = questionInput("Region", [
      choiceField("region", { label: "Region", pick: null }),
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
    expect(screen.queryByRole("button", { name: "Send answer" })).toBeNull();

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

    expect(
      press("Original currency").getAttribute("aria-describedby"),
    ).not.toBeNull();
    expect(
      screen.getByRole("button", {
        name: "Original currency",
        description: "Recommended",
      }),
    ).toBeTruthy();
    expect(press("US dollars").getAttribute("aria-describedby")).toBeNull();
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
    expect(screen.getByText("Answered 0/2")).toBeDefined();
    expect(press("Skip all")).toBeDefined();
    fireEvent.click(press("Option A"));
    finishHighlight();
    expect(screen.getByText("Answered 1/2")).toBeDefined();
    expect(screen.getByText("2 of 2")).toBeDefined();
    expect(press("Send answers")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Send answer" })).toBeNull();
  });

  it("lets a viewer answer a question opened to members and not an owner-only one", () => {
    const owner = inputRequest("open-owner-only", TYPED_NAME, {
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
            stamp={stampOf(owner.id, TYPED_NAME, null)}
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
      within(ownerOnly).queryByRole("button", { name: "Send answer" }),
    ).toBeNull();
    expect(
      within(ownerOnly)
        .getByRole("textbox", { name: "Project name" })
        .getAttribute("aria-disabled"),
    ).toBe("true");

    fireEvent.click(within(open).getByRole("button", { name: "US dollars" }));
    finishHighlight();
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
    finishHighlight();
    expect(screen.getByText("For late work")).toBeDefined();
    fireEvent.click(press("Dark"));
    finishHighlight();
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

  it("shows a question left out in the settled summary and when opened", () => {
    const fields = questionInput("Deploy", [
      choiceField("region", { label: "Region" }),
      choiceField("theme", { label: "Theme" }),
    ]);
    const partial = settlement({
      outcome: "answered",
      answers: [{ fieldId: "region", value: { optionIds: ["a"], text: null } }],
    });
    render(
      withScope(
        <RequestQuestionCard
          askedAt={null}
          stamp={stampOf("partial-settled", fields, partial)}
        />,
      ),
    );

    const closed = screen.getByRole("button", { expanded: false });
    expect(closed.textContent).toContain("Option A");
    expect(closed.textContent).toContain("Not answered");
    fireEvent.click(closed);
    fireEvent.click(press("Next question"));
    expect(screen.getByText("Not answered")).toBeDefined();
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
      " · by Mia Chen",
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
      expect(/ · (?:answered )?by \D+/.exec(line.textContent)?.[0] ?? "").toBe(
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
      expect(
        screen.getByRole("button", { expanded: false }).textContent,
      ).toContain("answered by Mia Chen");
      expect(
        screen
          .getByRole("button", { expanded: false })
          .querySelector("svg")
          ?.classList.contains("lucide-clock"),
      ).toBe(true);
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
        screen.getByRole("button", { name: /^Answered\s*US dollars$/ }),
      ).toBe(toggle);
      expect(toggle.textContent).not.toContain("Delivered");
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
    finishHighlight();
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
      const request = inputRequest("preempted", CURRENCY, {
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

      const byTeammate: ChatRequestStamp = stampOf(
        request.id,
        CURRENCY,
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

  it("sends a typed answer from the arrow inside its field", () => {
    renderCard("text-arrow", TYPED_NAME, "open");
    const field = screen.getByRole("textbox", { name: "Project name" });
    const send = press("Send answer");

    expect(screen.queryByText(/^Answered \d+\/\d+$/)).toBeNull();
    expect(send.hasAttribute("disabled")).toBe(true);
    expect(send.closest("[role=presentation]")?.contains(field)).toBe(true);

    fireEvent.focus(field);
    act(() => {
      theLiveEditor().editor.commands.setContent(
        paragraphOf({ type: "text", text: "Zeus" }),
      );
    });
    expect(send.hasAttribute("disabled")).toBe(false);

    const editor = theLiveEditor().dom;
    const focus = vi.spyOn(editor, "focus");
    expect(fireEvent.mouseDown(send)).toBe(false);
    expect(document.activeElement).toBe(editor);
    expect(focus).not.toHaveBeenCalled();
    fireEvent.click(send);
    expect(answersSent()).toEqual([
      [{ fieldId: "name", value: { optionIds: [], text: "Zeus" } }],
    ]);
    expect(send.getAttribute("aria-busy")).toBe("true");
    expectDots2Frames(send);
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

  it("mounts the typed-answer editor live and focused the moment its row is picked", () => {
    const account = questionInput("Account", [
      choiceField("account", { label: "Account" }),
    ]);
    renderCard("pick-other", account, "open");
    expect(liveEditor()).toBeNull();

    fireEvent.click(press("Something else"));

    expect(document.activeElement).toBe(theLiveEditor().dom);
    act(() => {
      theLiveEditor().editor.commands.setContent(
        paragraphOf({ type: "text", text: "A different account" }),
      );
    });
    expect(hasUnsentRequestAnswer(SCOPE)).toBe(true);
    expect(hasUnsentRequestAnswer({ ...SCOPE, epicId: "another-task" })).toBe(
      false,
    );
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

  it("keeps a sent answer's mention a chip on the closed line and in the opened card", () => {
    render(
      withScope(
        <RequestQuestionCard
          askedAt={null}
          stamp={stampOf(
            "mention-settled",
            TYPED_NAME,
            settlement({
              answers: [
                {
                  fieldId: "name",
                  value: {
                    optionIds: [],
                    text: "use @git:branch:feat/chips, not @src/app.ts",
                  },
                },
              ],
            }),
          )}
        />,
      ),
    );

    const chipsIn = (root: HTMLElement) =>
      [...root.querySelectorAll('[data-composer-chip="mention"]')].map(
        (chip) => chip.textContent,
      );
    const chips = [
      expect.stringContaining("feat/chips"),
      expect.stringContaining("app.ts"),
    ];
    const closed = screen.getByRole("button", { expanded: false });
    expect(chipsIn(closed)).toEqual(chips);
    fireEvent.click(closed);
    expect(
      chipsIn(screen.getByRole("textbox", { name: "Project name" })),
    ).toEqual(chips);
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
        type: "text",
        options: [],
        pick: { optionIds: [], text: "Dev" },
      }),
    ]);
    renderCard("paged", paged, "open");
    fireEvent.focus(screen.getByRole("textbox", { name: "Project name" }));

    fireEvent.keyDown(theLiveEditor().dom, { key: "Enter" });

    expect(screen.getByText("2 of 2")).toBeDefined();
    expect(screen.getByRole("textbox", { name: "Region" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "Send answer" })).toBeNull();
    expect(press("Send answers")).toBeDefined();
    expect(answersSent()).toEqual([]);
  });
});
function rejectAnswer(): void {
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
}

function finishHighlight(): void {
  act(() => {
    vi.advanceTimersByTime(150);
  });
}

describe("Answering a numbered question", () => {
  it("ignores the second click on Send answers after Next turns the page", () => {
    renderCard("double-next-send", LAYOUT, "open");
    fireEvent.click(press("Next"));
    const send = press("Send answers");
    fireEvent.click(send, { detail: 2 });
    expect(answersSent()).toEqual([]);

    fireEvent.click(send, { detail: 1 });
    expect(answersSent()).toEqual([[]]);
  });

  it("accepts a keyboard Send answers activation with click detail zero", () => {
    renderCard("keyboard-send", LAYOUT, "open");
    fireEvent.click(press("Next"));
    fireEvent.click(press("Send answers"), { detail: 0 });

    expect(answersSent()).toEqual([[]]);
  });

  it("ignores a second click on the last single-choice question after a pick", () => {
    const fields = questionInput("Deploy", [
      choiceField("first", { label: "First" }),
      choiceField("second", { label: "Second" }),
    ]);
    renderCard("double-pick", fields, "open");
    fireEvent.click(press("Option A"), { detail: 1 });
    finishHighlight();
    expect(screen.getByText("2 of 2")).toBeDefined();

    fireEvent.click(press("Option A"), { detail: 2 });
    finishHighlight();
    expect(answersSent()).toEqual([]);

    fireEvent.click(press("Option A"), { detail: 1 });
    finishHighlight();
    expect(answersSent()).toEqual([
      [
        { fieldId: "first", value: { optionIds: ["a"], text: null } },
        { fieldId: "second", value: { optionIds: ["a"], text: null } },
      ],
    ]);
  });

  it("keeps two clicks on multi-choice options as independent toggles", () => {
    const fields = questionInput("Colors", [
      choiceField("colors", { label: "Colors", type: "multiChoice" }),
    ]);
    renderCard("multi-detail", fields, "open");
    fireEvent.click(press("Option A"), { detail: 1 });
    fireEvent.click(press("Option B"), { detail: 2 });

    expect(press("Option A").getAttribute("aria-pressed")).toBe("true");
    expect(press("Option B").getAttribute("aria-pressed")).toBe("true");
    expect(answersSent()).toEqual([]);
  });

  it("protects a picked answer across unmount only until the one-click send", () => {
    const card = renderCard("delete-after-pick", CURRENCY, "open");
    fireEvent.click(press("US dollars"));
    card.unmount();
    expect(hasUnsentRequestAnswer(SCOPE)).toBe(true);
    finishHighlight();
    expect(answersSent()).toHaveLength(1);
    expect(hasUnsentRequestAnswer(SCOPE)).toBe(false);
  });

  it("protects a refused one-click answer before its recycled row mounts again", () => {
    const card = renderCard("retry-offscreen", CURRENCY, "open");
    fireEvent.click(press("US dollars"));
    card.unmount();
    finishHighlight();
    expect(hasUnsentRequestAnswer(SCOPE)).toBe(false);
    rejectAnswer();
    expect(hasUnsentRequestAnswer(SCOPE)).toBe(true);
  });

  it("highlights before sending once and ignores another pick until the reply", () => {
    renderCard("one-press", CURRENCY, "open");
    const first = press("Original currency");
    fireEvent.click(first);
    expect(first.getAttribute("aria-pressed")).toBe("true");
    expect(answersSent()).toEqual([]);
    fireEvent.click(press("US dollars"));
    finishHighlight();
    expect(first.getAttribute("aria-busy")).toBe("true");
    expectDots2Frames(first.parentElement);
    fireEvent.click(press("US dollars"));
    finishHighlight();
    expect(answersSent()).toEqual([
      [{ fieldId: "currency", value: { optionIds: ["orig"], text: null } }],
    ]);
  });

  it("sends the picked answer on the last page with an earlier question left out", () => {
    renderCard("missed", LAYOUT, "open");
    fireEvent.click(press("Next"));
    fireEvent.click(press("Dark"));
    finishHighlight();
    expect(answersSent()).toEqual([
      [{ fieldId: "theme", value: { optionIds: ["dark"], text: null } }],
    ]);
    expect(hasUnsentRequestAnswer(SCOPE)).toBe(false);
  });

  it("sends an empty answer list when every question is left out", () => {
    renderCard("all-empty", LAYOUT, "open");

    fireEvent.click(press("Next"));
    fireEvent.click(press("Send answers"));

    expect(answersSent()).toEqual([[]]);
    expectDots2Frames(press("Send answers"));
  });

  it("shows only the nine single-digit shortcuts, even with ten options and a typed-answer row", () => {
    const options = Array.from({ length: 10 }, (_, index) =>
      plainOption(String(index), "Item " + String(index + 1)),
    );
    renderCard(
      "ten-choices",
      questionInput(null, [choiceField("size", { options, pick: null })]),
      "open",
    );
    expect(press("Item 9").getAttribute("aria-keyshortcuts")).toBe("9");
    expect(press("Item 10").hasAttribute("aria-keyshortcuts")).toBe(false);
    expect(press("Something else").hasAttribute("aria-keyshortcuts")).toBe(
      false,
    );
    expect(screen.queryByText("10")).toBeNull();
    expect(screen.queryByText("11")).toBeNull();
    fireEvent.click(press("Item 10"));
    finishHighlight();
    expect(answersSent()).toEqual([
      [{ fieldId: "size", value: { optionIds: ["9"], text: null } }],
    ]);
  });

  it("keeps multi-choice picks for the send button", () => {
    renderCard(
      "many",
      questionInput(null, [choiceField("colors", { type: "multiChoice" })]),
      "open",
    );
    expect(press("Option A").getAttribute("aria-keyshortcuts")).toBe("1");
    fireEvent.click(press("Option A"));
    fireEvent.click(press("Option B"));
    fireEvent.click(press("Something else"));
    act(() => {
      theLiveEditor().editor.commands.setContent(
        paragraphOf({ type: "text", text: "Custom color" }),
      );
    });
    finishHighlight();
    expect(press("Send answer").closest("[role=presentation]")).toBeNull();
    expect(press("Send answer")).toBeDefined();
    expect(answersSent()).toEqual([]);
    fireEvent.click(press("Send answer"));
    expect(answersSent()).toEqual([
      [
        {
          fieldId: "colors",
          value: { optionIds: ["a", "b"], text: "Custom color" },
        },
      ],
    ]);
  });

  it("retains the typed-answer row and its text after the host refuses the send", () => {
    renderCard("other-retry", CURRENCY, "open");
    expect(screen.queryByRole("button", { name: "Send answer" })).toBeNull();
    expect(press("Something else").getAttribute("aria-keyshortcuts")).toBe("3");
    fireEvent.click(press("Something else"));
    expect(
      screen.getByRole("textbox", { name: "Type your answer" }),
    ).toBeTruthy();
    act(() => {
      theLiveEditor().editor.commands.setContent(
        paragraphOf({ type: "text", text: "Euros" }),
      );
    });
    finishHighlight();
    expect(answersSent()).toEqual([]);
    const send = press("Send answer");
    expect(
      send
        .closest("[role=presentation]")
        ?.contains(screen.getByRole("textbox", { name: "Type your answer" })),
    ).toBe(true);
    fireEvent.click(send);
    rejectAnswer();
    expect(hasUnsentRequestAnswer(SCOPE)).toBe(true);
    expect(
      screen.getByRole("textbox", { name: "Type your answer" }).textContent,
    ).toBe("Euros");
    fireEvent.click(press("Send answer"));
    expect(answersSent()).toHaveLength(2);
    expect(answersSent()[1]).toEqual([
      { fieldId: "currency", value: { optionIds: [], text: "Euros" } },
    ]);
  });
});

describe("a choice belongs to the request even when the transcript recycles its row", () => {
  it("sends once after the row unmounts mid-highlight", () => {
    const card = renderCard("recycle", CURRENCY, "open");
    fireEvent.click(press("US dollars"));
    card.unmount();
    finishHighlight();
    expect(answersSent()).toEqual([
      [{ fieldId: "currency", value: { optionIds: ["usd"], text: null } }],
    ]);
    render(
      withScope(
        <RequestQuestionCard
          askedAt={null}
          stamp={stampOf(card.requestId, CURRENCY, null)}
        />,
      ),
    );
    expect(press("US dollars").getAttribute("aria-busy")).toBe("true");
  });
  it("remembers the next page and the previous answer when remounted", () => {
    const card = renderCard("recycle-page", LAYOUT, "open");
    fireEvent.click(press("Side rail"));
    card.unmount();
    finishHighlight();
    render(
      withScope(
        <RequestQuestionCard
          askedAt={null}
          stamp={stampOf(card.requestId, LAYOUT, null)}
        />,
      ),
    );
    expect(screen.getByText("2 of 2")).toBeDefined();
    fireEvent.click(press("Dark"));
    finishHighlight();
    expect(answersSent()).toEqual([
      [
        { fieldId: "nav", value: { optionIds: ["side"], text: null } },
        { fieldId: "theme", value: { optionIds: ["dark"], text: null } },
      ],
    ]);
  });
  it("does not send after losing permission while the row is gone", () => {
    const card = renderCard("recycle-viewer", CURRENCY, "open");
    fireEvent.click(press("US dollars"));
    card.unmount();
    seatRequests(session, VIEWER_ACCESS, [
      inputRequest(card.requestId, CURRENCY, {}),
    ]);
    finishHighlight();
    expect(answersSent()).toEqual([]);
  });
  it("does not send if another person closes the question while it is off screen", () => {
    const card = renderCard("recycle-closed", CURRENCY, "open");
    fireEvent.click(press("US dollars"));
    card.unmount();
    session.callbacks().onRequestFrame({
      kind: "requestClosed",
      hasBinaryPayload: false,
      ...REQUEST_IDS,
      requestId: card.requestId,
    });
    finishHighlight();
    expect(answersSent()).toEqual([]);
  });
});

function QuotableCard(props: { readonly stamp: ChatRequestStamp }) {
  const containerRef = useRef<HTMLDivElement>(null);
  return (
    <>
      <div ref={containerRef} data-testid="transcript">
        <RequestQuestionCard askedAt={null} stamp={props.stamp} />
      </div>
      <QuoteArea
        epicId={REQUEST_IDS.epicId}
        chatId={REQUEST_IDS.chatId}
        containerRef={containerRef}
        active
        bottomOverlayInsetPx={0}
        onQuoted={() => undefined}
      />
    </>
  );
}

describe("quoting from an open question", () => {
  const TITLE = "Which color wins?";
  const chat = { epicId: REQUEST_IDS.epicId, chatId: REQUEST_IDS.chatId };
  const chatDraft = () =>
    JSON.stringify(readComposerDraftSnapshot(chat).content);

  beforeEach(() => {
    useComposerDraftStore.setState({ drafts: {} });
  });

  afterEach(() => {
    window.getSelection()?.removeAllRanges();
    vi.restoreAllMocks();
  });

  function renderQuotable(id: string, allowsCustomAnswer: boolean): void {
    const input = questionInput(TITLE, [
      choiceField("colors", { label: "Colors", allowsCustomAnswer }),
    ]);
    const request = inputRequest(id, input, {});
    seatRequests(session, OWNER_ACCESS, [request]);
    render(
      withScope(<QuotableCard stamp={stampOf(request.id, input, null)} />),
    );
  }

  function selectTitle(): void {
    selectToQuote(
      screen.getByText(TITLE, { selector: "[data-quotable] p" }),
      screen.getByTestId("transcript"),
    );
  }

  const quotesInAnswer = () =>
    theLiveEditor().dom.querySelectorAll("blockquote");

  it("opens Something else with focus, keeps the answer across quotes and sends nothing", () => {
    renderQuotable("quote-answer", true);

    selectTitle();
    fireEvent.click(press("Quote in answer"));

    expect(document.activeElement).toBe(theLiveEditor().dom);
    expect(quotesInAnswer()).toHaveLength(1);
    act(() => {
      theLiveEditor().editor.commands.insertContent("my own note");
    });

    selectTitle();
    fireEvent.click(press("Quote in answer"));

    expect(quotesInAnswer()).toHaveLength(2);
    expect(theLiveEditor().editor.getText()).toContain("my own note");
    expect(document.activeElement).toBe(theLiveEditor().dom);
    expect(chatDraft()).not.toContain(TITLE);
    expect(answersSent()).toEqual([]);
  });

  it("keeps Quote in answer after Android drops the selection behind its own Quote item", () => {
    renderQuotable("quote-native", true);

    selectForQuote(
      screen.getByText(TITLE, { selector: "[data-quotable] p" }),
      screen.getByTestId("transcript"),
    );
    act(() => {
      window.dispatchEvent(new Event(NATIVE_QUOTE_REQUEST_EVENT));
    });
    // Finishing the action mode collapses the selection.
    act(() => {
      window.getSelection()?.removeAllRanges();
      document.dispatchEvent(new Event("selectionchange"));
    });
    fireEvent.click(press("Quote in answer"));

    expect(quotesInAnswer()).toHaveLength(1);
    expect(quotesInAnswer()[0].textContent).toContain(TITLE);
    expect(answersSent()).toEqual([]);
  });

  it("edits only the chat draft from Quote in chat", () => {
    renderQuotable("quote-chat", true);

    selectTitle();
    fireEvent.click(press("Quote in chat"));

    expect(chatDraft()).toContain(TITLE);
    expect(liveEditor()).toBeNull();
    expect(hasUnsentRequestAnswer(SCOPE)).toBe(false);
    expect(answersSent()).toEqual([]);
  });

  it("offers no answer quote when only the listed choices are allowed", () => {
    renderQuotable("quote-restricted", false);

    selectTitle();

    expect(press("Quote in chat")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Quote in answer" }),
    ).toBeNull();
  });
});
