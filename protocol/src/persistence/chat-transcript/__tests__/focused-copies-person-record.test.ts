/**
 * Field spec — what each consumer reads per state, and what `personRecordCopy`
 * keeps. It copies by sender, whatever the message id:
 *
 * - a person's message (kind `user`, `slack` or `external`): content in full;
 * - Traycer's own request answer (sender `TRAYCER_SYSTEM_SENDER_AGENT_ID`, id
 *   `request-answer:`): identity only;
 * - any other agent's message, or a person-sent `agent` kind: `null`, the row
 *   is sent whole.
 *
 * - Person bubble:
 *   sender `userId`; `content`, filtered by `richTextCopy`; annotations.
 * - Browser annotation card:
 *   `annotationId`, `comment`, `counts`, `imageHash`, `droppedElementCount`,
 *   plus `source.sessionId` / `tabId` for the live tab and `source.pageUrl`
 *   for staleness (`annotationStalenessHint`). Withheld (`""`) means unknown.
 * - Canvas card (`canvasAnnotationCardText`):
 *   title is the trimmed `comment`, else board leaf · first element's `tagName`.
 *   Label is the quote, else `accessibleName`, else `textPreview`, else `comment`.
 *   It draws no counts, dropped count or image file name (copied as zeros and
 *   `null`); `imageHash` is kept.
 * - Request answer:
 *   sender `type` and `agentId` only (the system discriminator); `harnessId`
 *   `"traycer"`, `displayName` `null`, `reply` `{ expectsReply: false }`,
 *   `inReplyTo` `null`. Its text is not drawn (`content: { type: "doc" }`).
 * - External message:
 *   the bubble draws its sender's name and provider (`externalSenderName`,
 *   `ExternalProviderMark` in chat-message-user-body.tsx) and its time
 *   (`occurredAt`); nothing reads `replyable` or `late`.
 * - Slack:
 *   `displayName`, plus `traycerUserId` when linked (`slackUserId` `"-"`),
 *   or `slackUserId` when unlinked (`traycerUserId` `null`). Also omitted
 *   file names with `reason: "not_retrieved"`, `ts: "-"`, `trigger: "mention"`,
 *   and `followUp: false`.
 */

import { beforeEach, describe, expect, it } from "vitest";
import {
  annotationStalenessHint,
  canvasAnnotationCardText,
} from "@traycer/protocol/host/agent/gui/annotation-card-text";
import { TRAYCER_SYSTEM_SENDER_AGENT_ID } from "@traycer/protocol/host/agent/system-sender";
import type { BrowserSessionInfo } from "@traycer/protocol/host/browser/contracts";
import { personRecordCopy as personRecordCopyOrNull } from "@traycer/protocol/persistence/chat-transcript/focused-copies";
import { richTextCopy } from "@traycer/protocol/persistence/chat-transcript/focused-rich-text";
import {
  messageSchema,
  type CanvasAnnotationRecord,
} from "@traycer/protocol/persistence/epic/messages";
import type { OpenMessage } from "@traycer/protocol/persistence/epic/open-harness-records";
import {
  PERSON_SENDER,
  resetBlockSeq,
  sessionAnchor,
  userMessageWith,
} from "./support/focused-records";

type UserRecord = Extract<OpenMessage, { readonly role: "user" }>;

const BOX = {
  x: 10,
  y: 20,
  width: 100,
  height: 40,
  top: 20,
  right: 110,
  bottom: 60,
  left: 10,
};

function personRecordCopy(record: UserRecord): UserRecord {
  const copy = personRecordCopyOrNull(record);
  if (copy === null) {
    throw new Error("expected a person record copy");
  }
  return copy;
}

function assertParsesAsUserMessage(copy: UserRecord): UserRecord {
  const parsed = messageSchema.parse(copy);
  if (parsed.role !== "user") {
    throw new Error("expected parsed user message");
  }
  return copy;
}

function browserTab(
  tabId: string,
  url: string,
  status: "ready" | "closing",
): BrowserSessionInfo["tabs"][number] {
  return {
    tabId,
    url,
    originTier: "external",
    status,
    title: "Live tab",
    viewed: true,
    drivenBy: [],
    boundWindowId: null,
    nativePlacement: null,
    agentDriven: false,
  };
}

