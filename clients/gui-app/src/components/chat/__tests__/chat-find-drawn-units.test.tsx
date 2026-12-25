import "../../../../__tests__/test-browser-apis";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useEffect, type ReactNode } from "react";
import { findTextMatches } from "@traycer/protocol/common/find-text";
import type { BrowserAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";
import {
  buildChatFindRows,
  chatFindAnnotationsUnitId,
  chatFindMessageContentUnitId,
  chatFindMessageSenderUnitId,
  chatFindNextStepsUnitId,
  chatFindOmittedFilesUnitId,
} from "@/components/chat/chat-find";
import type { ChatCollapsibleKey } from "@/components/chat/chat-collapsible-key";
import { queryMountedChatFindUnit } from "@/components/chat/chat-find-highlighter";
import { AssistantMessageBody } from "@/components/chat/chat-message-assistant-body";
import { UserMessageBody } from "@/components/chat/chat-message-user-body";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ChatTitleKindContext } from "@/lib/bots-in-tasks/chat-title-kind-context";
import { drawnTextMatches } from "@/lib/find-engine/drawn-text-lines";
import { useSetChatFindForcedOpen } from "@/stores/chats/chat-find-force-store-context";
import type { ChatMessage as ChatMessageModel } from "@/stores/composer/chat-store";
import { ChatExpansionTestProviders } from "./chat-expansion-test-providers";
import { makeMessage } from "./chat-message-fixtures";
import { sendTool } from "./chat-messages-old-history-helpers";
import { PLAIN_FIND_RENDERING } from "./chat-find-rendering-fixture";

vi.mock("@/lib/composer/landing-image-store", () => ({
  onLandingImagesDeleted: vi.fn(),
  sessionObjectUrl: () => null,
  getImageBytes: () => Promise.resolve(undefined),
}));

const TILE_INSTANCE_ID = "drawn-units-tile";

// jsdom lays nothing out. A browser makes each child of a flex column a box of
// its own, which is what keeps a canvas note's two spans apart.
beforeEach(() => {
  const browserStyles = document.createElement("style");
  browserStyles.textContent = ".flex-col > span { display: block; }";
  document.head.append(browserStyles);
});

afterEach(() => {
  cleanup();
  document.head.replaceChildren();
});

function draw(body: ReactNode): void {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ChatExpansionTestProviders tileInstanceId={TILE_INSTANCE_ID}>
        <TabHostProvider hostId="host-1">
          <TooltipProvider>{body}</TooltipProvider>
        </TabHostProvider>
      </ChatExpansionTestProviders>
    </QueryClientProvider>,
  );
}

/** The words counted for each unit of `message`, by unit id. */
function countedUnits(message: ChatMessageModel): ReadonlyMap<string, string> {
  const [row] = buildChatFindRows(
    [message],
    TILE_INSTANCE_ID,
    new Set(),
    PLAIN_FIND_RENDERING,
  );
  return new Map(row.units.map((unit) => [unit.unitId, unit.text]));
}

function drawnUnit(unitId: string): HTMLElement {
  const element = queryMountedChatFindUnit(document.body, unitId);
  if (element === null) throw new Error(`no element for ${unitId}`);
  return element;
}

/** Each counted line is drawn, as often as it is counted, in its unit. */
function expectUnit(
  message: ChatMessageModel,
  unitId: string,
  text: string,
): void {
  expect(countedUnits(message).get(unitId)).toBe(text);
  for (const line of text.split("\n")) {
    expect({
      line,
      drawn: drawnTextMatches(drawnUnit(unitId), line, false).length,
    }).toEqual({ line, drawn: findTextMatches(text, line, false).length });
  }
}

function userMessage(fields: Partial<ChatMessageModel>): ChatMessageModel {
  return {
    ...makeMessage(1, "user"),
    content: "why is it red?",
    structuredContent: null,
    ...fields,
  };
}

function drawUser(message: ChatMessageModel): void {
  draw(<UserMessageBody actions={null} message={message} />);
}

const REFUSED_LINE =
  "CHECKOUT-43 · Error · Payment was refused https://acme.sentry.io/issues/43";
const TIMED_OUT_LINE =
  "CHECKOUT-44 · Error · Request timed out https://acme.sentry.io/issues/44";
const BATCH_TEXT = `${REFUSED_LINE}\n${TIMED_OUT_LINE}`;

function batchMessage(): ChatMessageModel {
  return userMessage({
    content: BATCH_TEXT,
    structuredContent: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: BATCH_TEXT }],
        },
      ],
    },
    externalMessage: {
      sender: { displayName: null, provider: "sentry" },
      replyable: false,
      late: false,
      event: {
        title: "4 issues",
        url: null,
        reference: null,
        facts: [],
        triggers: [],
        batch: {
          count: 4,
          firstAt: new Date(2026, 11, 25, 9, 10).getTime(),
          lastAt: new Date(2026, 11, 25, 11, 40).getTime(),
        },
      },
    },
  });
}

