import { buildRowSkeleton } from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import { openMessageSchema } from "@traycer/protocol/persistence/epic/open-harness-records";
import { describe, expect, it } from "vitest";
import {
  chatSubscribeV174,
  chatSubscribeV175,
  chatSubscribeV176,
  chatSubscribeV177,
} from "@traycer/protocol/host/agent/gui/subscribe";
import {
  rowSkeletonEntriesForLine,
  projectChatServerFrameForVersion,
  type ProjectedChatSubscribeServerFrame,
} from "@traycer/protocol/host/agent/gui/chat-frame-compat";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import {
  assistantRow,
  toolCallBlock,
  rangeFrame,
  snapshotFrame,
} from "./chat-subscribe-frame-fixtures";
import { skeletonResumeBlockDigest } from "@traycer/protocol/persistence/chat-transcript/skeleton-resume";

const ROW: RowSkeletonEntry = {
  rowId: "user:event-1",
  createdAt: 1,
  role: "user",
  byteLength: 4,
  bodyDigest: "body-1",
  outside: {
    kind: "arrival",
    messageId: "event-1",
    provider: "slack",
    placeId: "channel-1",
    name: "#eng",
    conversation: "thread-1",
    category: "message",
    count: 1,
    replyable: true,
    activity: "ended",
  },
};

const ENVELOPE = {
  hasBinaryPayload: false,
  epicId: "epic-1",
  chatId: "chat-1",
} satisfies Pick<
  ProjectedChatSubscribeServerFrame,
  "hasBinaryPayload" | "epicId" | "chatId"
>;
function indexFrames(
  entry: RowSkeletonEntry,
): readonly ProjectedChatSubscribeServerFrame[] {
  const entries = [entry];
  const updated = [{ ordinal: 0, entry }];
  return [
    {
      ...ENVELOPE,
      kind: "skeletonChunk",
      chunk: { epoch: 0, fromOrdinal: 0, entries, isFinal: true },
    },
    {
      ...ENVELOPE,
      kind: "indexChanged",
      epoch: 0,
      rowCount: 1,
      indexRevision: 1,
      changes: [
        { type: "appended", entries },
        { type: "updated", entries: updated },
      ],
    },
    {
      ...ENVELOPE,
      kind: "snapshot",
      snapshot: {
        indexSuffix: {
          base: null,
          indexRevision: 1,
          fromOrdinal: 0,
          entries,
          updated,
        },
      },
    },
  ];
}

function replyBlock(stamps: Record<string, unknown>): Record<string, unknown> {
  return toolCallBlock("reply-1", {
    toolName: "traycer_reply",
    agentMessageSend: {
      receiverAgentId: COURIER_PERSON_RECIPIENT,
      message: "A note",
      responseId: null,
      expectReply: false,
    },
    ...stamps,
  });
}

function replyFrames(
  stamps: Record<string, unknown>,
): readonly ProjectedChatSubscribeServerFrame[] {
  const block = replyBlock(stamps);
  const message = assistantRow([block]);
  return [
    snapshotFrame(message),
    rangeFrame(message),
    {
      ...ENVELOPE,
      kind: "blockDelta",
      event: {
        type: "tool_call.completed",
        blockId: "reply-1",
        timestamp: 5,
        toolName: "traycer_reply",
        agentMessageSend: block.agentMessageSend,
        imageResults: [],
        ...stamps,
      },
    },
    {
      ...ENVELOPE,
      kind: "openingTranscript",
      tail: { fromOrdinal: 0, messages: [message], events: [] },
    },
  ];
}

describe("chat.subscribe outside activity", () => {
  it.each([
    chatSubscribeV174,
    chatSubscribeV175,
    chatSubscribeV176,
    chatSubscribeV177,
  ])(
    "projects chunks, updates, suffixes and resume digests for $schemaVersion.minor",
    (contract) => {
      const version: SchemaVersion = contract.schemaVersion;
      const { outside: _outside, ...old } = ROW;
      const expected = version.minor >= 76 ? ROW : old;
      const [chunk, changes, snapshot] = indexFrames(ROW);
      const projected = [chunk, changes, snapshot].map((frame) =>
        projectChatServerFrameForVersion(frame, version),
      );
      expect(projected).toStrictEqual(indexFrames(expected));
      for (const raw of [chunk, changes]) {
        expect(contract.serverFrameSchema.parse(raw)).toEqual(
          projectChatServerFrameForVersion(raw, version),
        );
      }
      expect(
        skeletonResumeBlockDigest(rowSkeletonEntriesForLine([ROW], version)),
      ).toBe(skeletonResumeBlockDigest([expected]));
    },
  );
  it.each(["must_read", "skippable"])(
    "keeps a %s reply reusable across 1.75 and 1.76 while charging its full size",
    (reading) => {
      const entry = (stamps: Record<string, unknown>) => {
        const message = openMessageSchema.parse(
          assistantRow([replyBlock(stamps)]),
        );
        return buildRowSkeleton(
          {
            chatId: "chat-1",
            messages: [message],
            events: [],
            activeTurnId: null,
          },
          () => "",
          null,
        )[0];
      };
      const plain = entry({});
      const stamped = entry({ reading });
      expect(stamped.bodyDigest).toBe(plain.bodyDigest);
      expect(stamped.byteLength - plain.byteLength).toBe(
        `,"reading":"${reading}"`.length,
      );
    },
  );
  it.each([74, 75, 76, 77])(
    "projects reading before parsing a snapshot, range, completion or opening on 1.%i",
    (minor) => {
      const stamps = { reading: "skippable" };
      const replies = replyFrames(stamps);
      const count = minor < 75 ? 3 : 4;
      expect(
        replies
          .slice(0, count)
          .map((frame) =>
            projectChatServerFrameForVersion(frame, { major: 1, minor }),
          ),
      ).toStrictEqual(replyFrames(minor >= 76 ? stamps : {}).slice(0, count));
    },
  );
});