function browserAnnotationRaw(
  annotationId: string,
  tabId: string,
  pageUrl: string,
): Record<string, unknown> {
  return {
    kind: "browser-annotation",
    annotationId,
    tabId,
    sessionId: "sess-1",
    origin: "https://PRIVATE-URL.example",
    pageUrl,
    pageTitle: "PRIVATE-TITLE",
    capturedAt: 42,
    comment: "Check spacing",
    counts: { elements: 1, regions: 2, strokes: 0 },
    elements: [
      {
        selector: "#PRIVATE-ELEM",
        tagName: "button",
        elementId: "PRIVATE-ELEM-ID",
        classNames: ["PRIVATE-CLASS"],
        textPreview: "PRIVATE-ELEM-TEXT",
        ariaRole: "button",
        accessibleName: "Submit",
        boundingBox: BOX,
        computedStyles: [{ property: "color", value: "red" }],
      },
    ],
    imageFileName: "PRIVATE-IMG.png",
    imageHash: "a".repeat(64),
    droppedElementCount: 1,
  };
}

function canvasAnnotationRaw(
  annotationId: string,
  fields: {
    readonly boardPath: string;
    readonly comment: string;
    readonly elements: readonly Record<string, unknown>[];
  },
): Record<string, unknown> {
  return {
    kind: "browser-annotation",
    annotationId,
    source: {
      kind: "canvas",
      artifactId: "PRIVATE-ART-ID",
      boardPath: fields.boardPath,
      canvasPage: "PRIVATE-CANVAS-PAGE",
      artifactTitle: "PRIVATE-ART-TITLE",
    },
    capturedAt: 99,
    comment: fields.comment,
    counts: { elements: fields.elements.length, regions: 0, strokes: 0 },
    elements: fields.elements,
    imageFileName: "PRIVATE-CANVAS-IMG.png",
    imageHash: "b".repeat(64),
    droppedElementCount: 0,
  };
}

function canvasElementRaw(fields: {
  readonly tagName: string;
  readonly accessibleName: string | null;
  readonly textPreview: string | null;
  readonly textRange: {
    readonly start: number;
    readonly end: number;
    readonly quote: string;
  } | null;
}): Record<string, unknown> {
  return {
    selector: ".PRIVATE-SELECTOR",
    tagName: fields.tagName,
    elementId: "PRIVATE-EL-ID",
    classNames: ["PRIVATE-CLASS"],
    textPreview: fields.textPreview,
    ariaRole: null,
    accessibleName: fields.accessibleName,
    boundingBox: BOX,
    computedStyles: [],
    sourceRange: null,
    tid: null,
    textRange: fields.textRange,
  };
}

beforeEach(() => {
  resetBlockSeq();
});

