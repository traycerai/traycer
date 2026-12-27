import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHAT_SUBSCRIBE_OUTSIDE_ACTIVITY_MINOR } from "@traycer/protocol/host/agent/gui/chat-subscribe-connector-minors";
import {
  DAY_ONE,
  outsideRow,
  priya,
} from "@/components/courier/__tests__/courier-outside-folds-support";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";
import {
  createChatSessionStore,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import type { TranscriptIndex } from "@/stores/chats/transcript-window";
import {
  dropUnsentMessages,
  readUnsentMessage,
} from "@/stores/chats/unsent-message-store";
import {
  connect,
  fakeStreams,
  inIndex,
  storeOptions,
  streamAt,
} from "./chat-transcript-views-harness";
import { answerLastAsk, hostChat } from "./focused-exchange-chat-fixtures";
import {
  hostSkeleton,
  OWNER_ID,
  snapshot,
  userMessage,
} from "./held-records-host-fixture";
import { CONTENT, SETTINGS } from "./reaction-store-harness";

let handle: ChatSessionStoreHandle;
const sent: string[] = [];

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  handle.dispose();
  dropUnsentMessages(sent.splice(0));
  vi.useRealTimers();
});

describe.each([
  { index: "focused", kind: "bot" },
  { index: "detailed", kind: "bot" },
  { index: "focused", kind: "agent" },
  { index: "detailed", kind: "agent" },
] satisfies { index: TranscriptIndex; kind: "bot" | "agent" }[])(
  "$index $kind after losing the send confirmation",
  ({ index, kind }) => {
    it.each([
      { queued: false, reconnects: 1 },
      { queued: false, reconnects: 2 },
      { queued: true, reconnects: 1 },
      { queued: true, reconnects: 2 },
    ])(
      "reads the saved send before retrying (queued $queued, reconnects $reconnects)",
      ({ queued, reconnects }) => {
        const minor = CHAT_SUBSCRIBE_OUTSIDE_ACTIVITY_MINOR;
        const session = fakeStreams(true, minor);
        handle = createChatSessionStore({
          ...storeOptions(session),
          streamClientFactory: (...args) => ({
            ...session.factory(...args),
            sendAction: (frame) => {
              if (frame.kind === "send") sent.push(frame.messageId);
            },
          }),
          transcriptViews: {
            opensIn: index,
            streamClientFactory: fakeStreams(true, minor).factory,
          },
        });
        const stream = streamAt(session, 0);
        const state = handle.store.getState;
        function seat(epoch: number, rowCount: number) {
          connect(stream);
          const base = snapshot({
            rowCount,
            tailFromOrdinal: rowCount,
            tailMessages: [],
          });
          stream.callbacks.onWindowedSnapshot(
            inIndex(index, {
              ...base,
              snapshot: {
                ...base.snapshot,
                transcriptEpoch: epoch,
                chatKind: kind,
                chatRole: { kind },
                sendWouldQueue: epoch === 1 && queued,
              },
            }),
          );
        }

        seat(1, 0);
        const action = state().sendMessage({
          content: sendable(CONTENT),
          sender: { type: "user", userId: OWNER_ID },
          settings: SETTINGS,
          attachments: [],
          deliveryPolicy: "auto",
          restore: { content: CONTENT, browserAnnotations: [] },
        });
        if (!action) throw new Error("Send refused");
        const { messageId, clientActionId } = action;
        expect(state().queue.items).toHaveLength(queued ? 1 : 0);
        const saved = userMessage(messageId, DAY_ONE);
        if (saved.role !== "user" || saved.message.kind !== "user")
          throw new Error("Expected a user message");
        const chat = hostChat(
          [
            { ...saved, message: { ...saved.message, content: CONTENT } },
            outsideRow(priya("slack", DAY_ONE + 1)),
          ],
          () => false,
        );

        // A second disconnect can lose the first range response as well.
        for (let epoch = 2; epoch <= reconnects + 1; epoch++) {
          stream.callbacks.onConnectionStatus("reconnecting", null, null, null);
          seat(epoch, chat.rows.length);
          stream.callbacks.onSkeletonChunk(
            hostSkeleton(chat, epoch, { fromOrdinal: 0, toOrdinal: 2 }),
          );
          expect(stream.ranges.at(-1)).toMatchObject({
            epoch,
            fromOrdinal: 0,
            toOrdinal: 1,
          });
        }
        expect(state().pendingActions[clientActionId]).toBeDefined();
        answerLastAsk(stream, chat);
        expect(state().messages.map((message) => message.messageId)).toEqual([
          messageId,
          "slack",
        ]);
        expect(state().pendingActions[clientActionId]).toBeUndefined();
        expect(sent).toEqual([messageId]);
        expect(readUnsentMessage(messageId)).toBeNull();
      },
    );
  },
);
