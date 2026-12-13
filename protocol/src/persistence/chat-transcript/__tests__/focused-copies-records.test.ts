/**
 * Field spec — what each bots-view card reads, and what each record copy keeps:
 *
 * - Person row (`personRecordCopy`):
 *   - `sender`: user `{ type, userId }`; agent keeps `type`, `harnessId`, and
 *     `agentId`, with `displayName: null`, `reply: { expectsReply: false }`,
 *     and `inReplyTo: null`.
 *   - `message`:
 *     - user: rebuilt `content` nodes and attrs, plus filtered browser/canvas
 *       annotations.
 *     - slack: rebuilt `content`, `author`, and omitted file names; `ts` `"-"`,
 *       `trigger` `"mention"`, `followUp` `false`, and each omission's `reason`
 *       `"not_retrieved"`.
 *     - agent: empty `content` of the same kind, with neutral reply routing.
 *   - `sessionAnchor` is `null`; `spoken`, `conversationRequest`,
 *     `questionAnswers`, and `repliesTo` are `undefined`.
 * - Request answer (`requestAnswerRecordCopy`):
 *   same as `personRecordCopy` with a neutral payload of the record's own kind.
 * - Assistant envelope (`assistantEnvelopeCopy`):
 *   - `sender`: keeps `type`, `harnessId`, `agentId`, and `displayName`;
 *     `reply` is `{ expectsReply: false }` and `inReplyTo` is `null`.
 *   - `blocksVersion` is `undefined`; `imageResolutions` is `[]`.
 *   - `usage`: keeps only `costUsd`; `inputTokens`, `outputTokens`, and
 *     `totalTokens` are `0`, and optional token counts are `undefined`.
 *   - `turnProfile` rebuilt by value; `envCredentialVar` kept only when it
 *     matches the bare variable name pattern.
 */

import { beforeEach, describe, expect, it } from "vitest";
import {
  assistantEnvelopeCopy,
  personRecordCopy,
  requestAnswerRecordCopy,
} from "@traycer/protocol/persistence/chat-transcript/focused-copies";
import {
  AGENT_SENDER,
  assistantTurnWith,
  PERSON_SENDER,
  resetBlockSeq,
  sendToPerson,
  sessionAnchor,
  SYSTEM_AGENT_SENDER,
  userMessageWith,
} from "./support/focused-records";

function sortedJsonKeys(value: unknown): readonly string[] {
  const parsed: unknown = JSON.parse(JSON.stringify(value));
  if (typeof parsed !== "object" || parsed === null) {
    throw new Error("expected JSON object");
  }
  return Object.keys(parsed).sort();
}

const ZERO_BOX = {
  x: 10,
  y: 20,
  width: 100,
  height: 40,
  top: 20,
  right: 110,
  bottom: 60,
  left: 10,
};

beforeEach(() => {
  resetBlockSeq();
});