describe("focused-copies person records", () => {
  it("withholds browser annotation URLs so staleness is unknown on open tabs, closed stays closed, and private fields are stripped", () => {
    const sessions: readonly BrowserSessionInfo[] = [
      {
        sessionId: "sess-1",
        scope: { kind: "independent" },
        hostId: "host-1",
        profile: "primary",
        lastActivityAt: 100,
        runtime: { kind: "electron", revision: 1 },
        openedBy: "user",
        tabs: [
          browserTab("tab-same", "https://PRIVATE-URL.example/page", "ready"),
          browserTab("tab-nav", "https://PRIVATE-URL.example/other", "ready"),
          browserTab(
            "tab-close",
            "https://PRIVATE-URL.example/page",
            "closing",
          ),
        ],
      },
    ];

    const record = userMessageWith(
      "m-browser",
      PERSON_SENDER,
      { type: "doc" },
      {
        message: {
          kind: "user",
          content: { type: "doc" },
          browserAnnotations: [
            browserAnnotationRaw(
              "ann-same",
              "tab-same",
              "https://PRIVATE-URL.example/page",
            ),
            browserAnnotationRaw(
              "ann-nav",
              "tab-nav",
              "https://PRIVATE-URL.example/page",
            ),
            browserAnnotationRaw(
              "ann-close",
              "tab-close",
              "https://PRIVATE-URL.example/page",
            ),
          ],
        },
      },
    );

    const copy = assertParsesAsUserMessage(personRecordCopy(record));
    if (record.message.kind !== "user" || copy.message.kind !== "user") {
      throw new Error("expected user message");
    }

    const origHints = record.message.browserAnnotations.map((ann) =>
      annotationStalenessHint(ann, sessions),
    );
    const copyHints = copy.message.browserAnnotations.map((ann) =>
      annotationStalenessHint(ann, sessions),
    );
    expect(origHints).toEqual([null, "navigated", "closed"]);
    expect(copyHints).toEqual([null, null, "closed"]);

    for (const ann of copy.message.browserAnnotations) {
      if (!("tabId" in ann)) throw new Error("expected browser annotation");
      expect(ann.capturedAt).toBe(0);
      expect(ann.imageFileName).toBe("-");
      expect(ann.origin).toBe("");
      expect(ann.pageUrl).toBe("");
      expect(ann.pageTitle).toBe("");
      expect(ann.elements).toEqual([]);
      expect(ann.comment).toBe("Check spacing");
      expect(ann.counts).toEqual({ elements: 1, regions: 2, strokes: 0 });
      expect(ann.imageHash).toBe("a".repeat(64));
      expect(ann.droppedElementCount).toBe(1);
    }

    const json = JSON.stringify(copy);
    for (const marker of [
      "PRIVATE-URL",
      "PRIVATE-TITLE",
      "PRIVATE-ELEM",
      "PRIVATE-CLASS",
      "PRIVATE-IMG",
    ]) {
      expect(json).not.toContain(marker);
    }

    // Direct helper check: empty pageUrl on an open tab is unknown (null).
    const emptyUrlRecord = copy.message.browserAnnotations[0];
    if (emptyUrlRecord === undefined) {
      throw new Error("expected copied browser annotation");
    }
    expect(annotationStalenessHint(emptyUrlRecord, sessions)).toBeNull();
  });

  it("preserves canvasAnnotationCardText title and label across all fallback branches while dropping unused fields", () => {
    const cases: ReadonlyArray<{
      readonly name: string;
      readonly raw: Record<string, unknown>;
      readonly expectedText: { readonly title: string; readonly label: string };
      readonly absentMarkers: readonly string[];
      readonly assertCopy: (ann: CanvasAnnotationRecord) => void;
    }> = [
      {
        name: "(a) empty comment uses board leaf and first element tag",
        raw: canvasAnnotationRaw("c-a", {
          boardPath: "PRIVATE-DIR/Home",
          comment: "",
          elements: [
            canvasElementRaw({
              tagName: "p",
              accessibleName: "Body",
              textPreview: null,
              textRange: null,
            }),
          ],
        }),
        expectedText: { title: "Home · p", label: "Body" },
        absentMarkers: ["PRIVATE-DIR"],
        assertCopy: (ann) => {
          expect(ann.source.boardPath).toBe("Home");
        },
      },
      {
        name: "(b) quote wins over accessibleName and textPreview, with offsets zeroed",
        raw: canvasAnnotationRaw("c-b", {
          boardPath: "boards/Home",
          comment: "",
          elements: [
            canvasElementRaw({
              tagName: "p",
              accessibleName: "PRIVATE-AN",
              textPreview: "PRIVATE-TP",
              textRange: { start: 5, end: 9, quote: "Exact quote" },
            }),
          ],
        }),
        expectedText: { title: "Home · p", label: "Exact quote" },
        absentMarkers: ["PRIVATE-AN", "PRIVATE-TP"],
        assertCopy: (ann) => {
          expect(ann.elements[0]?.textRange).toEqual({
            start: 0,
            end: 0,
            quote: "Exact quote",
          });
          expect(ann.elements[0]?.accessibleName).toBeNull();
          expect(ann.elements[0]?.textPreview).toBeNull();
        },
      },
      {
        name: "(c) no quote chooses accessibleName and drops textPreview",
        raw: canvasAnnotationRaw("c-c", {
          boardPath: "boards/Home",
          comment: "",
          elements: [
            canvasElementRaw({
              tagName: "button",
              accessibleName: "Save button",
              textPreview: "PRIVATE-TP-C",
              textRange: null,
            }),
          ],
        }),
        expectedText: { title: "Home · button", label: "Save button" },
        absentMarkers: ["PRIVATE-TP-C"],
        assertCopy: (ann) => {
          expect(ann.elements[0]?.textPreview).toBeNull();
        },
      },
      {
        name: "(d) preview only when quote and accessibleName are absent",
        raw: canvasAnnotationRaw("c-d", {
          boardPath: "boards/Home",
          comment: "",
          elements: [
            canvasElementRaw({
              tagName: "div",
              accessibleName: null,
              textPreview: "Preview text",
              textRange: null,
            }),
          ],
        }),
        expectedText: { title: "Home · div", label: "Preview text" },
        absentMarkers: [],
        assertCopy: (ann) => {
          expect(ann.elements[0]?.textPreview).toBe("Preview text");
        },
      },
      {
        name: "(e) no element falls back to comment as label",
        raw: canvasAnnotationRaw("c-e", {
          boardPath: "boards/Home",
          comment: "Standalone note",
          elements: [],
        }),
        expectedText: { title: "Standalone note", label: "Standalone note" },
        absentMarkers: [],
        assertCopy: (ann) => {
          expect(ann.elements).toEqual([]);
        },
      },
      {
        name: "(f) non-empty comment drops board and tag",
        raw: canvasAnnotationRaw("c-f", {
          boardPath: "PRIVATE-BOARD/PRIVATE-LEAF",
          comment: "Card headline",
          elements: [
            canvasElementRaw({
              tagName: "PRIVATE-TAG",
              accessibleName: "Label",
              textPreview: null,
              textRange: null,
            }),
          ],
        }),
        expectedText: { title: "Card headline", label: "Label" },
        absentMarkers: ["PRIVATE-BOARD", "PRIVATE-LEAF", "PRIVATE-TAG"],
        assertCopy: (ann) => {
          expect(ann.source.boardPath).toBe("-");
          expect(ann.elements[0]?.tagName).toBe("");
        },
      },
      {
        name: "(g) trailing-slash board with empty comment uses tag alone",
        raw: canvasAnnotationRaw("c-g", {
          boardPath: "dir/",
          comment: "",
          elements: [
            canvasElementRaw({
              tagName: "section",
              accessibleName: "Hero",
              textPreview: null,
              textRange: null,
            }),
          ],
        }),
        expectedText: { title: "section", label: "Hero" },
        absentMarkers: ["dir"],
        assertCopy: (ann) => {
          expect(ann.source.boardPath).toBe("/");
        },
      },
    ];

    for (const c of cases) {
      const record = userMessageWith(
        `m-${c.name}`,
        PERSON_SENDER,
        { type: "doc" },
        {
          message: {
            kind: "user",
            content: { type: "doc" },
            browserAnnotations: [c.raw],
          },
        },
      );
      const copy = assertParsesAsUserMessage(personRecordCopy(record));
      if (record.message.kind !== "user" || copy.message.kind !== "user") {
        throw new Error("expected user message");
      }
      const origAnn = record.message.browserAnnotations[0];
      const copyAnn = copy.message.browserAnnotations[0];
      if (
        origAnn === undefined ||
        copyAnn === undefined ||
        "tabId" in origAnn ||
        "tabId" in copyAnn
      ) {
        throw new Error("expected canvas annotation");
      }

      const origText = canvasAnnotationCardText(origAnn);
      const copyText = canvasAnnotationCardText(copyAnn);
      expect(origText, c.name).toEqual(c.expectedText);
      expect(copyText, c.name).toEqual(origText);
      c.assertCopy(copyAnn);

      const json = JSON.stringify(copy);
      for (const marker of [
        "PRIVATE-ART-ID",
        "PRIVATE-ART-TITLE",
        "PRIVATE-CANVAS-PAGE",
        "PRIVATE-CANVAS-IMG",
        "PRIVATE-SELECTOR",
        "PRIVATE-EL-ID",
        "PRIVATE-CLASS",
        ...c.absentMarkers,
      ]) {
        expect(json, `${c.name}: ${marker}`).not.toContain(marker);
      }
    }
  });

  it("strips request answer sender metadata and payload text while keeping system agentId", () => {
    const record = userMessageWith(
      "request-answer:q1",
      {
        type: "agent",
        agentId: TRAYCER_SYSTEM_SENDER_AGENT_ID,
        harnessId: "codex",
        displayName: "PRIVATE-NAME",
        reply: { expectsReply: true, responseId: "PRIVATE-R" },
        inReplyTo: "PRIVATE-T",
      },
      { type: "doc" },
      {
        message: {
          kind: "agent",
          fromAgentId: "PRIVATE-FROM",
          senderTitle: "PRIVATE-TITLE",
          senderHarnessId: "PRIVATE-H",
          reply: { expectsReply: true, responseId: "PRIVATE-PAY-R" },
          content: {
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text: "PRIVATE-INSTR" }],
              },
            ],
          },
        },
      },
    );

    const copy = assertParsesAsUserMessage(personRecordCopy(record));
    expect(copy.sender).toEqual({
      type: "agent",
      harnessId: "traycer",
      agentId: TRAYCER_SYSTEM_SENDER_AGENT_ID,
      displayName: null,
      reply: { expectsReply: false },
      inReplyTo: null,
    });
    expect(copy.message).toEqual({
      kind: "agent",
      content: { type: "doc" },
      fromAgentId: TRAYCER_SYSTEM_SENDER_AGENT_ID,
      senderTitle: null,
      senderHarnessId: null,
      reply: { expectsReply: false },
    });

    const json = JSON.stringify(copy);
    for (const marker of [
      "codex",
      "PRIVATE-NAME",
      "PRIVATE-R",
      "PRIVATE-T",
      "PRIVATE-FROM",
      "PRIVATE-TITLE",
      "PRIVATE-H",
      "PRIVATE-PAY-R",
      "PRIVATE-INSTR",
    ]) {
      expect(json).not.toContain(marker);
    }
  });

  it("withholds linked Slack user ids, keeps unlinked ones, and normalizes Slack metadata", () => {
    const linked = userMessageWith(
      "m-slack-linked",
      PERSON_SENDER,
      { type: "doc" },
      {
        message: {
          kind: "slack",
          content: {
            type: "doc",
            content: [
              { type: "paragraph", content: [{ type: "text", text: "hi" }] },
            ],
          },
          author: {
            displayName: "Ada",
            slackUserId: "PRIVATE-SLACK",
            traycerUserId: "u1",
          },
          ts: "1700000000.123456",
          trigger: "dm",
          followUp: true,
          omitted: [{ fileName: "spec.pdf", reason: "unsupported_type" }],
        },
      },
    );
    const linkedCopy = assertParsesAsUserMessage(personRecordCopy(linked));
    if (linkedCopy.message.kind !== "slack") {
      throw new Error("expected slack message");
    }
    expect(linkedCopy.message.author).toEqual({
      displayName: "Ada",
      slackUserId: "-",
      traycerUserId: "u1",
    });
    expect(linkedCopy.message.ts).toBe("-");
    expect(linkedCopy.message.trigger).toBe("mention");
    expect(linkedCopy.message.followUp).toBe(false);
    expect(linkedCopy.message.omitted).toEqual([
      { fileName: "spec.pdf", reason: "not_retrieved" },
    ]);
    const linkedJson = JSON.stringify(linkedCopy);
    expect(linkedJson).not.toContain("PRIVATE-SLACK");
    expect(linkedJson).not.toContain("1700000000.123456");
    expect(linkedJson).not.toContain("unsupported_type");

    const unlinked = userMessageWith(
      "m-slack-unlinked",
      PERSON_SENDER,
      { type: "doc" },
      {
        message: {
          kind: "slack",
          content: { type: "doc" },
          author: {
            displayName: "Guest",
            slackUserId: "U-GUEST-1",
            traycerUserId: null,
          },
          ts: "1700000000.654321",
          trigger: "thread",
          followUp: false,
          omitted: [],
        },
      },
    );
    const unlinkedCopy = assertParsesAsUserMessage(personRecordCopy(unlinked));
    if (unlinkedCopy.message.kind !== "slack") {
      throw new Error("expected slack message");
    }
    expect(unlinkedCopy.message.author).toEqual({
      displayName: "Guest",
      slackUserId: "U-GUEST-1",
      traycerUserId: null,
    });
    expect(unlinkedCopy.message.ts).toBe("-");
    expect(unlinkedCopy.message.trigger).toBe("mention");
  });

  it("delegates person content to richTextCopy and strips sessionAnchor and private record fields", () => {
    const content = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { draft: "PRIVATE-DOC-ATTR" },
          content: [{ type: "text", text: "Hello there" }],
        },
      ],
    };
    const record = userMessageWith("m-person-1", PERSON_SENDER, content, {
      timestamp: 555,
      sessionAnchor: sessionAnchor({
        sessionId: "PRIVATE-SESSION",
        sessionWorkspaceSnapshot: {
          workspaceKind: "session-snapshot",
          primaryWorkspace: "PRIVATE-CWD",
          secondaryWorkspaces: [],
        },
      }),
      providerHistory: "excluded",
      conversationRequest: {
        requestId: "PRIVATE-CONV-REQ",
        resolvedAt: null,
        resolvedByMessageId: null,
      },
      questionAnswer: {
        questionMessageId: "PRIVATE-QA-MSG",
        questionIndex: 0,
        answer: "PRIVATE-QA-ANS",
        skipped: false,
      },
      spoken: true,
      questionAnswers: {
        questionMessageId: "m-q",
        answers: [
          {
            questionIndex: 0,
            question: "PRIVATE-QAS-Q",
            answer: "PRIVATE-QAS-A",
            skipped: false,
          },
        ],
      },
      repliesTo: "PRIVATE-REPLIES-TO",
    });

    const copy = assertParsesAsUserMessage(personRecordCopy(record));
    expect(copy.messageId).toBe("m-person-1");
    expect(copy.timestamp).toBe(555);
    expect(copy.sender).toEqual({ type: "user", userId: "u-1" });
    expect(copy.sessionAnchor).toBeNull();
    expect(copy.message.content).toEqual(richTextCopy(record.message.content));

    const json = JSON.stringify(copy);
    for (const marker of [
      "PRIVATE-DOC-ATTR",
      "PRIVATE-SESSION",
      "PRIVATE-CWD",
      "providerHistory",
      "excluded",
      "PRIVATE-CONV-REQ",
      "PRIVATE-QA-MSG",
      "PRIVATE-QA-ANS",
      "PRIVATE-QAS-Q",
      "PRIVATE-QAS-A",
      "PRIVATE-REPLIES-TO",
      "spoken",
    ]) {
      expect(json).not.toContain(marker);
    }
  });

  it("produces an independent copy unaffected by mutating the original record", () => {
    const record = userMessageWith(
      "m-indep",
      PERSON_SENDER,
      {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "original" }] },
        ],
      },
      {
        message: {
          kind: "user",
          content: {
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text: "original" }],
              },
            ],
          },
          browserAnnotations: [
            canvasAnnotationRaw("c-indep", {
              boardPath: "boards/Home",
              comment: "",
              elements: [
                canvasElementRaw({
                  tagName: "p",
                  accessibleName: null,
                  textPreview: null,
                  textRange: { start: 0, end: 5, quote: "hello" },
                }),
              ],
            }),
          ],
        },
      },
    );

    const copy = assertParsesAsUserMessage(personRecordCopy(record));
    const snapshot = JSON.stringify(copy);

    if (record.message.kind !== "user") {
      throw new Error("expected user message in independence fixture");
    }
    record.message.content.content?.push({
      type: "paragraph",
      content: [{ type: "text", text: "mutated" }],
    });
    const ann = record.message.browserAnnotations[0];
    if (ann === undefined || "tabId" in ann) {
      throw new Error("expected canvas annotation in independence fixture");
    }
    ann.counts.elements = 999;
    ann.elements.pop();

    expect(JSON.stringify(copy)).toBe(snapshot);
  });
});

