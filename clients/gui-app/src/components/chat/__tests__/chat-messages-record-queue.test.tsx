import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import { parseRecordFixture } from "@/stores/chats/__tests__/parse-record-fixture";
import { runningTurn } from "@/stores/chats/__tests__/windowed-session-fixtures";
import {
  turn as assistant,
  reply,
} from "@/components/courier/__tests__/courier-outside-folds-support";
import { hostChat } from "@/stores/chats/__tests__/focused-exchange-chat-fixtures";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";
import { it, expect } from "vitest";
import { screen } from "@testing-library/react";
import { mountOverStore } from "./chat-messages-bots-store-helpers";
import { transcriptPendingRows, transcriptQueue } from "../transcript-queue";
import { queuedPrompt } from "@/stores/chats/__tests__/reaction-store-harness";
import {
  createHarness,
  connect,
  oneRow,
  other,
  viewsOf,
  inIndex,
  streamAt,
} from "@/stores/chats/__tests__/chat-transcript-views-harness";
import {
  EPIC_ID,
  CHAT_ID,
  OWNER_ID,
  userMessage,
  snapshot,
  hostSkeleton,
} from "@/stores/chats/__tests__/held-records-host-fixture";
import { ChatRecordTransfer } from "@traycer-clients/shared/host-transport/chat-record-transfer";
import type {
  TurnFrame,
  TurnManifest,
} from "@traycer/protocol/host/agent/gui/subscribe-records";

const base = {
  epicId: EPIC_ID,
  chatId: CHAT_ID,
  hasBinaryPayload: false,
} as const;
const prompt = queuedPrompt({
  messageId: "next",
  content: {
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: "Next prompt" }] },
    ],
  },
  userId: OWNER_ID,
  status: "pending",
});
const message = {
  ...userMessage("next", 10),
  role: "user",
  message: prompt.message,
  sender: prompt.sender,
  sessionAnchor: null,
} as const;
function group(id: string, ordinal: number): TurnManifest {
  return {
    turnId: "m/" + id,
    state: "present",
    terminal: true,
    order: [{ kind: "message", id, tag: "v" }],
    placement: {
      epoch: 1,
      indexRevision: ordinal + 1,
      rows: [{ rowId: id, ordinal, hidden: false, context: {} }],
    },
  };
}
const turn: TurnFrame = {
  ...base,
  kind: "turn",
  turns: [group("next", 1)],
  answer: null,
  bodies: {
    messages: [message],
    events: [],
    recordTags: { messages: { next: "v" }, events: {} },
  },
};

