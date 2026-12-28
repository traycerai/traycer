import type { OutsidePlace } from "../../epic/outside-conversation";
import { describe, expect, it } from "vitest";
import {
  rowSkeletonEntrySchemaV176,
  type OutsideArrival,
  type OutsidePost,
  type OutsideRow,
  type RowSkeletonEntry,
} from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import {
  outsidePost,
  outsideBlockDisposition,
  outsideBlockRows,
  outsideTurnStopped,
  type OutsideBlock,
} from "@traycer/protocol/persistence/chat-transcript/outside-activity";
import { skeletonResumeBlockDigest } from "@traycer/protocol/persistence/chat-transcript/skeleton-resume";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import {
  buildRowSkeleton,
  transcriptPreviewProjection,
} from "../build-skeleton";
import { planAssistantTurnRows } from "../row-projection";
import { messageSchema } from "../../epic/messages";
import {
  EXTERNAL_MESSAGE,
  STAMPS,
  externalRow,
} from "../../../host/agent/gui/__tests__/outside-conversations-fixtures";
import { contentBlockSchema } from "@traycer/protocol/persistence/epic/content-blocks";
import { chatEventSchema } from "@traycer/protocol/persistence/epic/chat-events";

function entry(outside: OutsideRow): RowSkeletonEntry {
  return {
    rowId: "assistant:turn-1",
    createdAt: 10,
    role: "assistant",
    byteLength: 32,
    bodyDigest: "body-stays-the-same",
    outside,
  };
}

const post: OutsidePost = {
  blockId: "post-1",
  provider: "slack",
  placeId: "channel-1",
  name: "#eng",
  conversation: "thread-1",
  status: "posted",
  answers: "event-1",
  at: 12,
};
const checkingPost: OutsidePost = { ...post, status: "checking" };
const incidentState = { id: "incident-1", resolved: false, at: 10 };

const incident: OutsideArrival = {
  kind: "arrival",
  messageId: "incident-1",
  provider: "pagerduty",
  placeId: "service-1",
  name: "Payments",
  conversation: "incident-1",
  category: "incident",
  count: 1,
  replyable: true,
  activity: "ended",
  incidents: [incidentState],
};