describe("focused-copies external person records", () => {
  const externalContent = {
    type: "doc",
    content: [
      {
        type: "paragraph",
        attrs: { draft: "PRIVATE-D" },
        content: [{ type: "text", text: "hello" }],
      },
    ],
  };

  function externalRecord(withOccurredAt: boolean): UserRecord {
    return userMessageWith("m-ext", PERSON_SENDER, externalContent, {
      message: {
        kind: "external",
        content: externalContent,
        sender: { displayName: "Ana", provider: "linear", standing: "member" },
        replyable: true,
        late: true,
        before: "PRIVATE-B",
        fromCreator: true,
        textAuthor: { displayName: "Mallory", standing: "outside" },
        writer: {
          person: "per_ana",
          username: "PRIVATE-U",
          service: { kind: "said", line: "PRIVATE-L" },
          answer: { value: "yes", at: "2026-12-20T10:00:00.000Z" },
          approvedOnly: true,
          place: { title: "PRIVATE-T", url: "https://example.com/PRIVATE-P" },
        },
        happened: "PRIVATE-H",
        ...(withOccurredAt ? { occurredAt: 1700000000000 } : {}),
      },
    });
  }

  it("keeps sender and time, filters content, and clears the flags nothing reads", () => {
    const record = externalRecord(true);
    const copy = assertParsesAsUserMessage(personRecordCopy(record));
    expect(copy.message).toEqual({
      kind: "external",
      content: richTextCopy(externalContent),
      sender: { displayName: "Ana", provider: "linear" },
      replyable: false,
      late: false,
      occurredAt: 1700000000000,
    });
    expect(JSON.stringify(copy)).not.toContain("PRIVATE-");
    expect(JSON.stringify(copy)).not.toContain("fromCreator");
    expect(JSON.stringify(copy)).not.toContain("writer");
  });

  it("copies a webhook's request drawing whole, sharing none of it", () => {
    const webhook = {
      bindingId: "0f8fad5b-d9cb-469f-a165-70867728950e",
      name: "Deploys",
      title: "build 42 passed",
      fields: [{ label: "status", value: "passed" }],
      raw: '{"status":"passed"}',
      cut: true,
      test: false,
    };
    const record = userMessageWith("m-hook", PERSON_SENDER, externalContent, {
      message: {
        kind: "external",
        content: externalContent,
        sender: { displayName: null, provider: "webhook" },
        replyable: false,
        late: false,
        webhook,
      },
    });

    const copy = assertParsesAsUserMessage(personRecordCopy(record));

    if (
      record.message.kind !== "external" ||
      copy.message.kind !== "external"
    ) {
      throw new Error("expected external messages");
    }
    expect(copy.message.webhook).toEqual(webhook);
    expect(copy.message.webhook).not.toBe(record.message.webhook);
    expect(copy.message.webhook?.fields).not.toBe(
      record.message.webhook?.fields,
    );
    expect(copy.message.webhook?.fields[0]).not.toBe(
      record.message.webhook?.fields[0],
    );
  });

  it("leaves occurredAt unset when the original has none", () => {
    const copy = assertParsesAsUserMessage(
      personRecordCopy(externalRecord(false)),
    );
    if (copy.message.kind !== "external") {
      throw new Error("expected external message");
    }
    expect(copy.message.occurredAt).toBeUndefined();
  });
});