function openBoth(first: "focused" | "detailed") {
  const harness = createHarness(first, true);

  const views = viewsOf(harness);
  const second = other(first);
  function open(index: typeof first) {
    if (index !== first) views.open(index);
    const stream = streamAt(
      index === first ? harness.session : harness.beside,
      0,
    );
    connect(stream);
    return stream.callbacks;
  }
  function publish(
    index: typeof first,
    callbacks: ChatStreamCallbacks,
    epoch: number,
  ) {
    const frame = inIndex(index, oneRow("first", epoch));
    const firstGroup = group("first", 0);
    firstGroup.placement.epoch = epoch;
    const parsed = parseRecordFixture({
      ...frame,
      snapshot: {
        ...frame.snapshot,
        recordIndexRevision: 1,
        chatRole: { kind: "bot" },
        accessVerdict: { kind: "allowed" },
        publication: { kind: "published" },
        liveTurnIds: [],
        turns: [firstGroup],
        tail: {
          ...frame.snapshot.tail,
          recordTags: { messages: { first: "v" }, events: {} },
        },
      },
    });
    if (parsed.kind !== "snapshot") throw new Error("expected snapshot");
    callbacks.onRecordFrame?.(parsed);
    const chat = hostChat([userMessage("first", 1)], () => false);
    const part = hostSkeleton(chat, epoch, { fromOrdinal: 0, toOrdinal: 1 });
    const chunk = { ...part.chunk, recordIndexRevision: 1 };
    callbacks.onSkeletonChunk({ ...part, chunk });
  }
  const main = open(first);
  publish(first, main, 1);
  const side = open(second);
  publish(second, side, 1);
  const deletePrompt = (index: typeof first) =>
    publish(index, index === first ? main : side, 2);
  const focused = views.storeOf("focused"),
    detailed = views.storeOf("detailed");
  expect(focused).not.toBe(detailed);
  return {
    harness,
    main,
    side,
    views,
    first,
    second,
    focused,
    detailed,
    deletePrompt,
  };
}
it.each(["detailed", "focused"] as const)(
  "keeps the queue handoff local to each view when %s receives the owner first",
  async (first) => {
    const { harness, main, side, views, second, focused, detailed } =
      openBoth(first);
    try {
      const refresh = mountOverStore(
        {
          handle: { store: focused },
          primary: harness.handle.store,
          pending: [],
        },
        true,
      );
      const counts: number[] = [];
      for (const view of [focused, detailed])
        view.subscribe((state) => {
          const waiting = transcriptQueue(state, state.messages).items.filter(
            (item) => item.kind === "prompt" && item.messageId === "next",
          );
          counts.push(
            waiting.length +
              state.messages.filter((m) => m.messageId === "next").length,
          );
        });
      async function check() {
        await refresh();
        // A queue row until this view stores the message, then its bubble.
        expect(screen.queryAllByText("Next prompt")).toHaveLength(
          focused.getState().messages.filter((m) => m.messageId === "next")
            .length,
        );
        expect(new Set(counts)).toEqual(new Set([1]));
      }
      main.onQueueChanged({
        ...base,
        kind: "queueChanged",
        queue: { status: "running", items: [prompt] },
      });
      await check();
      const data = JSON.stringify(turn);
      const header = {
        ...base,
        kind: "part",
        transferId: "one",
        requestId: null,
        frameKind: "turn",
        ref: turn.turns[0].order[0],
        totalBytes: data.length,
        offset: 0,
        data: btoa(data.slice(0, 20)),
      } as const;
      const part = new ChatRecordTransfer(header);
      expect(part.append(header)).toBeNull();
      main.onRecordFrame?.(turn);
      await check();
      main.onMessageAccepted({ ...base, kind: "messageAccepted", message });
      await check();
      main.onQueueChanged({
        ...base,
        kind: "queueChanged",
        queue: { status: "idle", items: [] },
      });
      await check();
      expect(
        views
          .storeOf(second)
          .getState()
          .transcriptWindow.records.messages.has("next"),
      ).toBe(false);
      const assembled = part.append({
        ...header,
        offset: 20,
        data: btoa(data.slice(20)),
      });
      if (!assembled) throw new Error("Incomplete transfer");
      side.onRecordFrame?.(parseRecordFixture(assembled));
      await check();
      expect(screen.queryAllByText("Next prompt")).toHaveLength(1);
      expect(views.storeOf(second).getState().drainingQueueItems).toEqual([]);
    } finally {
      harness.handle.dispose();
    }
  },
);

it.each([
  ["detailed", "turn"],
  ["focused", "turn"],
  ["detailed", "accepted"],
  ["focused", "accepted"],
  ["detailed", "deleted"],
  ["focused", "deleted"],
  ["detailed", "deleted-side-first"],
  ["focused", "deleted-side-first"],
] as const)(
  "keeps one direct send in both windows (%s primary, %s)",
  async (first, order) => {
    const { harness, main, side, views, second, deletePrompt } =
      openBoth(first);
    try {
      const primary = harness.handle.store;
      const selected = views.storeOf(second);
      const content = {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "Next prompt" }],
          },
        ],
      };
      primary.getState().sendMessage({
        content: sendable(content),
        sender: { type: "user", userId: OWNER_ID },
        settings: {
          harnessId: "claude",
          model: "claude-sonnet",
          permissionMode: "supervised",
          reasoningEffort: null,
          serviceTier: null,
          agentMode: "regular",
          profileId: null,
          ultracode: false,
        },
        attachments: [],
        deliveryPolicy: "auto",
        restore: { content, browserAnnotations: [] },
      });
      const [pending] = primary.getState().pendingUserMessages;
      const { messageId } = pending;
      const saved = { ...message, messageId };
      const frame: TurnFrame = {
        ...turn,
        turns: [group(messageId, 1)],
        bodies: {
          ...turn.bodies,
          messages: [saved],
          recordTags: { messages: { [messageId]: "v" }, events: {} },
        },
      };
      const refresh = mountOverStore(
        { handle: { store: selected }, primary, pending: [] },
        second === "focused",
      );
      async function check(expected: number) {
        for (const index of [first, second]) {
          const state = views.storeOf(index).getState();
          expect(
            [...transcriptPendingRows(state), ...state.messages].filter(
              (row) => row.messageId === messageId,
            ),
            index,
          ).toHaveLength(expected);
          expect(state.failedSendRestoration).toBeNull();
        }
        await refresh();
        expect(screen.queryAllByText("Next prompt")).toHaveLength(expected);
      }
      await check(1);
      if (order === "turn") main.onRecordFrame?.(frame);
      main.onMessageAccepted({
        ...base,
        kind: "messageAccepted",
        message: saved,
      });
      expect(primary.getState().pendingUserMessages).toHaveLength(0);
      await check(1);
      if (order === "deleted" || order === "deleted-side-first") {
        // Both indexes learn of the send before either gets the body.
        const named: TurnFrame = {
          ...frame,
          bodies: {
            messages: [],
            events: [],
            recordTags: { messages: {}, events: {} },
          },
        };
        main.onRecordFrame?.(named);
        side.onRecordFrame?.(named);
        await check(1);
        const sideFirst = order === "deleted-side-first";
        deletePrompt(sideFirst ? second : first);
        await check(sideFirst ? 1 : 0);
        deletePrompt(sideFirst ? first : second);
        await check(0);
        return;
      }
      if (order === "accepted") main.onRecordFrame?.(frame);
      await check(1);
      side.onRecordFrame?.(frame);
      await check(1);
    } finally {
      harness.handle.dispose();
    }
  },
);
it.each(["focused", "detailed"] as const)(
  "revokes both windows before publishing refusal on %s",
  (first) => {
    const { harness, main, focused, detailed } = openBoth(first);
    try {
      main.onQueueChanged({
        ...base,
        kind: "queueChanged",
        queue: { status: "running", items: [prompt] },
      });
      let seen = 0;
      harness.handle.store.subscribe((state) => {
        if (state.fatalClose?.code !== "EPIC_ACCESS_DENIED") return;
        seen++;
        for (const view of [focused, detailed]) {
          const current = view.getState();
          expect(current.messages).toHaveLength(0);
          expect(current.transcriptWindow.turns).toBeUndefined();
          expect(current.queue.items).toHaveLength(0);
          expect(current.drainingQueueItems ?? []).toHaveLength(0);
        }
      });
      main.onConnectionStatus(
        "closed",
        {
          kind: "fatalError",
          signInVerdict: null,
          details: {
            code: "EPIC_ACCESS_DENIED",
            reason: "gone",
            incompatibleMethods: null,
            upgradeGuidance: null,
          },
        },
        null,
        null,
      );
      expect(seen).toBe(1);
    } finally {
      harness.handle.dispose();
    }
  },
);

