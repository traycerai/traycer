import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  chatSubscribeSupportsPersonReaction,
  rowSkeletonEntriesForLine,
} from "@traycer/protocol/host/agent/gui/chat-frame-compat";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";

/**
 * The skeleton's reaction flag (`personReaction: true` on the entry of a
 * person's reaction row) belongs to `chat.subscribe@1.53` alone: every line
 * through 1.52 binds the frozen skeleton frames, which strip it, and
 * {@link rowSkeletonEntriesForLine} projects the host's entries the same way
 * for the frames and the resume digest.
 */

const line = hostStreamRpcRegistry["chat.subscribe"][1];

const recordSchema = z.record(z.string(), z.unknown());
const arraySchema = z.array(z.unknown());

function asRecord(value: unknown): Record<string, unknown> {
  return recordSchema.parse(value);
}

const PLAIN = {
  rowId: "m-plain",
  createdAt: 1,
  role: "user",
  byteLength: 4,
  bodyDigest: "d1",
  preview: "hi",
} as const;
const FLAGGED = {
  rowId: "m-react",
  createdAt: 2,
  role: "user",
  byteLength: 4,
  bodyDigest: "d2",
  preview: "\u{1F44D}",
  personReaction: true,
} as const;

const base = {
  hasBinaryPayload: false,
  epicId: "epic-1",
  chatId: "chat-1",
} as const;

function skeletonChunkFrame(): Record<string, unknown> {
  return {
    ...base,
    kind: "skeletonChunk",
    chunk: {
      epoch: 0,
      fromOrdinal: 0,
      entries: [PLAIN, FLAGGED],
      isFinal: true,
    },
  };
}

function indexChangedFrame(
  change: "appended" | "updated",
): Record<string, unknown> {
  return {
    ...base,
    kind: "indexChanged",
    epoch: 0,
    rowCount: 2,
    indexRevision: 1,
    changes: [
      change === "appended"
        ? { type: "appended", entries: [PLAIN, FLAGGED] }
        : {
            type: "updated",
            entries: [
              { ordinal: 0, entry: PLAIN },
              { ordinal: 1, entry: FLAGGED },
            ],
          },
    ],
  };
}

/** The entries of the parsed frame, in order. */
function entriesOf(parsed: unknown): Record<string, unknown>[] {
  const frame = asRecord(parsed);
  if (frame.kind === "skeletonChunk") {
    return arraySchema
      .parse(asRecord(frame.chunk).entries)
      .map((entry) => asRecord(entry));
  }
  const change = asRecord(arraySchema.parse(frame.changes)[0]);
  const entries = arraySchema.parse(change.entries);
  return change.type === "updated"
    ? entries.map((item) => asRecord(asRecord(item).entry))
    : entries.map((entry) => asRecord(entry));
}

const FRAMES = [
  ["a skeletonChunk", skeletonChunkFrame],
  ["an indexChanged appended change", () => indexChangedFrame("appended")],
  ["an indexChanged updated change", () => indexChangedFrame("updated")],
] as const;

describe.each(FRAMES)("the flag on %s", (_name, frameOf) => {
  it("reaches a 1.53 client, on the reaction row only", () => {
    const entries = entriesOf(
      line.versions[53].contract.serverFrameSchema.parse(frameOf()),
    );

    expect(entries.map((entry) => entry.personReaction)).toEqual([
      undefined,
      true,
    ]);
  });

  it("is stripped by 1.52, keeping the rest of each entry", () => {
    const entries = entriesOf(
      line.versions[52].contract.serverFrameSchema.parse(frameOf()),
    );

    expect(entries).toEqual([PLAIN, { ...FLAGGED, personReaction: undefined }]);
    expect(
      entries.some((entry) => Object.hasOwn(entry, "personReaction")),
    ).toBe(false);
  });

  it.each(Array.from({ length: 34 }, (_, index) => index + 19))(
    "is stripped by the frozen frame of 1.%i",
    (minor) => {
      const entries = entriesOf(
        line.versions[minor].contract.serverFrameSchema.parse(frameOf()),
      );

      expect(
        entries.some((entry) => Object.hasOwn(entry, "personReaction")),
      ).toBe(false);
    },
  );
});

describe("chatSubscribeSupportsPersonReaction", () => {
  it.each([
    [{ major: 1, minor: 52 }, false],
    [{ major: 1, minor: 53 }, true],
    [{ major: 1, minor: 60 }, true],
    [{ major: 2, minor: 0 }, false],
    [null, false],
  ])("is decided by the negotiated line %j", (negotiated, expected) => {
    expect(chatSubscribeSupportsPersonReaction(negotiated)).toBe(expected);
  });
});

describe("rowSkeletonEntriesForLine", () => {
  const entries: readonly RowSkeletonEntry[] = [PLAIN, FLAGGED];

  it("strips the flag below 1.53, keeping every other key", () => {
    const projected = rowSkeletonEntriesForLine(entries, {
      major: 1,
      minor: 52,
    });

    expect(projected).toEqual([
      PLAIN,
      { ...FLAGGED, personReaction: undefined },
    ]);
    expect(projected.some((entry) => "personReaction" in entry)).toBe(false);
    // The host's own entries are left as they were.
    expect(entries[1]).toBe(FLAGGED);
  });

  it("strips it for an unnegotiated line", () => {
    expect(
      rowSkeletonEntriesForLine(entries, null).some(
        (entry) => "personReaction" in entry,
      ),
    ).toBe(false);
  });

  it("returns the same array when no entry has the flag", () => {
    const plain: readonly RowSkeletonEntry[] = [PLAIN];

    expect(rowSkeletonEntriesForLine(plain, { major: 1, minor: 52 })).toBe(
      plain,
    );
  });

  it("returns the entries unchanged at 1.53", () => {
    expect(rowSkeletonEntriesForLine(entries, { major: 1, minor: 53 })).toBe(
      entries,
    );
  });
});