describe("focused-copies person record by sender", () => {
  const helloContent = {
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: "hello" }] },
    ],
  };

  it("sends a request-answer id from another agent whole", () => {
    const record = userMessageWith(
      "request-answer:x",
      {
        type: "agent",
        harnessId: "claude",
        agentId: "agent-1",
        displayName: "Bot",
        reply: { expectsReply: true, responseId: "r1" },
        inReplyTo: null,
      },
      helloContent,
      {
        message: {
          kind: "agent",
          content: helloContent,
          fromAgentId: "agent-1",
          senderTitle: null,
          senderHarnessId: null,
          reply: { expectsReply: true, responseId: "r1" },
        },
      },
    );
    expect(personRecordCopyOrNull(record)).toBeNull();
  });

  it("sends a system agent message that is not a request answer whole", () => {
    const record = userMessageWith(
      "notice:1",
      {
        type: "agent",
        harnessId: "claude",
        agentId: TRAYCER_SYSTEM_SENDER_AGENT_ID,
        displayName: null,
        reply: { expectsReply: false },
        inReplyTo: null,
      },
      helloContent,
      {},
    );
    expect(personRecordCopyOrNull(record)).toBeNull();
  });

  it("copies a person's message in full even when its id looks like a request answer", () => {
    const content = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "mine" }] },
      ],
    };
    const record = userMessageWith(
      "request-answer:y",
      PERSON_SENDER,
      content,
      {},
    );
    const copy = assertParsesAsUserMessage(personRecordCopy(record));
    expect(copy.sender).toEqual({ type: "user", userId: "u-1" });
    expect(copy.message.content).toEqual(richTextCopy(content));
    expect(JSON.stringify(copy)).toContain("mine");
  });

  it("copies the system request answer as its identity and drops the instruction", () => {
    const record = userMessageWith(
      "request-answer:q2",
      {
        type: "agent",
        harnessId: "codex",
        agentId: TRAYCER_SYSTEM_SENDER_AGENT_ID,
        displayName: null,
        reply: { expectsReply: false },
        inReplyTo: null,
      },
      { type: "doc" },
      {
        message: {
          kind: "agent",
          fromAgentId: TRAYCER_SYSTEM_SENDER_AGENT_ID,
          senderTitle: null,
          senderHarnessId: null,
          reply: { expectsReply: false },
          content: {
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text: "PRIVATE-INSTR" }],
              },
            ],
          },
        },
      },
    );
    const copy = assertParsesAsUserMessage(personRecordCopy(record));
    expect(copy.messageId).toBe("request-answer:q2");
    expect(copy.message).toEqual({
      kind: "agent",
      content: { type: "doc" },
      fromAgentId: TRAYCER_SYSTEM_SENDER_AGENT_ID,
      senderTitle: null,
      senderHarnessId: null,
      reply: { expectsReply: false },
    });
    expect(JSON.stringify(copy)).not.toContain("PRIVATE-INSTR");
  });
});

