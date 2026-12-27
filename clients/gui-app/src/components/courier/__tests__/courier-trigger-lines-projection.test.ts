import { describe, expect, it } from "vitest";
import type { ConnectorLine } from "@traycer/protocol/persistence/epic/outside-conversation";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import { personSend } from "@/components/courier/__tests__/courier-person-send-fixture";
import { projectCourierTranscript } from "@/components/courier/courier-transcript-projection";
import type { MessageSegment, ToolSegment } from "@/stores/composer/chat-store";

const WATCHING: ConnectorLine = {
  kind: "watching",
  provider: "sentry",
  bindingId: "binding-1",
  line: "Watching new issues in Sentry",
};

const RECEIVER: ConnectorLine = {
  kind: "receiver",
  provider: "sentry",
  receiver: { chatId: "worker-1", name: "Sentry triage" },
};

const CHANGED: ConnectorLine = {
  kind: "changed",
  provider: "sentry",
  outcome: "done",
  line: "Resolved PAYMENTS-1",
  url: null,
  always: null,
};

function call(
  id: string,
  connectorLine: ConnectorLine,
  startedAt: number,
): ToolSegment {
  return {
    ...personSend(id, "", startedAt),
    toolName: "traycer_propose_trigger",
    agentMessageSend: null,
    connectorLine,
  };
}

/** The ids of one turn's drawn segments, in the order the bot view draws them. */
function drawnOrder(
  segments: ReadonlyArray<MessageSegment>,
): ReadonlyArray<string> {
  return projectCourierTranscript({
    messages: [{ ...makeMessage(1, "assistant"), segments }],
    judgingApprovalIds: new Set(),
    exchangePeers: new Map(),
  }).flatMap((row) => row.segments.map((segment) => segment.id));
}

describe("where the bot view puts the line about a trigger", () => {
  const card: MessageSegment = {
    id: "browser",
    kind: "text",
    markdown: "Browser · Primary",
    isStreaming: false,
    browserSession: {
      hostId: "studio",
      sessionId: "trail",
      tabId: "map",
      profile: "primary",
    },
  };

  it("keeps a trigger in place when only a browser card follows", () => {
    expect(drawnOrder([call("watching", WATCHING, 10), card])).toEqual([
      "watching",
      "browser",
    ]);
  });

  it("waits past a browser card for the next reply", () => {
    expect(
      drawnOrder([
        call("watching", WATCHING, 10),
        card,
        personSend("reply", "Done", 20),
      ]),
    ).toEqual(["browser", "reply", "watching"]);
  });

  it.each([
    ["what the bot listens to", WATCHING],
    ["who gets a service's events", RECEIVER],
  ])("stands the line about %s under the reply after it", (_case, line) => {
    expect(
      drawnOrder([call("trigger", line, 10), personSend("reply", "Done", 20)]),
    ).toEqual(["reply", "trigger"]);
  });

  it("stands under the first reply after the call, not the last", () => {
    expect(
      drawnOrder([
        call("trigger", WATCHING, 10),
        personSend("first", "Done", 20),
        personSend("second", "Anything else?", 30),
      ]),
    ).toEqual(["first", "trigger", "second"]);
  });

  it("keeps the order of two lines waiting for one reply", () => {
    expect(
      drawnOrder([
        call("receiver", RECEIVER, 10),
        call("watching", WATCHING, 20),
        personSend("reply", "Done", 30),
      ]),
    ).toEqual(["reply", "receiver", "watching"]);
  });

  it("leaves a line called after the last reply where its call is", () => {
    expect(
      drawnOrder([
        call("early", RECEIVER, 10),
        personSend("reply", "Setting it up", 20),
        call("late", WATCHING, 30),
      ]),
    ).toEqual(["reply", "early", "late"]);
  });

  it("leaves the line of a change where the change was made", () => {
    expect(
      drawnOrder([
        call("change", CHANGED, 10),
        personSend("reply", "Done", 20),
      ]),
    ).toEqual(["change", "reply"]);
  });
});
