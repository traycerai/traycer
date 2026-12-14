import { describe, expect, it } from "vitest";
import { epicReadThreadStartsV10 } from "@traycer/protocol/host/epic/contracts";
import {
  THREAD_STARTS_READ_MAX_THREADS,
  readThreadStartsRequestSchema,
  readThreadStartsResponseSchema,
} from "@traycer/protocol/host/epic/thread-starts";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";

const validThread = { chatId: "chat-1", ownerUserId: "user-1" };

describe("epic.readThreadStarts", () => {
  it("accepts 1 to THREAD_STARTS_READ_MAX_THREADS threads and refuses 0 or 101", () => {
    expect(THREAD_STARTS_READ_MAX_THREADS).toBe(100);
    const makeThreads = (count: number) =>
      Array.from({ length: count }, (_, i) => ({
        chatId: `chat-${i}`,
        ownerUserId: `user-${i}`,
      }));

    expect(
      readThreadStartsRequestSchema.safeParse({
        epicId: "epic-1",
        threads: makeThreads(1),
      }).success,
    ).toBe(true);
    expect(
      readThreadStartsRequestSchema.safeParse({
        epicId: "epic-1",
        threads: makeThreads(THREAD_STARTS_READ_MAX_THREADS),
      }).success,
    ).toBe(true);
    expect(
      readThreadStartsRequestSchema.safeParse({
        epicId: "epic-1",
        threads: [],
      }).success,
    ).toBe(false);
    expect(
      readThreadStartsRequestSchema.safeParse({
        epicId: "epic-1",
        threads: makeThreads(THREAD_STARTS_READ_MAX_THREADS + 1),
      }).success,
    ).toBe(false);
  });

  it("refuses an empty epicId, chatId, or ownerUserId", () => {
    expect(
      readThreadStartsRequestSchema.safeParse({
        epicId: "",
        threads: [validThread],
      }).success,
    ).toBe(false);
    expect(
      readThreadStartsRequestSchema.safeParse({
        epicId: "epic-1",
        threads: [{ ...validThread, chatId: "" }],
      }).success,
    ).toBe(false);
    expect(
      readThreadStartsRequestSchema.safeParse({
        epicId: "epic-1",
        threads: [{ ...validThread, ownerUserId: "" }],
      }).success,
    ).toBe(false);
  });

  it("accepts present, removed, unknown, and an empty threads list, and refuses other states", () => {
    for (const start of ["present", "removed", "unknown"]) {
      expect(
        readThreadStartsResponseSchema.safeParse({
          threads: [{ ...validThread, start }],
        }).success,
      ).toBe(true);
    }
    expect(
      readThreadStartsResponseSchema.safeParse({ threads: [] }).success,
    ).toBe(true);
    expect(
      readThreadStartsResponseSchema.safeParse({
        threads: [{ ...validThread, start: "deleted" }],
      }).success,
    ).toBe(false);
  });

  it("registers epic.readThreadStarts as an optional 1.0 method off the released floor", () => {
    const entry = hostRpcRegistry["epic.readThreadStarts"];
    expect(entry.degrade).toEqual({ kind: "unsupported" });
    expect(entry[1].latestMinor).toBe(0);
    expect(entry[1].versions[0].contract).toBe(epicReadThreadStartsV10);
    expect(entry[1].versions[0].contract.schemaVersion).toEqual({
      major: 1,
      minor: 0,
    });
    expect(RELEASED_FLOOR_METHOD_NAMES).not.toContain("epic.readThreadStarts");
  });
});
