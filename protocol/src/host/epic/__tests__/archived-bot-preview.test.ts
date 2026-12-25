import { describe, expect, it, vi } from "vitest";
import { BULK_QOS_BODY_THRESHOLD_BYTES } from "@traycer/protocol/host-transport/chunking";
import { utf8ByteLength } from "@traycer/protocol/utils/text/utf8";
import {
  ARCHIVED_BOT_PREVIEW_REPLY_MAX_BYTES,
  previewArchivedBotsAnswerForRequest,
  previewArchivedBotsRequestSchema,
  previewArchivedBotsResponseSchema,
  type ArchivedBotPreviewAuthority,
  type ArchivedBotPreviewRow,
  type PreviewArchivedBotsRequest,
} from "../archived-bot-preview";

const task = { epicId: "epic-1", hasDocReplica: false };
const viewer = { viewerUserId: "viewer-1", servingHostId: "serving-1" };
const echoes = { ...task, ...viewer, previousView: null, after: null };
const first = previewArchivedBotsRequestSchema.parse({
  ...task,
  kind: "first",
  view: null,
});
const row = {
  chatId: "bot-a",
  ownerUserId: "different-owner",
  originHostId: "different-origin",
  title: "Research",
  archivedAt: 20,
  updatedAt: 30,
  appearance: { mark: { kind: "mascot", shape: "cat" }, color: null },
  archivedThreadCount: 0,
} satisfies ArchivedBotPreviewRow;
const rows = [
  row,
  { ...row, chatId: "bot-b", archivedAt: null, updatedAt: 20 },
  {
    ...row,
    chatId: "bot-c",
    archivedAt: 18,
    title: "",
    archivedThreadCount: 2,
  },
] as const;
const firstPage = {
  ...echoes,
  kind: "page",
  view: "view-1",
  transition: "bootstrap",
  rows,
  next: "cursor-1",
};
const firstAuthority: ArchivedBotPreviewAuthority = {
  ...task,
  ...viewer,
  requestGeneration: 1,
  currentGeneration: 1,
  currentView: null,
  currentCursor: null,
  lastRow: null,
  heldChatIds: new Set(),
  firstPage: null,
};

