/**
 * What `personRecordCopy` keeps of a user record, by sender and kind:
 *
 * - a person's typed message (kind `user`): the message whole, content and
 *   annotations, since editing it sends back what the row holds;
 * - a person's `slack` or `external` message: only what its bubble draws;
 * - Traycer's own request answer: identity only;
 * - any other agent's message: its sender and time, its text marked left out;
 * - one under a request answer's id, or a person-sent `agent` kind: `null`,
 *   the row is sent whole.
 */

import { beforeEach, describe, expect, it } from "vitest";
import { TRAYCER_SYSTEM_SENDER_AGENT_ID } from "@traycer/protocol/host/agent/system-sender";
import { personRecordCopy as personRecordCopyOrNull } from "@traycer/protocol/persistence/chat-transcript/focused-copies";
import {
  isTextLeftOut,
  richTextCopy,
} from "@traycer/protocol/persistence/chat-transcript/focused-rich-text";
import { messageSchema } from "@traycer/protocol/persistence/epic/messages";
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

    if (linked.message.kind !== "slack") throw new Error("expected Slack");
    const unnamed = personRecordCopy({
      ...linked,
      message: {
        ...linked.message,
        author: {
          ...linked.message.author,
          displayName: linked.message.author.slackUserId,
        },
      },
    });
    expect(unnamed.message).toMatchObject({
      author: { displayName: null, slackUserId: "-", traycerUserId: "u1" },
    });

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

  it("serves a person's typed message whole, and strips sessionAnchor and private record fields", () => {
    const content = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { draft: "kept-attr" },
          content: [{ type: "text", text: "Hello there" }],
        },
        { type: "unknownWidget", attrs: { note: "kept-node" } },
      ],
    };
    const message = {
      kind: "user",
      content,
      browserAnnotations: [
        canvasAnnotationRaw("c-whole", {
          boardPath: "boards/Home",
          comment: "kept-comment",
          elements: [],
        }),
      ],
    };
    const record = userMessageWith("m-person-1", PERSON_SENDER, content, {
      message,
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
    // The edit box sends back what the row holds, so nothing may be dropped.
    expect(copy.message).toEqual(record.message);

    const json = JSON.stringify(copy);
    for (const marker of [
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
        workerAnswer: { chatId: "worker", sendId: "send" },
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
      workerAnswer: { chatId: "worker", sendId: "send" },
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

  it("marks another agent's text left out, apart from an empty message", () => {
    const reply = { expectsReply: true, responseId: "r1" };
    const record = userMessageWith(
      "m-agent",
      {
        type: "agent",
        harnessId: "claude",
        agentId: "agent-1",
        displayName: "Bot",
        reply,
        inReplyTo: null,
      },
      helloContent,
      {
        message: {
          kind: "agent",
          content: helloContent,
          fromAgentId: "agent-1",
          senderTitle: "Bot",
          senderHarnessId: "claude",
          reply,
        },
      },
    );
    const copy = assertParsesAsUserMessage(personRecordCopy(record));

    expect(isTextLeftOut(copy.message.content)).toBe(true);
    expect(isTextLeftOut({ type: "doc" })).toBe(false);
    expect(copy.sender).toMatchObject({ type: "agent", agentId: "agent-1" });
    expect(copy.timestamp).toBe(record.timestamp);
    expect(JSON.stringify(copy)).not.toContain("hello");
  });

  it("copies a system agent message that is not a request answer without its text", () => {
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
    const copy = assertParsesAsUserMessage(personRecordCopy(record));
    expect(copy.messageId).toBe("notice:1");
    expect(copy.message.content).toEqual({ type: "doc" });
    expect(JSON.stringify(copy)).not.toContain("hello");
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
    expect(copy.message.content).toEqual(content);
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