describe("focused-copies annotation cards", () => {
  function userWithAnnotations(
    messageId: string,
    annotations: readonly Record<string, unknown>[],
  ): UserRecord {
    return userMessageWith(
      messageId,
      PERSON_SENDER,
      { type: "doc" },
      {
        message: {
          kind: "user",
          content: { type: "doc" },
          browserAnnotations: annotations,
        },
      },
    );
  }

  function canvasRaw(id: string): Record<string, unknown> {
    return canvasAnnotationRaw(id, {
      boardPath: "boards/Home",
      comment: "note",
      elements: [],
    });
  }

  it("copies two canvas annotations that differ only in counts, dropped count and image file name to the same bytes", () => {
    const base = canvasRaw("c-same");
    const plain = userWithAnnotations("m-c1", [
      { ...base, imageFileName: null },
    ]);
    const busy = userWithAnnotations("m-c1", [
      {
        ...base,
        counts: { elements: 4, regions: 2, strokes: 1 },
        droppedElementCount: 3,
        imageFileName: "shot.png",
      },
    ]);
    const plainCopy = assertParsesAsUserMessage(personRecordCopy(plain));
    const busyCopy = assertParsesAsUserMessage(personRecordCopy(busy));
    expect(JSON.stringify(busyCopy)).toBe(JSON.stringify(plainCopy));

    if (busyCopy.message.kind !== "user") {
      throw new Error("expected user message");
    }
    const ann = busyCopy.message.browserAnnotations[0];
    if (ann === undefined || "tabId" in ann) {
      throw new Error("expected canvas annotation");
    }
    expect(ann.counts).toEqual({ elements: 0, regions: 0, strokes: 0 });
    expect(ann.droppedElementCount).toBe(0);
    expect(ann.imageFileName).toBeNull();
    expect(ann.imageHash).toBe("b".repeat(64));
  });

  it("keeps a browser annotation's counts and dropped count", () => {
    const raw = {
      ...browserAnnotationRaw("b-1", "tab-1", "https://x.example/"),
      counts: { elements: 2, regions: 1, strokes: 0 },
      droppedElementCount: 3,
    };
    const copy = assertParsesAsUserMessage(
      personRecordCopy(userWithAnnotations("m-b1", [raw])),
    );
    if (copy.message.kind !== "user") {
      throw new Error("expected user message");
    }
    const ann = copy.message.browserAnnotations[0];
    if (ann === undefined || !("tabId" in ann)) {
      throw new Error("expected browser annotation");
    }
    expect(ann.counts).toEqual({ elements: 2, regions: 1, strokes: 0 });
    expect(ann.droppedElementCount).toBe(3);
  });

  it("keeps annotation ids in order across browser and canvas cards", () => {
    const record = userWithAnnotations("m-order", [
      browserAnnotationRaw("a1", "tab-1", "https://x.example/"),
      canvasRaw("a2"),
      browserAnnotationRaw("a3", "tab-2", "https://x.example/"),
    ]);
    const copy = assertParsesAsUserMessage(personRecordCopy(record));
    if (copy.message.kind !== "user") {
      throw new Error("expected user message");
    }
    expect(copy.message.browserAnnotations.map((a) => a.annotationId)).toEqual([
      "a1",
      "a2",
      "a3",
    ]);
  });

  it("keeps the canvas image hash of the original", () => {
    const record = userWithAnnotations("m-hash", [canvasRaw("c-hash")]);
    const original = record.message.kind === "user" ? record.message : null;
    const origAnn = original?.browserAnnotations[0];
    if (origAnn === undefined || "tabId" in origAnn) {
      throw new Error("expected canvas annotation");
    }
    expect(origAnn.imageHash).toBe("b".repeat(64));
    const copy = assertParsesAsUserMessage(personRecordCopy(record));
    if (copy.message.kind !== "user") {
      throw new Error("expected user message");
    }
    const ann = copy.message.browserAnnotations[0];
    if (ann === undefined || "tabId" in ann) {
      throw new Error("expected canvas annotation");
    }
    expect(ann.imageHash).toBe(origAnn.imageHash);
  });
});

describe("focused-copies slack document", () => {
  it("keeps the copied document's text and image attachment", () => {
    const content = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "slack text" }] },
        {
          type: "imageAttachment",
          attrs: {
            id: "img-1",
            fileName: "pic.png",
            mimeType: "image/png",
            hash: "c".repeat(64),
            size: 12,
            byHashEligible: true,
          },
        },
      ],
    };
    const record = userMessageWith("m-slack-doc", PERSON_SENDER, content, {
      message: {
        kind: "slack",
        content,
        author: {
          displayName: "Ada",
          slackUserId: "U1",
          traycerUserId: "u1",
        },
        ts: "1700000000.1",
        trigger: "dm",
        followUp: false,
        omitted: [],
      },
    });
    const copy = assertParsesAsUserMessage(personRecordCopy(record));
    if (copy.message.kind !== "slack") {
      throw new Error("expected slack message");
    }
    const expected = richTextCopy(content);
    expect(copy.message.content).toEqual(expected);
    const nodes = copy.message.content.content ?? [];
    expect(JSON.stringify(nodes[0])).toContain("slack text");
    expect(nodes.some((node) => node.type === "imageAttachment")).toBe(true);
  });
});
