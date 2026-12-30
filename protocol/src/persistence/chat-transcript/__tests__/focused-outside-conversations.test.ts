import { beforeEach, describe, expect, it } from "vitest";
import { buildRowSkeleton } from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import {
  focusedTurnBody,
  type FocusedTurnBody,
} from "@traycer/protocol/persistence/chat-transcript/focused-body";
import { focusedRowClasses } from "@traycer/protocol/persistence/chat-transcript/focused-classes";
import { personRecordCopy } from "@traycer/protocol/persistence/chat-transcript/focused-copies";
import { richTextCopy } from "@traycer/protocol/persistence/chat-transcript/focused-rich-text";
import { projectTranscriptRows } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import type { OpenContentBlock } from "@traycer/protocol/persistence/epic/open-harness-records";
import {
  connectorLineSchema,
  externalMessageEventSchema,
  RECEIVED_TRIGGERS_MAX,
} from "@traycer/protocol/persistence/epic/outside-conversation";
import {
  EXTERNAL_MESSAGE,
  STAMPS,
} from "../../../host/agent/gui/__tests__/outside-conversations-fixtures";
import {
  approval,
  assistantTurnWith,
  chat,
  PERMISSION_REQUEST_STAMP,
  PERSON_SENDER,
  resetBlockSeq,
  subagent,
  text,
  toolCall,
  userMessageWith,
  type Block,
} from "./support/focused-records";

const CHANGE = {
  provider: "sentry",
  question: "Resolve this issue?",
  subject: "CHECKOUT-42",
  url: null,
  always: { action: "resolve", label: "Always allow resolving" },
};
const LISTENING = {
  provider: "slack",
  place: STAMPS.connectorPost.place,
  thread: null,
  threadTitle: null,
  level: "everything",
  posts: { count: 200, more: true },
  receiver: { chatId: "chat-2", name: "Sentry triage" },
};

/** The bots view's copy of one bot turn made of these blocks. */
function bodyOf(blocks: Block[]): FocusedTurnBody {
  const turn = assistantTurnWith(blocks, "t-1", {});
  const messages = [turn];
  const rows = projectTranscriptRows(chat(messages, []));
  const models = focusedRowClasses(rows, messages, [], null).turns.get("t-1");
  if (models === undefined || models === "unknown") {
    throw new Error("the turn has no slice models");
  }
  const body = focusedTurnBody({
    turnKey: "t-1",
    outside: false,
    slices: rows.flatMap((row) =>
      row.source.kind === "assistant-slice" ? [row.source] : [],
    ),
    records: messages.flatMap((message) =>
      message.role === "assistant" ? [message] : [],
    ),
    steeredUsers: new Map(),
    events: [],
    models,
    live: false,
  });
  if ("declined" in body) throw new Error(`declined: ${body.declined}`);
  return body;
}

function keptBlock(body: FocusedTurnBody, blockId: string): OpenContentBlock {
  const block = body.records
    .flatMap((record) => (record.role === "assistant" ? record.blocks : []))
    .find((candidate) => candidate.blockId === blockId);
  if (block === undefined) throw new Error(`${blockId} was not kept`);
  return block;
}

function drawnIds(body: FocusedTurnBody): readonly string[] {
  return [...body.slices.values()].flatMap((slice) => slice.partIds);
}

beforeEach(() => {
  resetBlockSeq();
});

describe("what a receiver gets, on its line", () => {
  const line = {
    kind: "receiver",
    provider: "pagerduty",
    receiver: { chatId: "worker-1", name: "PagerDuty triage" },
  };

  it.each([
    { name: "a later kind", gets: { later: true } },
    { name: "no trigger", gets: [] },
    {
      name: "more triggers than a card lists",
      gets: Array.from({ length: RECEIVED_TRIGGERS_MAX + 1 }, () => "words"),
    },
  ])("reads as absent for $name, and keeps the line", ({ gets }) => {
    expect(connectorLineSchema.parse({ ...line, gets })).toEqual(line);
  });
});