describe("focused-copies records", () => {
  it("drops private fields and spoken on personRecordCopy, and strips agent sender displayName/inReplyTo/reply on requestAnswerRecordCopy", () => {
    const person = userMessageWith(
      "m-person",
      PERSON_SENDER,
      {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "hi" }] },
        ],
      },
      {
        spoken: true,
        sessionAnchor: sessionAnchor({
          sessionId: "PRIVATE-MARKER-5",
          sessionWorkspaceSnapshot: {
            workspaceKind: "session-snapshot",
            primaryWorkspace: "PRIVATE-MARKER-6",
            secondaryWorkspaces: [],
          },
        }),
        conversationRequest: {
          requestId: "PRIVATE-MARKER-7",
          resolvedAt: null,
          resolvedByMessageId: null,
        },
        questionAnswers: {
          questionMessageId: "m-q",
          answers: [
            {
              questionIndex: 0,
              question: "PRIVATE-MARKER-8",
              answer: "PRIVATE-MARKER-9",
              skipped: false,
            },
          ],
        },
        repliesTo: "PRIVATE-MARKER-10",
      },
    );
    const personCopy = personRecordCopy(person);
    expect(personCopy.spoken).toBeUndefined();
    const personJson = JSON.stringify(personCopy);
    expect(personJson).not.toContain("spoken");
    for (let i = 5; i <= 10; i += 1) {
      expect(personJson).not.toContain(`PRIVATE-MARKER-${i}`);
    }

    const answer = userMessageWith(
      "request-answer:q1",
      {
        ...SYSTEM_AGENT_SENDER,
        displayName: "MARKER-ANSWER-DISPLAY",
        inReplyTo: "MARKER-ANSWER-IN-REPLY",
        reply: { expectsReply: true, responseId: "MARKER-ANSWER-RESP" },
      },
      {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "PRIVATE-MARKER-11" }],
          },
        ],
      },
      { spoken: true },
    );
    const answerCopy = requestAnswerRecordCopy(answer);
    expect(answerCopy.spoken).toBeUndefined();
    expect(answerCopy.message).toEqual({
      kind: "agent",
      content: { type: "doc" },
      fromAgentId: "traycer:system",
      senderTitle: null,
      senderHarnessId: null,
      reply: { expectsReply: false },
    });
    expect(answerCopy.sender).toEqual({
      type: "agent",
      harnessId: "claude",
      agentId: "traycer:system",
      displayName: null,
      reply: { expectsReply: false },
      inReplyTo: null,
    });
    const answerJson = JSON.stringify(answerCopy);
    expect(answerJson).not.toContain("PRIVATE-MARKER-11");
    expect(answerJson).not.toContain("MARKER-ANSWER-DISPLAY");
    expect(answerJson).not.toContain("MARKER-ANSWER-IN-REPLY");
    expect(answerJson).not.toContain("MARKER-ANSWER-RESP");
    expect(answerJson).not.toContain("spoken");
  });

  it("rebuilds personRecordCopy sender, message, content nodes, and node attrs by value", () => {
    const person = userMessageWith(
      "m-deep",
      PERSON_SENDER,
      {
        type: "doc",
        content: [
          {
            type: "paragraph",
            attrs: { align: "left" },
            content: [{ type: "text", text: "hello" }],
          },
        ],
      },
      {},
    );
    const copy = personRecordCopy(person);

    expect(copy.sender).not.toBe(person.sender);
    expect(copy.message).not.toBe(person.message);
    expect(copy.message.content).not.toBe(person.message.content);

    const origNode = person.message.content.content?.[0];
    const copyNode = copy.message.content.content?.[0];
    if (
      origNode === undefined ||
      copyNode === undefined ||
      origNode.attrs === undefined ||
      copyNode.attrs === undefined
    ) {
      throw new Error("expected paragraph node with attrs");
    }
    expect(copyNode).not.toBe(origNode);
    expect(copyNode.attrs).not.toBe(origNode.attrs);

    origNode.attrs["align"] = "mutated";
    expect(copyNode.attrs["align"]).toBe("left");
  });

  it("strips browser annotation page URLs, titles, origins, and elements while keeping tab, session, comment, counts, and imageHash", () => {
    const person = userMessageWith(
      "m-browser-ann",
      PERSON_SENDER,
      { type: "doc" },
      {
        message: {
          kind: "user",
          content: { type: "doc" },
          browserAnnotations: [
            {
              kind: "browser-annotation",
              annotationId: "ann-b1",
              tabId: "tab-1",
              sessionId: "sess-1",
              origin: "https://MARKER-ORIGIN.example",
              pageUrl: "https://MARKER-URL.example/secret",
              pageTitle: "MARKER-PAGE-TITLE",
              capturedAt: 42,
              comment: "Fix padding",
              counts: { elements: 1, regions: 2, strokes: 3 },
              elements: [
                {
                  selector: "#MARKER-BROWSER-SELECTOR",
                  tagName: "button",
                  elementId: "btn-1",
                  classNames: ["primary"],
                  textPreview: "Click",
                  ariaRole: "button",
                  accessibleName: "Submit",
                  boundingBox: ZERO_BOX,
                  computedStyles: [{ property: "color", value: "red" }],
                },
              ],
              imageFileName: "MARKER-IMG-FILE.png",
              imageHash: "a".repeat(64),
              droppedElementCount: 1,
            },
          ],
        },
      },
    );

    const copy = personRecordCopy(person);
    if (copy.message.kind !== "user") {
      throw new Error("expected user message");
    }
    const ann = copy.message.browserAnnotations[0];
    if (ann === undefined || !("tabId" in ann)) {
      throw new Error("expected browser annotation");
    }
    expect(ann.annotationId).toBe("ann-b1");
    expect(ann.tabId).toBe("tab-1");
    expect(ann.sessionId).toBe("sess-1");
    expect(ann.comment).toBe("Fix padding");
    expect(ann.counts).toEqual({ elements: 1, regions: 2, strokes: 3 });
    expect(ann.imageHash).toBe("a".repeat(64));
    expect(ann.droppedElementCount).toBe(1);
    expect(ann.origin).toBe("");
    expect(ann.pageUrl).toBe("");
    expect(ann.pageTitle).toBe("");
    expect(ann.elements).toEqual([]);
    expect(ann.imageFileName).toBe("-");

    const json = JSON.stringify(copy);
    expect(json).not.toContain("MARKER-ORIGIN");
    expect(json).not.toContain("MARKER-URL");
    expect(json).not.toContain("MARKER-PAGE-TITLE");
    expect(json).not.toContain("MARKER-BROWSER-SELECTOR");
    expect(json).not.toContain("MARKER-IMG-FILE");
  });

  it("keeps canvas boardPath and first element quote/name/preview while neutralizing other canvas fields and dropping second elements", () => {
    const person = userMessageWith(
      "m-canvas-ann",
      PERSON_SENDER,
      { type: "doc" },
      {
        message: {
          kind: "user",
          content: { type: "doc" },
          browserAnnotations: [
            {
              kind: "browser-annotation",
              annotationId: "ann-c1",
              source: {
                kind: "canvas",
                artifactId: "MARKER-CANVAS-ART-ID",
                boardPath: "boards/home",
                canvasPage: "MARKER-CANVAS-PAGE",
                artifactTitle: "MARKER-CANVAS-TITLE",
              },
              capturedAt: 99,
              comment: "Tighten copy",
              counts: { elements: 2, regions: 0, strokes: 0 },
              elements: [
                {
                  selector: ".MARKER-FIRST-SELECTOR",
                  tagName: "p",
                  elementId: "p-1",
                  classNames: ["MARKER-FIRST-CLASS"],
                  textPreview: "First preview",
                  ariaRole: "paragraph",
                  accessibleName: "First name",
                  boundingBox: ZERO_BOX,
                  computedStyles: [],
                  sourceRange: null,
                  tid: null,
                  textRange: { start: 0, end: 11, quote: "First quote" },
                },
                {
                  selector: ".second",
                  tagName: "p",
                  elementId: "p-2",
                  classNames: [],
                  textPreview: "Second preview",
                  ariaRole: null,
                  accessibleName: "Second name",
                  boundingBox: ZERO_BOX,
                  computedStyles: [],
                  sourceRange: null,
                  tid: null,
                  textRange: {
                    start: 0,
                    end: 20,
                    quote: "MARKER-SECOND-QUOTE",
                  },
                },
              ],
              imageFileName: "MARKER-CANVAS-IMG.png",
              imageHash: "b".repeat(64),
              droppedElementCount: 0,
            },
          ],
        },
      },
    );

    const copy = personRecordCopy(person);
    if (copy.message.kind !== "user") {
      throw new Error("expected user message");
    }
    const ann = copy.message.browserAnnotations[0];
    if (ann === undefined || "tabId" in ann) {
      throw new Error("expected canvas annotation");
    }
    expect(ann.source).toEqual({
      kind: "canvas",
      artifactId: "-",
      boardPath: "boards/home",
      canvasPage: null,
      artifactTitle: "",
    });
    expect(ann.elements).toHaveLength(1);
    const first = ann.elements[0];
    expect(first?.selector).toBe("");
    expect(first?.classNames).toEqual([]);
    expect(first?.textPreview).toBe("First preview");
    expect(first?.accessibleName).toBe("First name");
    expect(first?.textRange).toEqual({
      start: 0,
      end: 11,
      quote: "First quote",
    });

    const json = JSON.stringify(copy);
    expect(json).not.toContain("MARKER-CANVAS-ART-ID");
    expect(json).not.toContain("MARKER-CANVAS-PAGE");
    expect(json).not.toContain("MARKER-CANVAS-TITLE");
    expect(json).not.toContain("MARKER-FIRST-SELECTOR");
    expect(json).not.toContain("MARKER-FIRST-CLASS");
    expect(json).not.toContain("MARKER-SECOND-QUOTE");
    expect(json).not.toContain("MARKER-CANVAS-IMG");
  });

  it("neutralizes Slack ts/trigger/followUp/omission reason while rebuilding author and omitted file names, and empties agent-kind person rows", () => {
    const slack = userMessageWith(
      "m-slack",
      PERSON_SENDER,
      { type: "doc" },
      {
        message: {
          kind: "slack",
          content: {
            type: "doc",
            content: [
              { type: "paragraph", content: [{ type: "text", text: "ping" }] },
            ],
          },
          author: {
            displayName: "Ada",
            slackUserId: "U123",
            traycerUserId: "u-ada",
          },
          ts: "1700000000.999999",
          trigger: "dm",
          followUp: true,
          omitted: [{ fileName: "spec.pdf", reason: "unsupported_type" }],
        },
      },
    );
    const slackCopy = personRecordCopy(slack);
    if (slack.message.kind !== "slack" || slackCopy.message.kind !== "slack") {
      throw new Error("expected slack message");
    }
    expect(slackCopy.message.author).toEqual(slack.message.author);
    expect(slackCopy.message.author).not.toBe(slack.message.author);
    expect(slackCopy.message.ts).toBe("-");
    expect(slackCopy.message.trigger).toBe("mention");
    expect(slackCopy.message.followUp).toBe(false);
    expect(slackCopy.message.omitted).toEqual([
      { fileName: "spec.pdf", reason: "not_retrieved" },
    ]);
    expect(slackCopy.message.omitted).not.toBe(slack.message.omitted);
    expect(slackCopy.message.omitted[0]).not.toBe(slack.message.omitted[0]);
    slack.message.omitted.push({ fileName: "extra.bin", reason: "too_large" });
    expect(slackCopy.message.omitted).toHaveLength(1);
    const slackJson = JSON.stringify(slackCopy);
    expect(slackJson).not.toContain("1700000000.999999");
    expect(slackJson).not.toContain('"dm"');
    expect(slackJson).not.toContain("unsupported_type");

    const agentRow = userMessageWith(
      "m-agent-row",
      {
        ...AGENT_SENDER,
        displayName: "MARKER-ROW-DISPLAY",
        inReplyTo: "MARKER-ROW-IN-REPLY",
        reply: { expectsReply: true, responseId: "MARKER-AGENT-ROW-RESP" },
      },
      {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "MARKER-AGENT-ROW-TEXT" }],
          },
        ],
      },
      {},
    );
    const agentRowCopy = personRecordCopy(agentRow);
    expect(agentRowCopy.message.kind).toBe("agent");
    expect(agentRowCopy.message.content).toEqual({ type: "doc" });
    expect(agentRowCopy.sender).toEqual({
      type: "agent",
      harnessId: "claude",
      agentId: "agent-1",
      displayName: null,
      reply: { expectsReply: false },
      inReplyTo: null,
    });
    const agentRowJson = JSON.stringify(agentRowCopy);
    expect(agentRowJson).not.toContain("MARKER-ROW-DISPLAY");
    expect(agentRowJson).not.toContain("MARKER-ROW-IN-REPLY");
    expect(agentRowJson).not.toContain("MARKER-AGENT-ROW-TEXT");
    expect(agentRowJson).not.toContain("MARKER-AGENT-ROW-RESP");
  });

  it("keeps costUsd only on usage, drops sender inReplyTo and blocksVersion, validates envCredentialVar, and strips private fields on assistantEnvelopeCopy", () => {
    const valid = assistantTurnWith([], "t-valid", {
      envCredentialVar: "MY_API_KEY_1",
    });
    expect(assistantEnvelopeCopy(valid, []).envCredentialVar).toBe(
      "MY_API_KEY_1",
    );

    const badSpace = assistantTurnWith([], "t-space", {
      envCredentialVar: "has space",
    });
    expect(assistantEnvelopeCopy(badSpace, []).envCredentialVar).toBeNull();

    const tooLong = assistantTurnWith([], "t-long", {
      envCredentialVar: "A".repeat(129),
    });
    expect(assistantEnvelopeCopy(tooLong, []).envCredentialVar).toBeNull();

    const rich = assistantTurnWith([sendToPerson({ blockId: "s-1" })], "t-1", {
      blocksVersion: 777,
      sender: {
        ...AGENT_SENDER,
        displayName: "Claude Opus",
        inReplyTo: "MARKER-ENV-IN-REPLY",
        reply: { expectsReply: true, responseId: "MARKER-ENV-REPLY-RESP" },
      },
      usage: {
        inputTokens: 11111,
        outputTokens: 22222,
        totalTokens: 33333,
        cacheReadInputTokens: 44444,
        cacheCreationInputTokens: 55555,
        contextTokens: 66666,
        contextWindow: 77777,
        contextBaselineTokens: 88888,
        costUsd: 0.42,
      },
      turnProfile: {
        profileId: "prof-1",
        labelSnapshot: "Fast",
      },
      imageResolutions: [
        {
          blockId: "b-1",
          source: "PRIVATE-MARKER-12",
          canonicalSource: "PRIVATE-MARKER-12",
          state: "resolved",
          attachmentHash: "a".repeat(64),
          mediaType: "image/png",
        },
      ],
      announcement: { kind: "proposal", link: "PRIVATE-MARKER-13" },
      options: ["PRIVATE-MARKER-14"],
      question: {
        requestId: "q-1",
        questions: [
          {
            text: "PRIVATE-MARKER-15",
            options: ["yes"],
            allowFreeText: false,
            settlement: null,
          },
        ],
      },
      surface: {
        kind: "question",
        epicId: "e-1",
        hostId: "h-1",
        chatId: "c-1",
        blockId: "PRIVATE-MARKER-16",
        resolution: null,
      },
      feedbackDraft: {
        source: { hostId: "h-1", epicId: "e-1", chatId: "c-1", blockId: "b-1" },
        draft: {
          category: "tool_bug",
          toolName: "PRIVATE-MARKER-17",
          goal: "PRIVATE-MARKER-18",
          observed: "obs",
          suggestion: "sug",
          suggestDiagnostics: false,
          status: "pending",
          decidedAt: null,
          failureReason: null,
        },
      },
    });
    const envCopy = assistantEnvelopeCopy(rich, []);
    expect(envCopy.blocksVersion).toBeUndefined();
    expect(envCopy.sender).not.toBe(rich.sender);
    expect(envCopy.sender.displayName).toBe("Claude Opus");
    expect(envCopy.sender.inReplyTo).toBeNull();
    expect(envCopy.sender.reply).toEqual({ expectsReply: false });
    expect(envCopy.usage).toEqual({
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      cacheReadInputTokens: undefined,
      cacheCreationInputTokens: undefined,
      contextTokens: undefined,
      contextWindow: undefined,
      contextBaselineTokens: undefined,
      costUsd: 0.42,
    });
    expect(envCopy.usage).not.toBe(rich.usage);
    expect(sortedJsonKeys(envCopy.usage)).toEqual([
      "costUsd",
      "inputTokens",
      "outputTokens",
      "totalTokens",
    ]);
    expect(envCopy.turnProfile).toEqual(rich.turnProfile);
    expect(envCopy.turnProfile).not.toBe(rich.turnProfile);
    expect(sortedJsonKeys(envCopy.turnProfile)).toEqual([
      "labelSnapshot",
      "profileId",
    ]);

    const envJson = JSON.stringify(envCopy);
    expect(envJson).not.toContain("MARKER-ENV-IN-REPLY");
    expect(envJson).not.toContain("MARKER-ENV-REPLY-RESP");
    expect(envJson).not.toContain("blocksVersion");
    for (const tokenCount of [
      "11111",
      "22222",
      "33333",
      "44444",
      "55555",
      "66666",
      "77777",
      "88888",
    ]) {
      expect(envJson).not.toContain(tokenCount);
    }
    for (let i = 12; i <= 18; i += 1) {
      expect(envJson).not.toContain(`PRIVATE-MARKER-${i}`);
    }
  });

  it("emits only the exact allowed top-level keys for person and assistant record copies", () => {
    expect(
      sortedJsonKeys(
        personRecordCopy(
          userMessageWith("m-1", PERSON_SENDER, { type: "doc" }, {}),
        ),
      ),
    ).toEqual([
      "message",
      "messageId",
      "role",
      "sender",
      "sessionAnchor",
      "timestamp",
    ]);

    expect(
      sortedJsonKeys(
        assistantEnvelopeCopy(assistantTurnWith([], "t-1", {}), []),
      ),
    ).toEqual([
      "blocks",
      "envCredentialVar",
      "imageResolutions",
      "messageId",
      "reasoningEffort",
      "role",
      "sender",
      "serviceTier",
      "startedAt",
      "timestamp",
      "turnId",
      "usage",
    ]);
  });
});
