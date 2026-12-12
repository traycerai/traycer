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
import type { ChatRequestStamp } from "@traycer/protocol/persistence/epic/content-blocks";
import { ChatAttachmentScopeContext } from "@/components/chat/chat-attachment-scope-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";
import { updateRequestDraft } from "@/components/chat/segments/use-request-session";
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

let session: RequestSession;

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  session = openRequestSession(true);
  mockSession.handle = session.handle;
});

afterEach(() => {
  cleanup();
  session.handle.dispose();
  mockSession.handle = null;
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
  it("preselects and tags the agent's pick, and keeps the label while its answer is sent", () => {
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
      "true",
    );
    expect(screen.getAllByText("Agent's pick")).toHaveLength(1);

    fireEvent.click(press("US dollars"));
    fireEvent.click(press("Send answer"));

    expect(session.sent).toContainEqual(
      expect.objectContaining({
        kind: "requestAnswer",
        requestId: request.id,
        answers: [
          { fieldId: "currency", value: { optionIds: ["usd"], text: null } },
        ],
      }),
    );
    expect(
      screen
        .getByRole("button", { name: /^Send answer/ })
        .hasAttribute("disabled"),
    ).toBe(true);
  });

  it("draws the agent's pick for a text field on its own line under the input", () => {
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
    const pick = screen.getByText("Agent's pick: Apollo");

    expect(pick.parentElement?.contains(input)).toBe(true);
    expect(input.contains(pick)).toBe(false);
    expect(
      input.compareDocumentPosition(pick) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("offers no Skip, and sends once something is chosen", () => {
    const stopped = questionInput("Account", [
      choiceField("account", { label: "Account", pick: null }),
    ]);
    const request = inputRequest("open-stopped", stopped, {});
    seatRequests(session, OWNER_ACCESS, [request]);
    render(
      withScope(
        <RequestQuestionCard
          askedAt={null}
          stamp={stampOf(request.id, stopped, null)}
        />,
      ),
    );

    const shell = screen.getByRole("region", {
      name: "Question from the agent",
    });
    expect(within(shell).getByText("Needs you")).toBeDefined();
    expect(within(shell).getByText("Question")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Skip" })).toBeNull();
    expect(press("Send answer").hasAttribute("disabled")).toBe(true);

    fireEvent.click(press("Option B"));
    expect(press("Send answer").hasAttribute("disabled")).toBe(false);
  });

  it("answers short fields on one page and pages the rest", () => {
    const shortFields = questionInput("Import", [
      choiceField("batch", { label: "Batch" }),
      choiceField("stop", { label: "Stop" }),
    ]);
    const longFields = questionInput("Deploy", [
      choiceField("env", {
        label: "Environment",
        options: [
          plainOption("1", "Dev"),
          plainOption("2", "Staging"),
          plainOption("3", "Prod"),
        ],
      }),
      choiceField("region", { label: "Region" }),
    ]);
    const one = inputRequest("open-short", shortFields, {});
    const two = inputRequest("open-long", longFields, {});
    seatRequests(session, OWNER_ACCESS, [one, two]);

    const { unmount } = render(
      withScope(
        <RequestQuestionCard
          askedAt={null}
          stamp={stampOf(one.id, shortFields, null)}
        />,
      ),
    );
    expect(screen.getAllByRole("button", { name: "Option A" })).toHaveLength(2);
    expect(press("Send answers")).toBeDefined();
    unmount();

    render(
      withScope(
        <RequestQuestionCard
          askedAt={null}
          stamp={stampOf(two.id, longFields, null)}
        />,
      ),
    );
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
    fireEvent.click(within(open).getByRole("button", { name: "Send answer" }));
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
    expect(screen.getByText("For late work")).toBeDefined();
    expect(screen.queryByText(/\[Home\]/)).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Side rail details" }),
    ).toBeNull();

    fireEvent.click(press("Top bar details"));
    expect(screen.getByText(/\[Home\] \[Docs\] \[Pricing\]/)).toBeDefined();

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
    [
      "skipped",
      settlement({ outcome: "skipped" }),
      "Skipped",
      "Currency Original currency",
    ],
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
      { name: "Original currencyAgent's pick", pressed: "false" },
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
    ["owner", "You skipped it. The agent kept its pick."],
    ["member", "A teammate skipped it. The agent kept its pick."],
    ["host", "Nobody answered, so the agent kept its pick."],
  ] as const)(
    "says who skipped a question settled by %s, shows the pick the agent kept and marks Skipped",
    (by, sentence) => {
      seatRequests(session, OWNER_ACCESS, []);
      render(
        withScope(
          <RequestQuestionCard
            askedAt={null}
            stamp={stampOf(
              "opened",
              CURRENCY,
              settlement({ outcome: "skipped", by }),
            )}
          />,
        ),
      );
      fireEvent.click(screen.getByRole("button", { expanded: false }));

      expect(screen.getByText(sentence)).toBeDefined();
      expect(frozenOptions()).toEqual([
        { name: "Original currencyAgent's pick", pressed: "true" },
        { name: "US dollars", pressed: "false" },
      ]);
      expect(
        screen
          .getByRole("button", { name: "Skipped" })
          .querySelector(".lucide-check"),
      ).not.toBeNull();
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

  it("keeps an answer the agent has not received yet in plain view", () => {
    const request = inputRequest("undelivered", CURRENCY, {
      settlement: answeredUsd,
    });
    seatRequests(session, OWNER_ACCESS, [request]);
    session.handle.store.setState({ runStatus: "running" });
    render(
      withScope(
        <RequestQuestionCard
          askedAt={null}
          stamp={stampOf(request.id, CURRENCY, answeredUsd)}
        />,
      ),
    );

    const line = screen.getByText(
      "The agent gets this when it finishes its current step.",
    );
    expect(line).toBeDefined();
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
    fireEvent.click(press("Send answer"));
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

  it("tells the person their draft was not sent when a teammate settled first", () => {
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
      settlement({ by: "member", answers: [] }),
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
        "A teammate answered this a moment ago. Your answer was not sent.",
      ),
    ).toBeDefined();
  });
});

const TYPED_NAME = questionInput("Name", [
  choiceField("name", {
    label: "Project name",
    type: "text",
    options: [],
    pick: { optionIds: [], text: "Apollo" },
  }),
]);

const OTHER_PICKED = questionInput("Currency", [
  choiceField("currency", {
    label: "Currency",
    pick: { optionIds: [], text: "Swiss francs" },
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
  it("mounts no editor for a text field or a picked Other until it is activated, and still shows the agent's typed pick", () => {
    const { unmount } = renderCard("static-text", TYPED_NAME, "open");
    expect(liveEditor()).toBeNull();
    expect(
      screen.getByRole("textbox", { name: "Project name" }).textContent,
    ).toBe("Apollo");
    unmount();

    renderCard("static-other", OTHER_PICKED, "open");
    expect(liveEditor()).toBeNull();
    expect(
      screen.getByRole("textbox", { name: "Other answer" }).textContent,
    ).toBe("Swiss francs");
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
    const stopped = questionInput("Account", [
      choiceField("account", { label: "Account", pick: null }),
    ]);
    renderCard("pick-other", stopped, "open");
    expect(liveEditor()).toBeNull();

    fireEvent.click(press("Other"));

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
