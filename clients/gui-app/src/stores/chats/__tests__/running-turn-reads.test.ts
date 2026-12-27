import { afterEach, expect, it } from "vitest";
import { isOrdinalSeated } from "../transcript-window";
import {
  answer,
  createHarness,
  streamAt,
  type Harness,
} from "./chat-transcript-views-harness";
import { askAt } from "./focused-exchange-chat-fixtures";
import {
  CHAT_ID,
  EPIC_ID,
  hostAnswer,
  hostSkeleton,
  hostSnapshot,
  indexChanged,
  runningTurnTranscript,
} from "./held-records-host-fixture";

const host = runningTurnTranscript([]);
const harnesses: Harness[] = [];
afterEach(() => {
  for (const harness of harnesses.splice(0)) harness.handle.dispose();
});

function opening() {
  const harness = createHarness("detailed", false);
  harnesses.push(harness);
  const stream = streamAt(harness.session, 0);
  const { callbacks } = stream;
  const state = harness.handle.store.getState;
  const snapshot = hostSnapshot(host, 1);
  function auxiliary(indexRevision: number, rowCount: number) {
    callbacks.onWindowedSnapshot({
      ...snapshot,
      snapshot: {
        ...snapshot.snapshot,
        indexRevision,
        rowCount,
        tail: { ...snapshot.snapshot.tail, fromOrdinal: rowCount },
      },
    });
  }
  answer(stream, {
    ...snapshot,
    snapshot: { ...snapshot.snapshot, indexRevision: 0 },
  });
  callbacks.onSkeletonChunk(
    hostSkeleton(host, 1, { fromOrdinal: 0, toOrdinal: 54 }),
  );
  function delta(blockId: string) {
    callbacks.onBlockDelta({
      kind: "blockDelta",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      event: { type: "text.delta", blockId, timestamp: 101, delta: "more" },
    });
  }
  function append(indexRevision: number) {
    const rowCount = 54 + indexRevision;
    callbacks.onIndexChanged(
      indexChanged({
        epoch: 1,
        indexRevision,
        rowCount,
        changes: [
          {
            type: "appended",
            entries: [{ ...host.entries[0], rowId: "new-" + indexRevision }],
          },
        ],
      }),
    );
  }
  const seated = (ordinal: number) =>
    isOrdinalSeated(state().transcriptWindow, ordinal);
  const reply = () => callbacks.onRange(hostAnswer(host, askAt(stream, -1), 1));
  reply();
  return { stream, state, callbacks, delta, append, auxiliary, seated, reply };
}

it("keeps unchanged slices of a cold reply that an index echo overtook", () => {
  const { stream, callbacks, reply, seated, state } = opening();
  expect(askAt(stream, -1)).toMatchObject({ toOrdinal: 53 });
  callbacks.onIndexChanged(
    indexChanged({
      epoch: 1,
      indexRevision: 1,
      rowCount: 54,
      changes: [
        {
          type: "updated",
          entries: [
            {
              ordinal: 47,
              entry: {
                ...host.entries[47],
                bodyDigest: host.entries[49].bodyDigest,
              },
            },
          ],
        },
      ],
    }),
  );
  reply();
  expect([45, 47, 49].map(seated)).toEqual([true, false, true]);
  state().reportVisibleTranscriptRange({ fromOrdinal: 43, toOrdinal: 51 });
  expect(askAt(stream, -1)).toMatchObject({ fromOrdinal: 47, toOrdinal: 47 });
});

it("retires both deferred writes before either echo, leaving the intervening slice seated", () => {
  const { append, auxiliary, delta, reply, seated } = opening();
  reply();
  expect([43, 45, 47].map(seated)).toEqual([true, true, true]);
  append(1);
  auxiliary(1, 55);
  delta("after-s-1");
  delta("after-s-3");
  expect([43, 45, 47].map(seated)).toEqual([false, true, false]);
});

it("keeps one pending tail read as new rows arrive", () => {
  const { stream, append, reply } = opening();
  reply();
  append(1);
  const count = stream.ranges.length;
  append(2);
  append(3);
  expect(stream.ranges).toHaveLength(count);
});

it("does not certify an old reply while the write's echo is missing", () => {
  const { delta, reply, seated } = opening();
  delta("after-s-3");
  reply();
  expect(seated(47)).toBe(false);
});

it("lets a click replace a lost viewport read", () => {
  const { state, stream, reply } = opening();
  reply();
  state().reportVisibleTranscriptRange({ fromOrdinal: 12, toOrdinal: 15 });
  expect(askAt(stream, -1).fromOrdinal).toBeLessThanOrEqual(12);
  state().requestTranscriptOrdinal(31);
  expect(askAt(stream, -1)).toMatchObject({ fromOrdinal: 31, toOrdinal: 31 });
});

it("waits for a visible repair in the same running turn when the tail grows", () => {
  const { state, stream, callbacks, reply } = opening();
  callbacks.onIndexChanged(
    indexChanged({
      epoch: 1,
      indexRevision: 1,
      rowCount: 54,
      changes: [
        {
          type: "updated",
          entries: [
            {
              ordinal: 47,
              entry: {
                ...host.entries[47],
                bodyDigest: host.entries[49].bodyDigest,
              },
            },
          ],
        },
      ],
    }),
  );
  reply();
  state().reportVisibleTranscriptRange({ fromOrdinal: 43, toOrdinal: 54 });
  expect(askAt(stream, -1)).toMatchObject({ fromOrdinal: 47, toOrdinal: 47 });
  const count = stream.ranges.length;
  callbacks.onIndexChanged(
    indexChanged({
      epoch: 1,
      indexRevision: 2,
      rowCount: 55,
      changes: [
        {
          type: "appended",
          entries: [{ ...host.entries[52], rowId: "next-steer" }],
        },
      ],
    }),
  );
  expect(stream.ranges).toHaveLength(count);
  reply();
  expect(askAt(stream, -1)).toMatchObject({ fromOrdinal: 54, toOrdinal: 54 });
});
