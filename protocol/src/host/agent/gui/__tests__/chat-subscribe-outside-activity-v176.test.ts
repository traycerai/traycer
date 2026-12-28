import { z } from "zod";
import {
  EXTERNAL_MESSAGE,
  externalRow,
} from "./outside-conversations-fixtures";
import { buildRowSkeleton } from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import { openMessageSchema } from "@traycer/protocol/persistence/epic/open-harness-records";
import { describe, expect, it } from "vitest";
import {
  chatSubscribeV174,
  chatSubscribeV175,
  chatSubscribeV176,
  chatSubscribeV177,
  chatSubscribeV178,
  chatSubscribeV179,
  chatSubscribeV180,
  chatSubscribeV181,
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
import {
  buildSkeletonResumeOffer,
  SKELETON_RESUME_BLOCK_SIZE,
  SkeletonResumeMatcher,
  skeletonResumeBlockDigest,
} from "@traycer/protocol/persistence/chat-transcript/skeleton-resume";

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
    chatSubscribeV178,
    chatSubscribeV179,
    chatSubscribeV180,
    chatSubscribeV181,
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
  it.each([74, 75, 76, 77, 78, 79, 80, 81])(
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

it.each([75, 76, 77, 78, 79, 80, 81])(
  "reuses a credited arrival from a 1.%i range while charging the full worker answer",
  (minor) => {
    const workerAnswer = { chatId: "jo", sendId: "reply" };
    const message = openMessageSchema.parse(
      externalRow({
        ...EXTERNAL_MESSAGE,
        note: undefined,
        event: undefined,
        workerAnswer,
      }),
    );
    const version = { major: 1, minor };
    const projected = projectChatServerFrameForVersion(
      rangeFrame(message),
      version,
    );
    const { messages } = z
      .object({ messages: z.array(openMessageSchema) })
      .parse(projected.range);
    const entry = (rows: typeof messages) =>
      buildRowSkeleton(
        { chatId: "chat-1", messages: rows, events: [], activeTurnId: null },
        () => "",
        null,
      )[0];
    const full = entry([message]);
    const [index] = rowSkeletonEntriesForLine([full], version);
    const received = entry(messages);
    expect(received.bodyDigest).toBe(index.bodyDigest);
    expect(full.byteLength - received.byteLength).toBe(
      minor < 78 ? `,"workerAnswer":${JSON.stringify(workerAnswer)}`.length : 0,
    );
    if (minor >= 76) expect(received.outside).toEqual(index.outside);
  },
);

it.each([chatSubscribeV176, chatSubscribeV177])(
  "replaces a retained block on a worker answer change across 1.$schemaVersion.minor and 1.78",
  (older) => {
    if (ROW.outside?.kind !== "arrival") throw new Error("expected arrival");
    const rows = Array.from(
      { length: SKELETON_RESUME_BLOCK_SIZE },
      (_, i) =>
        ({
          ...ROW,
          rowId: "user:" + i,
          outside: undefined,
        }) satisfies RowSkeletonEntry,
    );
    const credited = [
      {
        ...ROW,
        outside: {
          ...ROW.outside,
          workerAnswer: { chatId: "jo", sendId: "send" },
        },
      },
      ...rows.slice(1),
    ];
    const before = rowSkeletonEntriesForLine(credited, older.schemaVersion);
    const now = rowSkeletonEntriesForLine(
      credited,
      chatSubscribeV178.schemaVersion,
    );
    for (const [held, fresh] of [
      [before, now],
      [now, before],
    ] as const) {
      const offer = buildSkeletonResumeOffer(held, held.length);
      if (!offer) throw new Error("expected a retained block");
      const result = new SkeletonResumeMatcher(offer.claim).push(fresh, true);
      expect(result?.retainedRows).toBe(0);
      expect(result?.entries).toEqual(fresh);
    }
  },
);

it("keeps a worker answer off older indexes, resume digests and message bodies", () => {
  if (ROW.outside?.kind !== "arrival") throw new Error("expected arrival");
  const workerAnswer = { chatId: "jo", sendId: "send" };
  const credited = { ...ROW, outside: { ...ROW.outside, workerAnswer } };
  for (const [version, expected] of [
    [chatSubscribeV176.schemaVersion, ROW],
    [chatSubscribeV177.schemaVersion, ROW],
    [chatSubscribeV178.schemaVersion, credited],
    [chatSubscribeV179.schemaVersion, credited],
    [chatSubscribeV180.schemaVersion, credited],
    [chatSubscribeV181.schemaVersion, credited],
  ] as const) {
    expect(
      indexFrames(credited).map((frame) =>
        projectChatServerFrameForVersion(frame, version),
      ),
    ).toStrictEqual(indexFrames(expected));
    expect(rowSkeletonEntriesForLine([credited], version)).toStrictEqual([
      expected,
    ]);
    const window = {
      fromOrdinal: 0,
      messages: [{ role: "user", message: { kind: "external", workerAnswer } }],
      events: [],
    };
    const projected =
      version.minor >= 78
        ? window
        : {
            ...window,
            messages: [{ role: "user", message: { kind: "external" } }],
          };
    const frames = (
      tail: typeof window | typeof projected,
      entry: RowSkeletonEntry,
    ): ProjectedChatSubscribeServerFrame[] => [
      { ...ENVELOPE, kind: "messageAccepted", message: tail.messages[0] },
      { ...ENVELOPE, kind: "openingTranscript", tail },
      { ...ENVELOPE, kind: "range", range: tail },
      {
        ...ENVELOPE,
        kind: "snapshot",
        snapshot: {
          tail,
          openingRows: [tail],
          compactIndexSuffix: {
            rows: [entry],
            places: [],
            indexRevision: 1,
            fromOrdinal: 0,
          },
        },
      },
    ];
    expect(
      frames(window, credited).map((frame) =>
        projectChatServerFrameForVersion(frame, version),
      ),
    ).toStrictEqual(frames(projected, expected));
  }
});