describe("epic.previewArchivedBots@1.0", () => {
  it("pairs addressed first pages including an empty certified view", () => {
    const empty = { ...firstPage, rows: [], next: null };
    for (const reply of [empty, firstPage]) {
      expect(
        previewArchivedBotsAnswerForRequest(first, reply, firstAuthority),
      ).toEqual(reply);
    }
  });

  it.each([
    { ...first, limit: 1 },
    { ...first, cursor: "extra" },
    { ...first, viewerUserId: "caller-supplied" },
    { ...first, kind: "continue", cursor: "cursor", view: null },
    { ...first, kind: "continue", cursor: "opaque.with.dot", view: "view" },
    { ...first, view: "x".repeat(2_049) },
    { ...first, epicId: "💬".repeat(65) },
  ])("rejects an invalid request %#", (value) => {
    expect(previewArchivedBotsRequestSchema.safeParse(value).success).toBe(
      false,
    );
  });

  it.each([
    { ...row, threadIds: [] },
    { ...row, route: "routing" },
    { ...row, archivedThreadCount: -1 },
    { ...row, archivedThreadCount: 1.5 },
    { ...row, archivedThreadCount: Number.MAX_SAFE_INTEGER + 1 },
    { ...row, title: "", archivedThreadCount: 0 },
    { ...row, title: "💬".repeat(1_025) },
  ])("declines an invalid display row %#", (value) => {
    expect(
      previewArchivedBotsResponseSchema.safeParse({
        ...firstPage,
        rows: [value],
        next: null,
      }).success,
    ).toBe(false);
  });

  it.each([
    { ...row.appearance, routing: "extra" },
    { ...row.appearance, mark: { ...row.appearance.mark, extra: true } },
  ])(
    "accepts a row and drops a part of its look it does not know %#",
    (look) => {
      const parsed = previewArchivedBotsResponseSchema.parse({
        ...firstPage,
        rows: [{ ...row, appearance: look }],
        next: null,
      });

      expect(parsed).toMatchObject({ kind: "page" });
      expect(parsed.kind === "page" ? parsed.rows : []).toStrictEqual([row]);
    },
  );

  it("accepts a row whose look names a sheet icon, and keeps it", () => {
    const appearance = {
      ...row.appearance,
      sprite: { sheet: "robots.avatars-4x2.png", cell: 5 },
    };
    const parsed = previewArchivedBotsResponseSchema.parse({
      ...firstPage,
      rows: [{ ...row, appearance }],
      next: null,
    });

    expect(parsed.kind === "page" ? parsed.rows : []).toStrictEqual([
      { ...row, appearance },
    ]);
  });

  it.each([
    {
      ...firstPage,
      rows: [...rows, { ...row, chatId: "bot-d", archivedAt: 17 }],
    },
    { ...firstPage, rows: rows.slice(0, 2) },
    { ...firstPage, rows: [rows[1], rows[0], rows[2]] },
    {
      ...firstPage,
      rows: [row, rows[1], { ...row, ownerUserId: "other", archivedAt: 18 }],
    },
    { ...firstPage, previousView: "already-held" },
    { ...firstPage, after: "after" },
    { ...firstPage, previousView: "view-1", transition: "reset" },
    {
      ...firstPage,
      previousView: "view-1",
      after: "cursor-1",
      transition: "stable",
    },
  ])("declines inconsistent page evidence %#", (value) => {
    expect(previewArchivedBotsResponseSchema.safeParse(value).success).toBe(
      false,
    );
  });

  it("pairs the reply only to the authenticated viewer, address and in-flight publication", () => {
    for (const mismatch of [
      { epicId: "other-task" },
      { hasDocReplica: true },
      { viewerUserId: row.ownerUserId },
      { servingHostId: row.originHostId },
    ]) {
      expect(
        previewArchivedBotsAnswerForRequest(
          first,
          { ...firstPage, ...mismatch },
          firstAuthority,
        ),
      ).toBeNull();
    }
    for (const mismatch of [
      { currentView: "other-view" },
      { currentGeneration: firstAuthority.currentGeneration + 1 },
      { epicId: "other-task" },
      { hasDocReplica: true },
    ]) {
      expect(
        previewArchivedBotsAnswerForRequest(first, firstPage, {
          ...firstAuthority,
          ...mismatch,
        }),
      ).toBeNull();
    }
  });

  const repeatedFirst = previewArchivedBotsRequestSchema.parse({
    ...first,
    view: firstPage.view,
  });
  const continuing = previewArchivedBotsRequestSchema.parse({
    ...task,
    kind: "continue",
    view: firstPage.view,
    cursor: firstPage.next,
  });
  const heldAuthority: ArchivedBotPreviewAuthority = {
    ...firstAuthority,
    currentView: firstPage.view,
    currentCursor: firstPage.next,
    firstPage: { rows, next: firstPage.next },
    lastRow: rows[2],
    heldChatIds: new Set(rows.map((held) => held.chatId)),
  };
  const repeatedPage = {
    ...firstPage,
    previousView: firstPage.view,
    transition: "stable",
  };
  const suffix = {
    ...repeatedPage,
    after: firstPage.next,
    rows: [{ ...row, chatId: "bot-d", archivedAt: 18 }],
    next: null,
  };
  const pair = (request: PreviewArchivedBotsRequest, reply: unknown) =>
    previewArchivedBotsAnswerForRequest(request, reply, heldAuthority);

  it("keeps the first page and positive next on a stable repeated read", () => {
    expect(pair(repeatedFirst, repeatedPage)).toEqual(repeatedPage);
    for (const changed of [
      { rows: [{ ...row, archivedThreadCount: 1 }, ...rows.slice(1)] },
      { next: "new-cursor" },
      { rows: [], next: null },
    ]) {
      expect(pair(repeatedFirst, { ...repeatedPage, ...changed })).toBeNull();
    }
  });

  it("requires a retained first page to publish stable revalidation", () => {
    expect(
      previewArchivedBotsAnswerForRequest(repeatedFirst, repeatedPage, {
        ...heldAuthority,
        firstPage: null,
        lastRow: null,
        heldChatIds: new Set(),
        currentCursor: null,
      }),
    ).toBeNull();
  });

  it("accepts a replacement first page only under a distinct view, even at the same address", () => {
    const replacement = {
      ...repeatedPage,
      view: "view-2",
      transition: "reset",
    };
    expect(pair(repeatedFirst, replacement)).toEqual(replacement);
    expect(
      pair(continuing, { ...replacement, after: firstPage.next }),
    ).toBeNull();
  });

  it("accepts a terminal suffix past the same-timestamp boundary in JS order", () => {
    expect(pair(continuing, suffix)).toEqual(suffix);
    expect(
      previewArchivedBotsAnswerForRequest(continuing, suffix, {
        ...heldAuthority,
        currentCursor: "already-advanced",
      }),
    ).toBeNull();
  });

  it.each([
    {
      reason: "repeats a held ID",
      rows: [{ ...row, chatId: "bot-a", archivedAt: 17 }],
    },
    {
      reason: "precedes the boundary on a tie",
      rows: [{ ...row, chatId: "bot-B", archivedAt: 18 }],
    },
    {
      reason: "is newer than the boundary",
      rows: [{ ...row, chatId: "bot-z", archivedAt: 19 }],
    },
    { reason: "is empty after a positive next", rows: [] },
  ])("rejects a suffix that $reason", ({ rows: pageRows }) => {
    expect(pair(continuing, { ...suffix, rows: pageRows })).toBeNull();
  });

  it("rejects a suffix that repeats an ID held far from the boundary, whatever the last held row is", () => {
    // `bot-distant` was accepted on an earlier page; only its ID is held.
    const distant = {
      ...heldAuthority,
      heldChatIds: new Set([...heldAuthority.heldChatIds, "bot-distant"]),
    };
    const repeats = {
      ...suffix,
      rows: [{ ...row, chatId: "bot-distant", archivedAt: 17 }],
    };
    expect(
      previewArchivedBotsAnswerForRequest(continuing, repeats, distant),
    ).toBeNull();
    expect(
      previewArchivedBotsAnswerForRequest(continuing, suffix, distant),
    ).toEqual(suffix);
    // A different last row moves the boundary the suffix must follow.
    const later = {
      ...distant,
      lastRow: { ...row, chatId: "bot-e", archivedAt: 16 },
    };
    expect(
      previewArchivedBotsAnswerForRequest(continuing, suffix, later),
    ).toBeNull();
  });

  it("distinguishes explicit expiry and unavailability from certified EOF", () => {
    const continued = {
      ...echoes,
      previousView: firstPage.view,
      after: firstPage.next,
    };
    const expired = { ...continued, kind: "expired" };
    expect(pair(continuing, expired)).toEqual(expired);
    for (const reason of ["transient", "incomplete", "byte-limit"]) {
      const unavailable = { ...continued, kind: "unavailable", reason };
      expect(pair(continuing, unavailable)).toEqual(unavailable);
      expect(pair(continuing, { ...unavailable, rows: [] })).toBeNull();
    }
    expect(pair(continuing, { ...expired, view: "unexpected" })).toBeNull();
    expect(pair(repeatedFirst, expired)).toBeNull();
  });

  it("refuses oversized fields and page cardinality before encoding a body", () => {
    const longId = "i".repeat(257);
    const longTitle = "t".repeat(4_097);
    const unvisitedTitle = "would be encoded if the rows were parsed";
    const extraRows = Array.from({ length: 4 }, (_, index) => ({
      ...row,
      chatId: `bot-${index}`,
      title: unvisitedTitle,
    }));
    const oversized = [
      { ...firstPage, epicId: longId },
      { ...firstPage, rows: [{ ...row, title: longTitle }] },
      {
        ...firstPage,
        rows: [{ ...row, title: "💬".repeat(1_025) }],
        next: null,
      },
      {
        ...firstPage,
        rows: [{ ...row, appearance: { ...row.appearance, color: longTitle } }],
        next: null,
      },
      { ...firstPage, rows: extraRows },
    ];
    const encode = vi.spyOn(TextEncoder.prototype, "encode");
    const stringify = vi.spyOn(JSON, "stringify");
    try {
      const outcomes = oversized.map(
        (value) => previewArchivedBotsResponseSchema.safeParse(value).success,
      );
      const stringifiedPage = stringify.mock.calls.some(
        ([input]: readonly unknown[]) =>
          typeof input === "object" &&
          input !== null &&
          "kind" in input &&
          input.kind === "page",
      );
      expect(outcomes).toEqual(oversized.map(() => false));
      expect(stringifiedPage).toBe(false);
      expect(encode).not.toHaveBeenCalledWith(longId);
      expect(encode).not.toHaveBeenCalledWith(longTitle);
      expect(encode).not.toHaveBeenCalledWith(unvisitedTitle);
    } finally {
      stringify.mockRestore();
      encode.mockRestore();
    }
  });

  it("fits three max-width, maximally escaped display rows inside the body and envelope budgets", () => {
    const id = "\u0001".repeat(256);
    const appearanceText = "\u0001".repeat(64);
    const full = {
      ...repeatedPage,
      epicId: id,
      viewerUserId: id,
      servingHostId: id,
      previousView: "v".repeat(2_048),
      view: "v".repeat(2_048),
      after: "a".repeat(2_048),
      next: "n".repeat(2_048),
      rows: rows.map((bot, index) => ({
        ...bot,
        chatId: id.slice(1) + String(index),
        ownerUserId: id,
        originHostId: id,
        title: "\u0001".repeat(4_096),
        archivedAt: Number.MAX_SAFE_INTEGER,
        updatedAt: Number.MAX_SAFE_INTEGER,
        archivedThreadCount: Number.MAX_SAFE_INTEGER,
        appearance: {
          mark: { kind: "mascot", shape: appearanceText },
          color: appearanceText.slice(0, 32),
          eyewear: appearanceText,
          accessory: appearanceText,
          createdColor: appearanceText.slice(0, 32),
          sprite: { sheet: "\u0001".repeat(255), cell: 63 },
        },
      })),
    };
    const parsed = previewArchivedBotsResponseSchema.parse(full);
    expect(utf8ByteLength(JSON.stringify(parsed))).toBeLessThanOrEqual(
      ARCHIVED_BOT_PREVIEW_REPLY_MAX_BYTES,
    );
    expect(
      utf8ByteLength(
        JSON.stringify({
          kind: "response",
          requestId: "id",
          method: "epic.previewArchivedBots",
          schemaVersion: { major: 1, minor: 0 },
          result: parsed,
          error: null,
        }),
      ),
    ).toBeLessThan(BULK_QOS_BODY_THRESHOLD_BYTES);
  });
});
