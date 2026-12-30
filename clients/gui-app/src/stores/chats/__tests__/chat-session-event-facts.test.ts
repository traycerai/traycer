import { expect, it, onTestFinished } from "vitest";
import { openChatSubscribeWindowedServerFrameSchemaV183 } from "@traycer/protocol/host/agent/gui/subscribe";
import type { OpenChatEvent } from "@traycer/protocol/host/agent/gui/open-harness-wire";
import { transcriptQueue } from "@/components/chat/transcript-queue";
import { selectRestorableSetupInterruption } from "../chat-session-selectors";
import {
  connect,
  createHarness,
  inIndex,
  oneRow,
  streamAt,
  viewsOf,
} from "./chat-transcript-views-harness";
import {
  CHAT_ID,
  EPIC_ID,
  OWNER_ID,
  userMessage,
} from "./held-records-host-fixture";
import { queuedPrompt } from "./reaction-store-harness";
import { turnEvent } from "./range-record-fixtures";
import { runningTurn } from "./windowed-session-fixtures";

const base = {
  epicId: EPIC_ID,
  chatId: CHAT_ID,
  hasBinaryPayload: false,
} as const;
const content = (text: string) => ({
  type: "doc" as const,
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});
function prompt(messageId: string, text: string) {
  return queuedPrompt({
    messageId,
    content: content(text),
    userId: OWNER_ID,
    status: "pending",
  });
}
const first = prompt("first", "first");
const second = prompt("second", "second");
const edited = prompt("first", "changed");
const waiting = [first, second];
const indexes = ["detailed", "focused"] as const;

function openDevice() {
  const h = createHarness("detailed", true);
  onTestFinished(() => h.handle.dispose());
  const views = viewsOf(h);
  const stream = (index: (typeof indexes)[number]) =>
    streamAt(index === "detailed" ? h.session : h.beside, -1);
  function snapshot(
    index: (typeof indexes)[number],
    items: typeof waiting,
    id: string,
  ) {
    const original = inIndex(index, oneRow("initial", 1));
    const ids = id === "initial" ? [id] : ["initial", id];
    const frame = openChatSubscribeWindowedServerFrameSchemaV183.parse({
      ...original,
      snapshot: {
        ...original.snapshot,
        queue: { status: "running", items },
        recordIndexRevision: 1,
        chatRole: { kind: "bot" },
        accessVerdict: { kind: "allowed" },
        publication: { kind: "published" },
        activeTurn: runningTurn("turn-1"),
        runStatus: "running",
        rowCount: ids.length,
        turns: ids.map((id, ordinal) => ({
          turnId: "m/" + id,
          state: "present",
          terminal: true,
          order: [{ kind: "message", id, tag: id }],
          placement: {
            epoch: 1,
            indexRevision: 1,
            rows: [{ rowId: id, ordinal, hidden: false, context: {} }],
          },
        })),
        liveTurnIds: [],
        tail: {
          ...original.snapshot.tail,
          messages: ids.map((id, i) => userMessage(id, i + 1)),
          recordTags: {
            messages: Object.fromEntries(ids.map((id) => [id, id])),
            events: {},
          },
        },
      },
    });
    if (frame.kind !== "snapshot") throw new Error("expected snapshot");
    const deliver = stream(index).callbacks.onRecordFrame;
    if (!deliver) throw new Error("expected record stream");
    deliver(frame);
  }
  for (const index of indexes) {
    if (index === "focused") views.open(index);
    connect(stream(index));
    snapshot(index, waiting, "initial");
  }
  expect(views.storeOf("focused")).not.toBe(views.storeOf("detailed"));
  const state = (index: (typeof indexes)[number]) =>
    views.storeOf(index).getState();
  const callbacks = stream("detailed").callbacks;
  function event(type: OpenChatEvent["type"], fields: Partial<OpenChatEvent>) {
    callbacks.onEventAppended({
      ...base,
      kind: "eventAppended",
      event: {
        ...turnEvent(type, "turn-1"),
        type,
        queueItemId: first.queueItemId,
        ...fields,
      },
    });
  }
  function queue(items: typeof waiting) {
    callbacks.onQueueChanged({
      ...base,
      kind: "queueChanged",
      queue: { status: "running", items },
    });
  }
  function reconnect(items: typeof waiting, id: string) {
    for (const index of indexes) {
      const current = stream(index);
      current.callbacks.onConnectionStatus("reconnecting", null, null, null);
      current.callbacks.onSubscribeAttempt?.();
      connect(current);
      snapshot(index, items, id);
    }
  }
  function check(items: typeof waiting) {
    for (const index of indexes) {
      const s = state(index);
      expect(s.transcriptWindow.turns).toBeDefined();
      expect(s.queue.items).toEqual(items);
      expect(transcriptQueue(s, s.messages).items).toEqual(items);
      expect(s.drainingQueueItems ?? []).toEqual([]);
      expect(s.events).toEqual([]);
      expect(s.transcriptWindow.liveEvents).toEqual([]);
    }
  }
  check(waiting);
  return { state, callbacks, event, queue, reconnect, snapshot, check };
}

