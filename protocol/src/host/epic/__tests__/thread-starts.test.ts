import { describe, expect, it } from "vitest";
import {
  epicReadThreadStartsV10,
  epicReadThreadStartsV11,
} from "@traycer/protocol/host/epic/contracts";
import {
  THREAD_STARTS_READ_MAX_THREADS,
  readThreadStartsRequestSchema,
  readThreadStartsResponseSchema,
} from "@traycer/protocol/host/epic/thread-starts";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";

const validThread = { chatId: "chat-1", ownerUserId: "user-1" };

const makeThreads = (count: number) =>
  Array.from({ length: count }, (_, i) => ({
    chatId: `chat-${i}`,
    ownerUserId: `user-${i}`,
  }));

describe("epic.readThreadStarts", () => {
  it("accepts 1 to THREAD_STARTS_READ_MAX_THREADS threads and refuses 0 or 101", () => {
    expect(THREAD_STARTS_READ_MAX_THREADS).toBe(100);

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

  it("refuses a duplicate (ownerUserId, chatId) pair in a request, while keeping same chatId across owners distinct", () => {
    expect(
      readThreadStartsRequestSchema.safeParse({
        epicId: "epic-1",
        threads: [validThread, { ...validThread }],
      }).success,
    ).toBe(false);
    expect(
      readThreadStartsRequestSchema.safeParse({
        epicId: "epic-1",
        threads: [
          { chatId: "chat-1", ownerUserId: "user-1" },
          { chatId: "chat-1", ownerUserId: "user-2" },
        ],
      }).success,
    ).toBe(true);
  });

  it("returns exact response entries with extra keys stripped, accepts unknown and empty, and refuses other states", () => {
    expect(
      readThreadStartsResponseSchema.safeParse({
        threads: [
          {
            chatId: "chat-1",
            ownerUserId: "owner-a",
            start: "present",
            anchorText: "secret",
          },
          {
            chatId: "chat-1",
            ownerUserId: "owner-b",
            start: "removed",
            anchorText: "secret",
          },
        ],
      }),
    ).toEqual({
      success: true,
      data: {
        threads: [
          { chatId: "chat-1", ownerUserId: "owner-a", start: "present" },
          { chatId: "chat-1", ownerUserId: "owner-b", start: "removed" },
        ],
      },
    });

    expect(
      readThreadStartsResponseSchema.safeParse({
        threads: [{ ...validThread, start: "unknown" }],
      }),
    ).toEqual({
      success: true,
      data: { threads: [{ ...validThread, start: "unknown" }] },
    });
    expect(readThreadStartsResponseSchema.safeParse({ threads: [] })).toEqual({
      success: true,
      data: { threads: [] },
    });
    expect(
      readThreadStartsResponseSchema.safeParse({
        threads: [{ ...validThread, start: "deleted" }],
      }).success,
    ).toBe(false);
  });

  it("refuses duplicate pairs and more than THREAD_STARTS_READ_MAX_THREADS results in a response", () => {
    expect(
      readThreadStartsResponseSchema.safeParse({
        threads: [
          { ...validThread, start: "present" },
          { ...validThread, start: "removed" },
        ],
      }).success,
    ).toBe(false);
    expect(
      readThreadStartsResponseSchema.safeParse({
        threads: makeThreads(THREAD_STARTS_READ_MAX_THREADS + 1).map(
          (thread) => ({ ...thread, start: "present" }),
        ),
      }).success,
    ).toBe(false);
  });

  it("keeps pairs distinct when an id contains a NUL byte", () => {
    const first = { ownerUserId: "a", chatId: "b\u0000c" };
    const second = { ownerUserId: "a\u0000b", chatId: "c" };
    expect(
      readThreadStartsRequestSchema.safeParse({
        epicId: "epic-1",
        threads: [first, second],
      }).success,
    ).toBe(true);
    expect(
      readThreadStartsResponseSchema.safeParse({
        threads: [
          { ...first, start: "present" },
          { ...second, start: "removed" },
        ],
      }).success,
    ).toBe(true);
  });

  it("registers epic.readThreadStarts as an optional 1.1 method off the released floor", () => {
    const entry = hostRpcRegistry["epic.readThreadStarts"];
    expect(entry.degrade).toEqual({ kind: "unsupported" });
    expect(entry[1].latestMinor).toBe(1);
    expect(entry[1].versions[1].contract).toBe(epicReadThreadStartsV11);
    expect(entry[1].versions[0].contract).toBe(epicReadThreadStartsV10);
    expect(entry[1].versions[0].contract.schemaVersion).toEqual({
      major: 1,
      minor: 0,
    });
    expect(RELEASED_FLOOR_METHOD_NAMES).not.toContain("epic.readThreadStarts");
  });

  it("carries the start's message from 1.1, and drops it for a 1.0 caller", () => {
    const reply = {
      threads: [
        {
          ...validThread,
          start: "present" as const,
          message: { from: "bot" as const, text: "Done" },
        },
      ],
    };
    expect(epicReadThreadStartsV11.responseSchema.parse(reply)).toEqual(reply);
    expect(epicReadThreadStartsV10.responseSchema.parse(reply)).toEqual({
      threads: [{ ...validThread, start: "present" }],
    });
  });
});