describe("the bots view and conversations outside Traycer", () => {
  const { connectorPost, connectorLine, answersEvent } = STAMPS;

  it("draws a post and a quiet line, with the message each answers", () => {
    const body = bodyOf([
      toolCall({ blockId: "post", connectorPost, answersEvent }),
      toolCall({ blockId: "line", connectorLine, answersEvent }),
    ]);

    expect(drawnIds(body)).toEqual(["post", "line"]);
    expect(keptBlock(body, "post")).toMatchObject({
      connectorPost,
      answersEvent,
    });
    expect(keptBlock(body, "line")).toMatchObject({
      connectorLine,
      answersEvent,
    });
  });

  it("lifts a post and a quiet line out of a subagent's card", () => {
    const body = bodyOf([
      subagent({ blockId: "helper" }),
      toolCall({ blockId: "post", parentBlockId: "helper", connectorPost }),
      toolCall({ blockId: "line", parentBlockId: "helper", connectorLine }),
    ]);

    expect(keptBlock(body, "post")).toMatchObject({ connectorPost });
    expect(keptBlock(body, "line")).toMatchObject({ connectorLine });
  });

  it.each([
    { key: "change", value: CHANGE },
    { key: "listening", value: LISTENING },
  ])("draws a call whose request has $key as a card", ({ key, value }) => {
    const request = {
      ...PERMISSION_REQUEST_STAMP,
      [key]: value,
      answersEvent,
    };
    const body = bodyOf([toolCall({ blockId: "asked", request })]);

    expect(drawnIds(body)).toEqual(["asked"]);
    expect(keptBlock(body, "asked")).toMatchObject({ request });
  });

  it("keeps a decided approval's change, its answered message and who answered", () => {
    const request = {
      ...PERMISSION_REQUEST_STAMP,
      change: CHANGE,
      listening: LISTENING,
      answersEvent,
      settlement: {
        outcome: "allowedOnce",
        at: 2,
        by: "member",
        answers: [],
        note: null,
        byName: "Mia Chen",
        byUserId: "user-mia",
      },
    };
    const body = bodyOf([
      approval({
        blockId: "approval",
        decision: { approved: true, reason: null },
        request,
      }),
    ]);

    expect(keptBlock(body, "approval")).toMatchObject({ request });
  });

  it("draws a text, whole, only when it answers an outside message", () => {
    const words = "The checkout fix is deployed.";
    const answering = bodyOf([
      text({ blockId: "said", text: words, answersEvent }),
    ]);
    const unprompted = bodyOf([text({ blockId: "said", text: words })]);

    expect(drawnIds(answering)).toEqual(["said"]);
    expect(keptBlock(answering, "said")).toMatchObject({
      text: words,
      answersEvent,
    });
    expect(drawnIds(unprompted)).toEqual([]);
  });

  it.each([
    [
      "GitLab issue",
      { event: { ...EXTERNAL_MESSAGE.event, facts: ["Issue opened"] } },
      "unknown",
      false,
    ],
    [
      "webhook",
      {
        webhook: {
          bindingId: "ab67fe41-2b69-4028-960e-fa29ee903a5e",
          name: "Alerts",
          title: null,
          fields: [],
          raw: "{}",
          cut: false,
          test: false,
        },
      },
      "unknown",
      false,
    ],
    ["delivery without a place", { place: undefined }, "unknown", false],
    ["reaction", { note: EXTERNAL_MESSAGE.note }, "unknown", false],
    ["place comment", {}, "active", false],
    ["finished place comment", { ended: true }, "ended", false],
    ["direct reply route", { replyable: true }, "active", true],
  ] as const)(
    "projects the tracked activity of a %s",
    (_, fields, activity, replyable) => {
      const row = userMessageWith(
        "m-ext",
        PERSON_SENDER,
        EXTERNAL_MESSAGE.content,
        {
          message: {
            ...EXTERNAL_MESSAGE,
            sender: { provider: "gitlab", displayName: "Priya" },
            replyable: false,
            note: undefined,
            event: undefined,
            ended: undefined,
            ...fields,
          },
        },
      );
      expect(
        buildRowSkeleton(chat([row], []), () => "", null)[0].outside,
      ).toMatchObject({ kind: "arrival", activity, replyable });
    },
  );

  it("keeps an external message's place, note, event and end", () => {
    const copy = personRecordCopy(
      userMessageWith("m-ext", PERSON_SENDER, EXTERNAL_MESSAGE.content, {
        message: EXTERNAL_MESSAGE,
      }),
    );

    expect(copy?.message).toEqual({
      kind: "external",
      content: richTextCopy(EXTERNAL_MESSAGE.content),
      sender: {
        displayName: EXTERNAL_MESSAGE.sender.displayName,
        provider: EXTERNAL_MESSAGE.sender.provider,
        detail: EXTERNAL_MESSAGE.sender.detail,
      },
      replyable: false,
      late: false,
      deliveryId: EXTERNAL_MESSAGE.deliveryId,
      place: EXTERNAL_MESSAGE.place,
      note: EXTERNAL_MESSAGE.note,
      event: EXTERNAL_MESSAGE.event,
      ended: true,
    });
  });

  it("removes a saved account id from both names before dropping it from the copy", () => {
    const { sender, place, content } = EXTERNAL_MESSAGE;
    const copy = personRecordCopy(
      userMessageWith("m-ext", PERSON_SENDER, content, {
        message: {
          ...EXTERNAL_MESSAGE,
          sender: { ...sender, displayName: sender.accountId },
          place: { ...place, kind: "direct", name: sender.accountId },
        },
      }),
    );
    expect(copy?.message).toMatchObject({
      sender: { displayName: null },
      place: { name: "Slack" },
    });
  });

  it("keeps that an event waited where nobody knows since when", () => {
    const waited = { computer: "Sam's Mac", offAt: null, onAt: 3000 };
    const event = externalMessageEventSchema.parse({
      ...EXTERNAL_MESSAGE.event,
      waited,
    });

    const copy = personRecordCopy(
      userMessageWith("m-ext", PERSON_SENDER, EXTERNAL_MESSAGE.content, {
        message: { ...EXTERNAL_MESSAGE, event },
      }),
    );

    expect(copy?.message).toMatchObject({ event: { waited } });
  });

  it.each([
    { kind: "events_ended", reason: "webhook_off", at: 1_767_225_600_000 },
    { kind: "account_changed", from: "acme", to: "globex" },
  ] as const)("keeps all of a $kind note", (note) => {
    const copy = personRecordCopy(
      userMessageWith("m-ext", PERSON_SENDER, EXTERNAL_MESSAGE.content, {
        message: { ...EXTERNAL_MESSAGE, note },
      }),
    );

    expect(copy?.message).toHaveProperty("note", note);
  });
});