const PAGE_NOTE: BrowserAnnotationRecord = {
  kind: "browser-annotation",
  annotationId: "page-note",
  tabId: "tab-1",
  sessionId: "session-1",
  origin: "https://example.com",
  pageUrl: "https://example.com/",
  pageTitle: "Example Domain",
  source: {
    kind: "browser",
    tabId: "tab-1",
    sessionId: "session-1",
    origin: "https://example.com",
    pageUrl: "https://example.com/",
    pageTitle: "Example Domain",
  },
  capturedAt: 1,
  comment: "Make the hero pop",
  counts: { elements: 1, regions: 0, strokes: 0 },
  elements: [],
  imageFileName: "page.png",
  imageHash: "hash-page",
  droppedElementCount: 0,
};

const CANVAS_NOTE: BrowserAnnotationRecord = {
  kind: "browser-annotation",
  annotationId: "canvas-note",
  source: {
    kind: "canvas",
    artifactId: "canvas-1",
    boardPath: "boards/cart.html",
    canvasPage: null,
    artifactTitle: "Checkout",
  },
  capturedAt: 1,
  comment: "Tighten the spacing",
  counts: { elements: 1, regions: 0, strokes: 0 },
  elements: [
    {
      selector: "main > button",
      tagName: "button",
      elementId: null,
      classNames: [],
      textPreview: "Pay now",
      ariaRole: "button",
      accessibleName: null,
      boundingBox: {
        x: 0,
        y: 0,
        width: 1,
        height: 1,
        top: 0,
        right: 1,
        bottom: 1,
        left: 0,
      },
      computedStyles: [],
      sourceRange: null,
      tid: null,
      textRange: null,
    },
  ],
  imageFileName: null,
  imageHash: null,
  droppedElementCount: 0,
};