for (const source of ["another device", "the other view"] as const) {
  for (const phase of ["before reconnect", "after reconnect"] as const) {
    it.each(["cancel", "edit", "send now", "reorder"] as const)(
      "%s from " + source + " " + phase,
      (action) => {
        const device = openDevice();
        const actor = source === "another device" ? openDevice() : device;
        if (phase === "after reconnect") {
          device.reconnect(waiting, "initial");
          device.check(waiting);
        }
        const actions = actor.state("focused");
        const id = first.queueItemId;
        let items: typeof waiting;
        let saved = "initial";
        switch (action) {
          case "cancel":
            expect(actions.queueCancel(id)).not.toBeNull();
            device.event("queue.cancelled", {});
            items = [second];
            break;
          case "edit":
            expect(actions.queueEdit(id, content("changed"))).not.toBeNull();
            device.event("queue.edited", {});
            items = [edited, second];
            break;
          case "send now": {
            expect(
              actions.queueSteerNow(id, null, false, {
                initiatorId: "tile",
                editSettings: null,
              }),
            ).not.toBeNull();
            device.event("queue.steered", {});
            const message = userMessage(first.messageId, 1);
            if (message.role !== "user") throw new Error("expected user");
            device.callbacks.onMessageAccepted({
              ...base,
              kind: "messageAccepted",
              message,
            });
            items = [second];
            saved = first.messageId;
            break;
          }
          case "reorder":
            expect(actions.queueReorder(id, null)).not.toBeNull();
            device.event("queue.reordered", {});
            items = [second, first];
            break;
        }
        device.queue(items);
        if (action === "send now") {
          for (const index of indexes) {
            const s = device.state(index);
            expect(s.messages.map((m) => m.messageId)).toEqual(["initial"]);
            expect(s.drainingQueueItems?.map((i) => i.messageId)).toEqual([
              saved,
            ]);
            device.snapshot(index, items, saved);
            expect(
              device.state(index).messages.map((m) => m.messageId),
            ).toEqual(["initial", saved]);
          }
        }
        device.check(items);
        device.reconnect(items, saved);
        device.check(items);
      },
    );
  }
}

it("retires a cancellation missed while disconnected on the fresh queue baseline", () => {
  const device = openDevice();
  device.reconnect([second], "initial");
  device.check([second]);
});

it("retires both views' drain if the event arrives after the queue", () => {
  const device = openDevice();
  device.queue([second]);
  for (const index of indexes)
    expect(device.state(index).drainingQueueItems).toHaveLength(1);
  device.event("queue.cancelled", {});
  device.check([second]);
});

it("advances composer recovery on failure, retry and stop without a row", () => {
  const device = openDevice();
  const interruption = () =>
    selectRestorableSetupInterruption(device.state("detailed"));
  device.event("setup.failed", { messageId: "missing" });
  expect(interruption()?.messageId).toBe("missing");
  device.event("setup.running", {});
  expect(interruption()).toBeNull();
  device.event("setup.cancelled", { messageId: "stopped" });
  expect(interruption()?.messageId).toBe("stopped");
  device.check(waiting);
  device.reconnect(waiting, "initial");
  expect(interruption()).toBeNull();
});

it("captures a failed provisioning prompt for cancel before its manifest arrives", () => {
  const device = openDevice();
  const workspacePath = "/repo";
  device.event("setup.creating", {
    metadata: { workspacePath, triggeringMessageId: first.messageId },
  });
  device.event("setup.failed", {
    metadata: { workspacePath },
    messageId: first.messageId,
    timestamp: 4,
  });
  const id = device.state("focused").queueCancel(first.queueItemId);
  if (!id) throw new Error("cancel refused");
  expect(
    device.state("detailed").pendingCancelRestorations[id]?.restore.content,
  ).toEqual(content("first"));
  expect(device.state("detailed").events).toEqual([]);
});

it("shares an approval's time before the turn body arrives and retires it on resolution", () => {
  const device = openDevice();
  device.event("approval.requested", { approvalId: "ask" });
  for (const index of indexes)
    expect(device.state(index).approvalTimes?.get("ask")).toEqual({
      turnId: "turn-1",
      timestamp: 3,
    });
  device.callbacks.onApprovalResolved({
    ...base,
    kind: "approvalResolved",
    approvalId: "ask",
    decision: { approved: false },
    resolvedAt: 5,
  });
  for (const index of indexes)
    expect(device.state(index).approvalTimes?.has("ask")).toBe(false);
  device.check(waiting);
});

it("keeps each cancellation until the corresponding queue change", () => {
  const device = openDevice();
  device.event("queue.cancelled", {});
  device.event("queue.cancelled", {
    queueItemId: second.queueItemId,
    eventId: "cancel-2",
  });
  device.queue([second]);
  device.check([second]);
  device.queue([]);
  device.check([]);
  expect(device.state("detailed").cancelledQueueItemIds?.size).toBe(0);
});

it("updates usage for both views without writing a block into either transcript", () => {
  const device = openDevice();
  const before = indexes.map((index) => device.state(index).messages);
  const usage = {
    inputTokens: 40_000,
    outputTokens: 0,
    totalTokens: 40_000,
    contextWindow: 200_000,
  };
  device.callbacks.onBlockDelta({
    ...base,
    kind: "blockDelta",
    event: {
      type: "usage.updated",
      blockId: "turn-1",
      timestamp: 2,
      turnId: "turn-1",
      usage,
    },
  });
  for (const [i, index] of indexes.entries()) {
    expect(device.state(index).liveTurnUsage).toEqual(usage);
    expect(device.state(index).messages).toBe(before[i]);
  }
});