describe("outside activity index records", () => {
  it("folds only a confirmed skippable person post from an outside-only turn", () => {
    const send: OutsideBlock = {
      type: "tool_call",
      status: "completed",
      error: null,
      agentMessageSend: { receiverAgentId: COURIER_PERSON_RECIPIENT },
      reading: "skippable",
      externalReply: { status: "posted" },
    };

    expect(outsideBlockDisposition(send, true)).toBe("fold");
    const { reading: _reading, ...oldSend } = send;
    expect(outsideBlockDisposition(oldSend, true)).toBe("end");
    expect(outsideBlockDisposition({ ...send, reading: "unknown" }, true)).toBe(
      "end",
    );
    expect(outsideBlockDisposition(send, false)).toBe("end");
  });

  it("keeps ordinary context quiet and ends at a plan or approval", () => {
    expect(outsideBlockDisposition({ type: "text" }, false)).toBe("quiet");
    expect(outsideBlockDisposition({ type: "approval" }, true)).toBe("end");
    expect(outsideBlockDisposition({ type: "plan" }, true)).toBe("end");
  });

  it("keeps a stopped outside turn as a full boundary", () => {
    const stopped = chatEventSchema.parse({
      eventId: "stop-1",
      type: "turn.stopped",
      timestamp: 4,
      clientActionId: null,
      actor: null,
      message: "Stopped.",
      turnId: "turn-1",
      messageId: "event-1",
      queueItemId: null,
      approvalId: null,
      blockId: null,
      severity: "info",
      metadata: null,
    });

    expect(outsideTurnStopped([stopped])).toBe(true);
  });

  it("keeps a child reply's pre-steer card home while preserving its original slice", () => {
    const card = contentBlockSchema.parse({
      blockId: "card-1",
      status: "completed",
      timestamp: 1,
      type: "tool_call",
      toolName: "traycer_post",
      error: null,
    });
    const steer = contentBlockSchema.parse({
      blockId: "steer-1",
      status: "completed",
      timestamp: 2,
      type: "steer",
      queueItemId: "queue-1",
      messageId: "person-1",
      content: { type: "doc" },
      sender: null,
    });
    const childReply = contentBlockSchema.parse({
      blockId: "child-reply-1",
      status: "completed",
      timestamp: 3,
      type: "text",
      text: "The post is confirmed.",
      providerNotice: null,
      parentBlockId: "card-1",
    });
    const blocks = [card, steer, childReply];
    const plan = planAssistantTurnRows(blocks);
    const blockRows = outsideBlockRows("turn-1", blocks, plan);

    expect(blockRows.get("card-1")).toBe("assistant:turn-1:part:0");
    expect(blockRows.get("child-reply-1")).toBe("assistant:turn-1:part:1");
  });

  it("reads old rows and drops an unknown outside value", () => {
    const old = {
      rowId: "user-1",
      createdAt: 10,
      role: "user",
      byteLength: 8,
      bodyDigest: "old-body",
    };
    expect(rowSkeletonEntrySchemaV176.parse(old)).toEqual(old);
    expect(
      rowSkeletonEntrySchemaV176.parse({ ...old, outside: { kind: "future" } }),
    ).toEqual(old);
  });

  it("preserves the conditional prose marker and invalidates a changed resume prefix", () => {
    const draft = entry({
      kind: "work",
      outsideOnly: true,
      target: "ask",
      proseOnly: true,
    });
    const visible = entry({ kind: "work", outsideOnly: true, target: "ask" });
    const parsed = rowSkeletonEntrySchemaV176.parse(draft);
    expect(skeletonResumeBlockDigest([parsed])).not.toBe(
      skeletonResumeBlockDigest([visible]),
    );
  });

  it("changes the resume digest for late post and incident updates without a new body", () => {
    const posted = entry({ kind: "work", outsideOnly: true, posts: [post] });
    const checking = entry({
      kind: "work",
      outsideOnly: true,
      posts: [checkingPost],
    });
    const unresolved = entry(incident);
    const resolved = entry({
      ...incident,
      incidents: [{ ...incidentState, resolved: true, at: 20 }],
    });

    expect(skeletonResumeBlockDigest([posted])).not.toBe(
      skeletonResumeBlockDigest([checking]),
    );
    expect(skeletonResumeBlockDigest([unresolved])).not.toBe(
      skeletonResumeBlockDigest([resolved]),
    );
  });

  it("keeps saved Slack ids out of direct conversation titles for both arrivals and posts", () => {
    const { note: _note, event: _event, ...arrival } = EXTERNAL_MESSAGE;
    const id = "UWRITER9";
    const direct = {
      id: "D1",
      name: id,
      kind: "direct",
    } satisfies OutsidePlace;
    const message = messageSchema.parse(
      externalRow({
        ...arrival,
        sender: { ...arrival.sender, displayName: id, accountId: id },
        place: { ...arrival.place, ...direct },
      }),
    );
    const [row] = buildRowSkeleton(
      { messages: [message], events: [], activeTurnId: null, chatId: "chat-1" },
      transcriptPreviewProjection,
      null,
    );
    expect(row?.outside).toMatchObject({ kind: "arrival", name: "Slack" });
    const post = { ...STAMPS.connectorPost, files: [], place: direct };
    expect(outsidePost(post, "post", 3, undefined).name).toBe("Slack");
    expect(
      outsidePost(
        { ...post, place: { ...direct, name: "Mia Chen" } },
        "post",
        3,
        undefined,
      ).name,
    ).toBe("Mia Chen");
  });

  it("indexes retried delivery ids and includes them in the resume digest", () => {
    const { note: _note, event: _event, ...arrival } = EXTERNAL_MESSAGE;
    const retried = messageSchema.parse(
      externalRow({
        ...arrival,
        deliveryId: "delivery-original",
        ended: true,
      }),
    );
    const [row] = buildRowSkeleton(
      {
        messages: [{ ...retried, messageId: "retry-row" }],
        events: [],
        activeTurnId: null,
        chatId: "chat-1",
      },
      transcriptPreviewProjection,
      null,
    );
    if (!row) throw new Error("Missing retried row skeleton entry");
    const outside = row?.outside;
    expect(outside).toMatchObject({
      kind: "arrival",
      messageId: "retry-row",
      deliveryId: "delivery-original",
      activity: "ended",
    });
    if (!outside || outside.kind !== "arrival")
      throw new Error("Missing retried arrival in row skeleton");
    const parsed = rowSkeletonEntrySchemaV176.parse(row);
    expect(parsed.outside).toEqual(outside);

    const withoutDelivery = {
      ...row,
      outside: { ...outside, deliveryId: undefined },
    };
    expect(skeletonResumeBlockDigest([row])).not.toBe(
      skeletonResumeBlockDigest([withoutDelivery]),
    );

    const ordinary = messageSchema.parse(
      externalRow({ ...arrival, deliveryId: "ordinary-row" }),
    );
    const [ordinaryRow] = buildRowSkeleton(
      {
        messages: [{ ...ordinary, messageId: "ordinary-row" }],
        events: [],
        activeTurnId: null,
        chatId: "chat-1",
      },
      transcriptPreviewProjection,
      null,
    );
    expect(ordinaryRow?.outside).not.toHaveProperty("deliveryId");
  });

  it("measures the serialized size of 20,000 outside rows", () => {
    const { note: _note, event: _event, ...arrival } = EXTERNAL_MESSAGE;
    const base = messageSchema.parse(externalRow(arrival));
    const messages = Array.from({ length: 20_000 }, (_, index) => ({
      ...base,
      messageId: `connector-delivery:${String(index).padStart(36, "0")}`,
      timestamp: 1_780_000_000_000 + index,
    }));
    const rows = buildRowSkeleton(
      { messages, events: [], activeTurnId: null, chatId: "chat-1" },
      transcriptPreviewProjection,
      null,
    );
    expect(rows).toHaveLength(messages.length);
    expect(rows.every((row) => row.outside?.kind === "arrival")).toBe(true);
    const byteLength = new TextEncoder().encode(
      JSON.stringify(rows),
    ).byteLength;
    expect(byteLength).toBeLessThan(10 * 1024 * 1024);
  });
});