describe("the words around a message, counted and drawn", () => {
  it("agree on a Slack message's sender, text and omitted files", () => {
    const message = userMessage({
      slackMessage: {
        kind: "slack",
        content: { type: "doc", content: [] },
        author: {
          displayName: "Priya",
          slackUserId: "U1",
          traycerUserId: null,
        },
        ts: "1.000100",
        trigger: "mention",
        followUp: false,
        omitted: [
          { fileName: "trace.log", reason: "unsupported_type" },
          { fileName: "dump.bin", reason: "too_large" },
        ],
      },
    });
    drawUser(message);

    expectUnit(message, chatFindMessageSenderUnitId(message.id), "Priya");
    expectUnit(
      message,
      chatFindMessageContentUnitId(message.id),
      "why is it red?",
    );
    const omitted = chatFindOmittedFilesUnitId(message.id);
    expectUnit(message, omitted, "trace.log, dump.bin");
    expect(
      drawnTextMatches(drawnUnit(omitted), "Not carried", false),
    ).toHaveLength(0);
  });

  it("agree on an external message's sender", () => {
    const message = userMessage({
      externalMessage: {
        sender: { displayName: "Ada Lovelace", provider: "slack" },
        replyable: true,
        late: false,
      },
    });
    drawUser(message);

    expectUnit(
      message,
      chatFindMessageSenderUnitId(message.id),
      "Ada Lovelace",
    );
  });

  it.each([
    {
      name: "with facts",
      facts: ["Issue created", "checkout-web"],
      words: "TypeError in checkout\nIssue created · checkout-web",
    },
    { name: "with no facts", facts: [], words: "TypeError in checkout" },
  ])("agree on an event's card $name", ({ facts, words }) => {
    const message = userMessage({
      externalMessage: {
        sender: { displayName: "Ada Lovelace", provider: "sentry" },
        replyable: false,
        late: false,
        event: {
          title: "TypeError in checkout",
          url: null,
          reference: null,
          facts,
          triggers: [
            { bindingId: "trigger-1", line: "All checkouts · Issue created" },
          ],
          batch: null,
        },
      },
    });
    draw(
      <ChatTitleKindContext value="bot">
        <UserMessageBody actions={null} message={message} />
      </ChatTitleKindContext>,
    );

    const unitId = chatFindMessageContentUnitId(message.id);
    expect([...countedUnits(message).keys()]).toEqual([unitId]);
    screen.getByText("Trigger · All checkouts · Issue created");
    expect(
      drawnTextMatches(document.body, "All checkouts", false),
    ).toHaveLength(0);
    expectUnit(message, unitId, words);
    expect(
      drawnTextMatches(document.body, "why is it red?", false),
    ).toHaveLength(0);
  });

  it("agree on a message about several events, closed and opened", () => {
    const message = batchMessage();
    drawUser(message);

    const sender = chatFindMessageSenderUnitId(message.id);
    const content = chatFindMessageContentUnitId(message.id);
    const line = countedUnits(message).get(sender) ?? "";
    expect(line).toMatch(/^4 issues · /);
    expectUnit(message, sender, line);
    expect(queryMountedChatFindUnit(document.body, content)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /^4 issues/ }));

    expectUnit(message, sender, line);
    expectUnit(message, content, BATCH_TEXT);
    // Words that run into the address, words inside it, and words that only
    // meet across the line break.
    for (const [query, matches] of [
      ["refused https://acme", 1],
      ["sentry.io/issues/4", 2],
      ["issues/43CHECKOUT-44", 0],
    ] as const) {
      expect({
        query,
        counted: findTextMatches(BATCH_TEXT, query, false).length,
        drawn: drawnTextMatches(drawnUnit(content), query, false).length,
      }).toEqual({ query, counted: matches, drawn: matches });
    }
  });

  it("opens a message about several events for a word only its text has", () => {
    const message = batchMessage();
    let forceOpen = (_keys: ReadonlyArray<ChatCollapsibleKey>): void => {
      throw new Error("The find store is not mounted");
    };
    function FindHandle(): null {
      const setForcedOpen = useSetChatFindForcedOpen();
      useEffect(() => {
        forceOpen = (keys) => {
          for (const key of keys) setForcedOpen(key, true);
        };
      }, [setForcedOpen]);
      return null;
    }
    draw(
      <>
        <FindHandle />
        <UserMessageBody actions={null} message={message} />
      </>,
    );
    const [row] = buildChatFindRows(
      [message],
      TILE_INSTANCE_ID,
      new Set(),
      PLAIN_FIND_RENDERING,
    );
    const matched = row.units.filter(
      (unit) => findTextMatches(unit.text, "refused", false).length > 0,
    );
    expect(matched.map((unit) => unit.unitId)).toEqual([
      chatFindMessageContentUnitId(message.id),
    ]);

    act(() => forceOpen(matched[0].owningChain));

    expectUnit(message, matched[0].unitId, BATCH_TEXT);
    expect(
      screen
        .getByRole("button", { name: /^4 issues/ })
        .getAttribute("aria-expanded"),
    ).toBe("true");
  });

  it("agree on the comment of a page note and the words of a canvas note", () => {
    const message = userMessage({
      browserAnnotations: [PAGE_NOTE, CANVAS_NOTE],
    });
    drawUser(message);

    const unitId = chatFindAnnotationsUnitId(message.id);
    expectUnit(
      message,
      unitId,
      "Make the hero pop\nTighten the spacing\nPay now",
    );
  });

  it("counts and lights neither an absent comment nor what was marked", () => {
    const message = userMessage({
      browserAnnotations: [{ ...PAGE_NOTE, comment: "" }],
    });
    drawUser(message);

    const unitId = chatFindAnnotationsUnitId(message.id);
    expect(countedUnits(message).has(unitId)).toBe(false);
    for (const fixed of ["No comment", "1 element"]) {
      expect(drawnTextMatches(drawnUnit(unitId), fixed, false)).toHaveLength(0);
    }
  });

  // The card draws a comment on one line, so a phrase runs over its line break.
  it("agree on a comment of two lines", () => {
    const message = userMessage({
      browserAnnotations: [{ ...PAGE_NOTE, comment: "make it\npop" }],
    });
    drawUser(message);

    const unitId = chatFindAnnotationsUnitId(message.id);
    const counted = countedUnits(message).get(unitId) ?? "";
    expect(findTextMatches(counted, "it pop", false)).toHaveLength(1);
    expect(drawnTextMatches(drawnUnit(unitId), "it pop", false)).toHaveLength(
      1,
    );
  });

  it("agree on a sent message's mention chips when it has plain text only", () => {
    const message = userMessage({
      content: "open @src/app.tsx now",
      attachments: [],
    });
    drawUser(message);

    expectUnit(
      message,
      chatFindMessageContentUnitId(message.id),
      "open app.tsx now",
    );
  });

  it("agree on the next steps of a bot's message to the person", () => {
    const send = {
      ...sendTool("send-1", "Done."),
      nextSteps: ["Ship it today", "Write the notes"],
    };
    const message: ChatMessageModel = {
      ...makeMessage(2, "assistant"),
      segments: [send],
    };
    draw(
      <AssistantMessageBody
        turnId={null}
        segments={message.segments}
        backgroundToolBlockIds={new Set<string>()}
        runState={null}
        messageId={message.id}
        elapsedStartedAt={0}
        turnHasOnlyAutonomousResumeSegments={false}
        autonomousResumeOwed={false}
        foldedBackgroundEvents={undefined}
        showCompletionFooter={false}
        pausedDurationMs={0}
        pausedSinceMs={null}
        completedAt={5_000}
        stopped={null}
        meta={null}
        manualRungAnchorId={null}
        nextStepActions={null}
        forkAction={null}
        interviewDeliveryRetry={null}
        routingSettledNoticeId={null}
      />,
    );

    const unitId = chatFindNextStepsUnitId(send.id);
    expectUnit(message, unitId, "Ship it today\nWrite the notes");
    expect(
      drawnTextMatches(drawnUnit(unitId), "Copy next step", false),
    ).toHaveLength(0);
  });
});