it.each(
  (["focused", "detailed"] as const).flatMap((view) =>
    (["amp", "codex"] as const).map((provider) => ({ view, provider })),
  ),
)(
  "draws both $provider replies in $view when the tail reuses a frozen block ID",
  async ({ view, provider }) => {
    const { harness, main, views } = openBoth(view);
    const store = views.storeOf(view);
    const blockId =
      provider === "amp" ? "amp-message-1:text:0:unnamed" : "todo:thread-1";
    const messages = ["Alpha", "Bravo"].map((name, i) => {
      const status = "completed" as const;
      const timestamp = i + 10;
      const text = name + " work";
      const row = assistant("turn-" + name, timestamp, [
        provider === "amp"
          ? {
              type: "text",
              blockId,
              status,
              timestamp,
              text,
              providerNotice: null,
            }
          : {
              type: "todo",
              blockId,
              status,
              timestamp,
              items: [
                { id: null, text, status, priority: null, activeForm: null },
              ],
            },
        reply(name + " reply", timestamp, null),
      ]);
      return { ...row, sender: { ...row.sender, harnessId: provider } };
    });
    function attach(at: number) {
      main.onConnectionStatus("reconnecting", null, null, null);
      main.onSubscribeAttempt?.();
      main.onConnectionStatus("open", null, null, null);
      const chat = hostChat(messages.slice(0, at + 1), () => false);
      const body = messages[at];
      const id = body.messageId;
      const frame = inIndex(
        view,
        snapshot({
          rowCount: at + 1,
          tailFromOrdinal: at,
          tailMessages: [body],
        }),
      );
      const manifest = group(id, at);
      manifest.turnId = "t/" + body.turnId;
      manifest.placement.rows[0].rowId = chat.entries[at].rowId;
      const parsed = parseRecordFixture({
        ...frame,
        snapshot: {
          ...frame.snapshot,
          chatRole: { kind: "bot" },
          accessVerdict: { kind: "allowed" },
          publication: { kind: "published" },
          recordIndexRevision: at + 1,
          turns: [manifest],
          liveTurnIds: [],
          tail: {
            ...frame.snapshot.tail,
            recordTags: { messages: { [id]: "v" }, events: {} },
          },
        },
      });
      if (parsed.kind !== "snapshot") throw new Error("Expected snapshot");
      main.onRecordFrame?.(parsed);
      const part = hostSkeleton(chat, 1, { fromOrdinal: 0, toOrdinal: at + 1 });
      const chunk = { ...part.chunk, recordIndexRevision: at + 1 };
      main.onSkeletonChunk({ ...part, chunk });
    }
    try {
      attach(0);
      const refresh = mountOverStore(
        { handle: { store }, pending: [] },
        view === "focused",
      );
      await refresh();
      expect(screen.queryAllByText("Alpha reply")).toHaveLength(1);
      // The second row was announced but its range never came back.
      const full = hostChat(messages, () => false);
      main.onIndexChanged({
        ...base,
        kind: "indexChanged",
        epoch: 1,
        indexRevision: 2,
        rowCount: 2,
        changes: [{ type: "appended", entries: [full.entries[1]] }],
      });
      store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 0, toOrdinal: 2 });
      store.getState().askAgainForMissingRows();
      expect(
        streamAt(harness.session, 0).ranges.some((r) => r.fromOrdinal === 1),
      ).toBe(true);
      attach(1);
      await refresh();
      expect(screen.queryAllByText("Bravo reply")).toHaveLength(1);
      expect(screen.queryAllByText("Alpha reply")).toHaveLength(1);
      expect(store.getState().transcriptWindow.turns?.frozen).toEqual(
        new Set(["t/turn-Alpha"]),
      );
      expect(store.getState().messages).toMatchObject(messages);
    } finally {
      harness.handle.dispose();
    }
  },
);

