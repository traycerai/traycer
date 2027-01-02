import { describe, expect, it } from "vitest";
import {
  archivedChatPagesMatchRequest,
  archivedChatPagesRequestSchema,
  archivedChatPagesResponseSchema,
} from "../archived-chat-pages";

const scope = { epicId: "epic", hasDocReplica: false };
const parent = { chatId: "bot", ownerUserId: "owner", originHostId: "host" };
const threads = { kind: "threads", parent } as const;
const workers = { kind: "workers", parent } as const;
const workerRow = {
  ...parent,
  chatId: "worker",
  kind: "worker",
  title: "",
  createdAt: 1,
  updatedAt: 2,
  archivedAt: null,
} as const;

describe("archived windows", () => {
  it("validates bounded offset windows and counts separate exact groups", () => {
    const window = {
      ...scope,
      kind: "window",
      group: workers,
      limit: 25,
      position: { kind: "offset", offset: 50_000 },
    };
    expect(archivedChatPagesRequestSchema.safeParse(window).success).toBe(true);
    expect(
      archivedChatPagesRequestSchema.safeParse({ ...window, limit: 101 })
        .success,
    ).toBe(false);
    expect(
      archivedChatPagesRequestSchema.safeParse({
        ...scope,
        kind: "counts",
        groups: [threads, workers],
      }).success,
    ).toBe(true);
    expect(
      archivedChatPagesRequestSchema.safeParse({
        ...scope,
        kind: "counts",
        groups: [workers, workers],
      }).success,
    ).toBe(false);
  });

  it("requires the requested parent, role and group in a forwarded window", () => {
    const request = archivedChatPagesRequestSchema.parse({
      ...scope,
      kind: "window",
      group: workers,
      limit: 1,
      position: { kind: "after", cursor: "cursor" },
    });
    const answer = archivedChatPagesResponseSchema.parse({
      kind: "window",
      group: workers,
      rows: [workerRow],
      next: "next",
    });
    if (answer.kind !== "window") throw new Error("Expected a window");
    expect(archivedChatPagesMatchRequest(request, answer)).toBe(true);
    expect(
      archivedChatPagesMatchRequest(request, { ...answer, group: threads }),
    ).toBe(false);
    for (const key of ["chatId", "ownerUserId", "originHostId"] as const) {
      expect(
        archivedChatPagesMatchRequest(request, {
          ...answer,
          group: { ...workers, parent: { ...parent, [key]: "other" } },
        }),
      ).toBe(false);
    }
    expect(
      archivedChatPagesResponseSchema.safeParse({
        ...answer,
        rows: [{ ...workerRow, kind: "thread" }],
      }).success,
    ).toBe(false);
  });

  it("requires forwarded counts to cover the exact requested groups in order", () => {
    const request = archivedChatPagesRequestSchema.parse({
      ...scope,
      kind: "counts",
      groups: [threads, workers],
    });
    const threadCount = { kind: "count", count: 2, group: threads } as const;
    const workerCount = { kind: "incomplete", group: workers } as const;
    expect(
      archivedChatPagesMatchRequest(request, {
        kind: "counts",
        counts: [threadCount, workerCount],
      }),
    ).toBe(true);
    expect(
      archivedChatPagesMatchRequest(request, {
        kind: "counts",
        counts: [workerCount, threadCount],
      }),
    ).toBe(false);
    expect(
      archivedChatPagesMatchRequest(request, {
        kind: "counts",
        counts: [
          threadCount,
          workerCount,
          {
            kind: "count",
            count: 1,
            group: { kind: "bots" },
          },
        ],
      }),
    ).toBe(false);
  });

  it("checks the requested window size and the lookahead", () => {
    const request = archivedChatPagesRequestSchema.parse({
      ...scope,
      kind: "window",
      group: workers,
      limit: 2,
      position: { kind: "offset", offset: 0 },
    });
    const answer = {
      kind: "window",
      group: workers,
      rows: [workerRow],
    } as const;
    expect(
      archivedChatPagesMatchRequest(request, {
        ...answer,
        rows: [...answer.rows],
        next: null,
      }),
    ).toBe(true);
    expect(
      archivedChatPagesMatchRequest(request, {
        ...answer,
        rows: [...answer.rows],
        next: "next",
      }),
    ).toBe(false);
    expect(
      archivedChatPagesMatchRequest(request, {
        ...answer,
        rows: [
          workerRow,
          { ...workerRow, chatId: "second" },
          { ...workerRow, chatId: "third" },
        ],
        next: null,
      }),
    ).toBe(false);
  });

  it("allows only one winning copy of each chat ID in a window", () => {
    expect(
      archivedChatPagesResponseSchema.safeParse({
        kind: "window",
        group: workers,
        next: null,
        rows: [workerRow, { ...workerRow, ownerUserId: "other-owner" }],
      }).success,
    ).toBe(false);
  });
});
