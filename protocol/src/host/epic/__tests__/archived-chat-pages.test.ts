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
    const row = {
      ...parent,
      chatId: "worker",
      kind: "worker",
      title: "",
      createdAt: 1,
      updatedAt: 2,
      archivedAt: null,
    };
    const answer = archivedChatPagesResponseSchema.parse({
      kind: "window",
      group: workers,
      rows: [row],
      next: "next",
    });
    if (answer.kind !== "window") throw new Error("Expected a window");
    expect(archivedChatPagesMatchRequest(request, answer)).toBe(true);
    expect(
      archivedChatPagesMatchRequest(request, { ...answer, group: threads }),
    ).toBe(false);
    expect(
      archivedChatPagesResponseSchema.safeParse({
        ...answer,
        rows: [{ ...row, kind: "thread" }],
      }).success,
    ).toBe(false);
  });
});