it.each(["focused", "detailed"] as const)(
  "keeps a single working row in %s until the renamed turn has its body",
  async (view) => {
    const { harness, main, views } = openBoth(view);
    const store = views.storeOf(view);
    const original = assistant("provisional", 10, [
      reply("Original paragraph", 10, null),
    ]);
    const moved = { ...original, turnId: "real" };
    function publish(turnId: string, epoch: number, includeBody: boolean) {
      const body = { ...original, turnId };
      const chat = hostChat([body], () => false);
      const manifest = group(original.messageId, 0);
      manifest.turnId = "t/" + turnId;
      manifest.terminal = false;
      manifest.placement.epoch = epoch;
      manifest.placement.rows[0].rowId = chat.entries[0].rowId;
      manifest.order[0].tag = turnId;
      const frame = inIndex(
        view,
        snapshot({
          rowCount: 1,
          tailFromOrdinal: includeBody ? 0 : 1,
          tailMessages: includeBody ? [body] : [],
        }),
      );
      const parsed = parseRecordFixture({
        ...frame,
        snapshot: {
          ...frame.snapshot,
          transcriptEpoch: epoch,
          chatRole: { kind: "bot" },
          accessVerdict: { kind: "allowed" },
          publication: { kind: "published" },
          recordIndexRevision: 1,
          turns: [manifest],
          activeTurn: runningTurn(turnId),
          runStatus: "running",
          liveTurnIds: [manifest.turnId],
          tail: {
            ...frame.snapshot.tail,
            recordTags: {
              messages: includeBody ? { [body.messageId]: turnId } : {},
              events: {},
            },
          },
        },
      });
      if (parsed.kind !== "snapshot") throw new Error("Expected snapshot");
      main.onRecordFrame?.(parsed);
      const part = hostSkeleton(chat, epoch, { fromOrdinal: 0, toOrdinal: 1 });
      const chunk = { ...part.chunk, recordIndexRevision: 1 };
      main.onSkeletonChunk({ ...part, chunk });
      return manifest;
    }
    const rows = () =>
      Array.from(
        document.querySelectorAll<HTMLElement>(
          "[data-message-id][data-row-key]",
        ),
        (el) => el.dataset.messageId,
      );
    try {
      publish("provisional", 2, true);
      const refresh = mountOverStore(
        { handle: { store }, pending: [] },
        view === "focused",
      );
      await refresh();
      expect(screen.queryAllByText("Original paragraph")).toHaveLength(1);
      const before = rows();
      expect(before).toHaveLength(1);
      const manifest = publish("real", 3, false);
      await refresh();
      expect(store.getState().activeTurn?.turnId).toBe("real");
      expect(screen.queryAllByText("Original paragraph")).toHaveLength(1);
      expect(rows()).toEqual(before);
      main.onRecordFrame?.({
        ...base,
        kind: "turn",
        turns: [manifest],
        answer: null,
        bodies: {
          messages: [moved],
          events: [],
          recordTags: { messages: { [moved.messageId]: "real" }, events: {} },
        },
      });
      await refresh();
      expect(store.getState().messages).toMatchObject([{ turnId: "real" }]);
      expect(screen.queryAllByText("Original paragraph")).toHaveLength(1);
      expect(rows()).toHaveLength(1);
    } finally {
      harness.handle.dispose();
    }
  },
);
