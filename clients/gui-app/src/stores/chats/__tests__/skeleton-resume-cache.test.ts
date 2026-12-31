import { beforeEach, describe, expect, it } from "vitest";
import type {
  OutsideRow,
  RowSkeletonEntry,
} from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import {
  SKELETON_RESUME_BLOCK_SIZE,
  buildSkeletonResumeOffer,
} from "@traycer/protocol/persistence/chat-transcript/skeleton-resume";
import {
  SKELETON_RESUME_CACHE_MAX_CHARS,
  SKELETON_RESUME_CACHE_MAX_CHATS,
  forgetAllSkeletonsForResume,
  readSkeletonForResume,
  rememberSkeletonForResume,
  skeletonResumeCacheStatsForTests,
  type SkeletonResumeCacheKey,
} from "@/stores/chats/skeleton-resume-cache";
import {
  emptyTranscriptWindow,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";

const BLOCK = SKELETON_RESUME_BLOCK_SIZE;

function entries(count: number, tag: string): RowSkeletonEntry[] {
  return Array.from({ length: count }, (_, ordinal) => ({
    rowId: `${tag}-${ordinal}`,
    createdAt: ordinal,
    role: "user" as const,
    byteLength: 10,
    bodyDigest: `${tag}-d${ordinal}`,
    preview: `first line of ${tag} ${ordinal}`,
  }));
}

function completeWindow(
  skeleton: readonly RowSkeletonEntry[],
): TranscriptWindow {
  return {
    ...emptyTranscriptWindow(),
    rowCount: skeleton.length,
    skeleton,
    skeletonComplete: true,
    skeletonStreamCoveredThrough: skeleton.length,
  };
}

function key(chatId: string): SkeletonResumeCacheKey {
  return { userId: "user-1", hostId: "host-1", epicId: "epic-1", chatId };
}

beforeEach(() => {
  forgetAllSkeletonsForResume();
});

describe("the closed-chat skeleton cache", () => {
  it("keeps exactly what the window could have offered, and hands it back", () => {
    const skeleton = entries(2 * BLOCK + 30, "a");
    rememberSkeletonForResume(key("a"), completeWindow(skeleton));
    const cached = readSkeletonForResume(key("a"), "detailed");
    const offer = buildSkeletonResumeOffer(skeleton, skeleton.length);
    expect(cached?.claim).toEqual(offer?.claim);
    expect(cached?.readEntries()).toEqual(skeleton.slice(0, 2 * BLOCK));
  });

  it("keeps a reaction row's flag through the cache, so the claim rebuilds from what it reads back", () => {
    const skeleton = entries(BLOCK, "a").map((value, ordinal) =>
      ordinal === 5 ? { ...value, personReaction: true as const } : value,
    );
    rememberSkeletonForResume(key("a"), completeWindow(skeleton));
    const cached = readSkeletonForResume(key("a"), "detailed");

    const read = cached?.readEntries();
    expect(read).toEqual(skeleton);
    expect(read?.[5]?.personReaction).toBe(true);
    // The claim digests the flag: entries that lost it would rebuild another
    // claim, and the cache would be dropped as stale.
    expect(buildSkeletonResumeOffer(read ?? [], BLOCK)?.claim).toEqual(
      cached?.claim,
    );
  });

  it("keeps outside activity facts through the cache, so a resumed index retains its counts", () => {
    const outside: OutsideRow = {
      kind: "arrival",
      provider: "slack",
      placeId: "channel-1",
      name: "#eng",
      conversation: "thread-1",
      messageId: "outside-1",
      category: "message",
      count: 1,
      replyable: true,
      activity: "ended",
      at: 17,
    };
    const skeleton = entries(BLOCK, "outside").map((value, ordinal) =>
      ordinal === 5 ? { ...value, outside } : value,
    );

    rememberSkeletonForResume(key("outside"), completeWindow(skeleton));
    const cached = readSkeletonForResume(key("outside"), "detailed");
    const resumed = cached?.readEntries();

    expect(resumed).toEqual(skeleton);
    expect(buildSkeletonResumeOffer(resumed ?? [], BLOCK)?.claim).toEqual(
      cached?.claim,
    );
  });

  it("offers one chat's rows to that chat, user and host only", () => {
    rememberSkeletonForResume(key("a"), completeWindow(entries(BLOCK, "a")));
    expect(readSkeletonForResume(key("b"), "detailed")).toBe(null);
    expect(
      readSkeletonForResume({ ...key("a"), userId: "user-2" }, "detailed"),
    ).toBe(null);
    expect(
      readSkeletonForResume({ ...key("a"), hostId: "host-2" }, "detailed"),
    ).toBe(null);
  });

  it("forgets a chat whose closing window it cannot trust", () => {
    rememberSkeletonForResume(key("a"), completeWindow(entries(BLOCK, "a")));
    rememberSkeletonForResume(key("a"), {
      ...completeWindow(entries(BLOCK, "a")),
      invalidated: true,
    });
    expect(readSkeletonForResume(key("a"), "detailed")).toBe(null);
    expect(skeletonResumeCacheStatsForTests("detailed")).toEqual({
      chats: 0,
      chars: 0,
    });
  });

  it("holds at most SKELETON_RESUME_CACHE_MAX_CHATS, dropping the least recently used", () => {
    for (let index = 0; index <= SKELETON_RESUME_CACHE_MAX_CHATS; index += 1) {
      rememberSkeletonForResume(
        key(`c${index}`),
        completeWindow(entries(BLOCK, `c${index}`)),
      );
      // Reading the first one keeps it warm through every later insert.
      if (index > 0) readSkeletonForResume(key("c0"), "detailed");
    }
    expect(skeletonResumeCacheStatsForTests("detailed").chats).toBe(
      SKELETON_RESUME_CACHE_MAX_CHATS,
    );
    expect(readSkeletonForResume(key("c0"), "detailed")).not.toBe(null);
    expect(readSkeletonForResume(key("c1"), "detailed")).toBe(null);
  });

  it("stays inside its character budget", () => {
    // Rows sized so fewer than SKELETON_RESUME_CACHE_MAX_CHATS of them
    // overflow the budget: about 600k characters a chat.
    const wide = (tag: string): RowSkeletonEntry[] =>
      entries(8 * BLOCK, tag).map((value) => ({
        ...value,
        preview: `${tag}-${"x".repeat(190)}`,
      }));
    for (let index = 0; index < SKELETON_RESUME_CACHE_MAX_CHATS; index += 1) {
      rememberSkeletonForResume(
        key(`w${index}`),
        completeWindow(wide(`w${index}`)),
      );
      expect(
        skeletonResumeCacheStatsForTests("detailed").chars,
      ).toBeLessThanOrEqual(SKELETON_RESUME_CACHE_MAX_CHARS);
    }
    // The budget, not the chat cap, is what evicted.
    expect(skeletonResumeCacheStatsForTests("detailed").chats).toBeLessThan(
      SKELETON_RESUME_CACHE_MAX_CHATS,
    );
    expect(readSkeletonForResume(key("w0"), "detailed")).toBe(null);
    expect(
      readSkeletonForResume(
        key(`w${SKELETON_RESUME_CACHE_MAX_CHATS - 1}`),
        "detailed",
      ),
    ).not.toBe(null);
  });

  it("is dropped whole when the identity goes away", () => {
    rememberSkeletonForResume(key("a"), completeWindow(entries(BLOCK, "a")));
    forgetAllSkeletonsForResume();
    expect(readSkeletonForResume(key("a"), "detailed")).toBe(null);
  });
});

function focusedWindow(
  skeleton: readonly RowSkeletonEntry[],
): TranscriptWindow {
  return { ...completeWindow(skeleton), focused: { ruleVersion: 1 } };
}

describe("a chat's two saved indexes", () => {
  const every = entries(2 * BLOCK, "every");
  const listed = entries(BLOCK, "listed");

  it("keeps each with its own rows", () => {
    rememberSkeletonForResume(key("a"), completeWindow(every));
    rememberSkeletonForResume(key("a"), focusedWindow(listed));

    expect(readSkeletonForResume(key("a"), "detailed")?.readEntries()).toEqual(
      every,
    );
    expect(readSkeletonForResume(key("a"), "focused")?.readEntries()).toEqual(
      listed,
    );
  });

  it.each([
    ["under one block", focusedWindow(entries(BLOCK - 1, "short"))],
    ["incomplete", { ...focusedWindow(listed), skeletonComplete: false }],
    ["invalidated", { ...focusedWindow(listed), invalidated: true }],
  ])("forgets only the Focused one on a window %s", (_what, window) => {
    rememberSkeletonForResume(key("a"), completeWindow(every));
    rememberSkeletonForResume(key("a"), focusedWindow(listed));
    rememberSkeletonForResume(key("a"), window);

    expect(skeletonResumeCacheStatsForTests("focused").chats).toBe(0);
    expect(readSkeletonForResume(key("a"), "detailed")?.readEntries()).toEqual(
      every,
    );
  });

  it("offers the index of every row for a missing Focused one, never the reverse", () => {
    rememberSkeletonForResume(key("a"), completeWindow(every));
    rememberSkeletonForResume(key("b"), focusedWindow(listed));

    expect(readSkeletonForResume(key("a"), "focused")?.readEntries()).toEqual(
      every,
    );
    expect(readSkeletonForResume(key("b"), "detailed")).toBe(null);
  });

  it("bounds chats, not entries: a full set of chats keeps both of each", () => {
    const chats = Array.from(
      { length: SKELETON_RESUME_CACHE_MAX_CHATS },
      (_, index) => `c${index}`,
    );
    for (const chat of chats) {
      rememberSkeletonForResume(key(chat), completeWindow(every));
      rememberSkeletonForResume(key(chat), focusedWindow(listed));
    }

    for (const chat of chats) {
      expect(
        readSkeletonForResume(key(chat), "detailed")?.readEntries(),
      ).toEqual(every);
      expect(
        readSkeletonForResume(key(chat), "focused")?.readEntries(),
      ).toEqual(listed);
    }
  });
});
