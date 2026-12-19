import { describe, expect, it, vi } from "vitest";
import {
  hostNotificationsTaskIndicatorChatsRequestSchema,
  hostNotificationsTaskIndicatorChatsResponseSchema,
  TASK_INDICATOR_CHATS_MAX_ID_UTF8_BYTES,
  TASK_INDICATOR_CHATS_MAX_IDS,
  TASK_INDICATOR_CHATS_MAX_TOTAL_UTF8_BYTES,
  taskIndicatorChatsAnswer,
} from "@traycer/protocol/host/notifications/contracts";
import { utf8ByteLength } from "@traycer/protocol/utils/text/utf8";

/** U+FFFF: before U+1F600 by code point, after it in UTF-16 order. */
const LAST_BMP = String.fromCodePoint(0xffff);

const requestOf = (epicId: string) =>
  hostNotificationsTaskIndicatorChatsRequestSchema.safeParse({ epicId })
    .success;
const chatsOf = (chatIds: unknown) =>
  hostNotificationsTaskIndicatorChatsResponseSchema.safeParse({
    kind: "chats",
    chatIds,
  }).success;

/** `count` distinct ids in order, each `width` ASCII bytes. */
function orderedIds(count: number, width: number): string[] {
  return Array.from(
    { length: count },
    (_, index) => `${"x".repeat(width - 3)}${String(index).padStart(3, "0")}`,
  );
}

/** Sixteen ids of the id limit: exactly the total limit, in order. */
const IDS_AT_TOTAL_LIMIT = Array.from(
  { length: 16 },
  (_, index) =>
    `${"x".repeat(TASK_INDICATOR_CHATS_MAX_ID_UTF8_BYTES - 1)}${String.fromCharCode(97 + index)}`,
);

describe("host.notifications.taskIndicatorChats request", () => {
  it("refuses an empty task id", () => {
    expect(requestOf("")).toBe(false);
  });

  it.each([
    ["1,024 ASCII bytes", "x".repeat(1_024), true],
    ["1,025 ASCII bytes", "x".repeat(1_025), false],
    [
      "1,024 bytes of three-byte characters and one ASCII",
      `${"€".repeat(341)}x`,
      true,
    ],
    [
      "1,025 bytes of three-byte characters and ASCII",
      `${"€".repeat(341)}xy`,
      false,
    ],
    ["256 four-byte characters, 1,024 bytes", "😀".repeat(256), true],
    ["257 four-byte characters, 1,028 bytes", "😀".repeat(257), false],
  ])("%s: accepted is %s", (_name, epicId, accepted) => {
    expect(utf8ByteLength(epicId) <= 1_024).toBe(accepted);
    expect(requestOf(epicId)).toBe(accepted);
  });

  it("refuses an ill-formed task id, a lone surrogate", () => {
    expect(requestOf("task-\uD800")).toBe(false);
    expect(requestOf("task-\uDC00-x")).toBe(false);
  });

  it("refuses a request with no task id or a non-string one", () => {
    expect(
      hostNotificationsTaskIndicatorChatsRequestSchema.safeParse({}).success,
    ).toBe(false);
    expect(
      hostNotificationsTaskIndicatorChatsRequestSchema.safeParse({ epicId: 7 })
        .success,
    ).toBe(false);
  });
});

describe("host.notifications.taskIndicatorChats chats answer", () => {
  it("accepts no ids", () => {
    expect(chatsOf([])).toBe(true);
  });

  it("accepts 50 ids and refuses 51", () => {
    expect(chatsOf(orderedIds(TASK_INDICATOR_CHATS_MAX_IDS, 8))).toBe(true);
    expect(chatsOf(orderedIds(TASK_INDICATOR_CHATS_MAX_IDS + 1, 8))).toBe(
      false,
    );
  });

  it("accepts an id of exactly 1,024 bytes and refuses one of 1,025", () => {
    expect(chatsOf(["x".repeat(1_024)])).toBe(true);
    expect(chatsOf(["😀".repeat(256)])).toBe(true);
    expect(chatsOf(["x".repeat(1_025)])).toBe(false);
    expect(chatsOf([`${"€".repeat(341)}xy`])).toBe(false);
  });

  it("refuses an empty id and an ill-formed one", () => {
    expect(chatsOf([""])).toBe(false);
    expect(chatsOf(["a", "b\uD800"])).toBe(false);
  });

  it("accepts ids totalling exactly 16,384 bytes and refuses 16,385", () => {
    expect(
      IDS_AT_TOTAL_LIMIT.reduce((sum, id) => sum + utf8ByteLength(id), 0),
    ).toBe(TASK_INDICATOR_CHATS_MAX_TOTAL_UTF8_BYTES);
    expect(chatsOf(IDS_AT_TOTAL_LIMIT)).toBe(true);
    expect(chatsOf(["0", ...IDS_AT_TOTAL_LIMIT])).toBe(false);
  });

  it("refuses a duplicate id", () => {
    expect(chatsOf(["a", "a"])).toBe(false);
    expect(chatsOf(["a", "b", "b"])).toBe(false);
  });

  it("refuses ids out of order, including where code point order and UTF-16 order disagree", () => {
    expect(chatsOf(["b", "a"])).toBe(false);
    expect("😀" < LAST_BMP).toBe(true);
    expect(chatsOf([LAST_BMP, "😀"])).toBe(true);
    expect(chatsOf(["😀", LAST_BMP])).toBe(false);
    expect(chatsOf(["a", "ab"])).toBe(true);
    expect(chatsOf(["ab", "a"])).toBe(false);
  });

  it("refuses a missing, non-array or extra field", () => {
    expect(
      hostNotificationsTaskIndicatorChatsResponseSchema.safeParse({
        kind: "chats",
      }).success,
    ).toBe(false);
    expect(chatsOf("a")).toBe(false);
    expect(
      hostNotificationsTaskIndicatorChatsResponseSchema.safeParse({
        kind: "chats",
        chatIds: [],
        extra: true,
      }).success,
    ).toBe(false);
  });

  it("refuses an oversized id without encoding it", () => {
    const encode = vi.spyOn(TextEncoder.prototype, "encode");
    try {
      const parsed =
        hostNotificationsTaskIndicatorChatsResponseSchema.safeParse({
          kind: "chats",
          chatIds: ["x".repeat(4 * 1024 * 1024)],
        });

      expect(parsed.success).toBe(false);
      expect(
        encode.mock.calls.filter(
          ([text]) =>
            typeof text === "string" &&
            text.length > TASK_INDICATOR_CHATS_MAX_ID_UTF8_BYTES,
        ),
      ).toEqual([]);
    } finally {
      encode.mockRestore();
    }
  });

  it("refuses a list past the id count without reading an element", () => {
    let elementReads = 0;
    const huge = new Proxy(new Array<string>(1_000_000), {
      get(target, property, receiver) {
        if (typeof property === "string" && /^\d+$/.test(property)) {
          elementReads += 1;
          throw new Error("an element was read");
        }
        return Reflect.get(target, property, receiver);
      },
    });

    const parsed = hostNotificationsTaskIndicatorChatsResponseSchema.safeParse({
      kind: "chats",
      chatIds: huge,
    });

    expect(parsed.success).toBe(false);
    expect(elementReads).toBe(0);
  });
});

describe("host.notifications.taskIndicatorChats overflow answer", () => {
  it("accepts overflow with no other key", () => {
    expect(
      hostNotificationsTaskIndicatorChatsResponseSchema.safeParse({
        kind: "overflow",
      }).success,
    ).toBe(true);
  });

  it("refuses overflow that carries ids, even none", () => {
    expect(
      hostNotificationsTaskIndicatorChatsResponseSchema.safeParse({
        kind: "overflow",
        chatIds: [],
      }).success,
    ).toBe(false);
    expect(
      hostNotificationsTaskIndicatorChatsResponseSchema.safeParse({
        kind: "overflow",
        chatIds: ["a"],
      }).success,
    ).toBe(false);
  });

  it("refuses an unknown kind", () => {
    expect(
      hostNotificationsTaskIndicatorChatsResponseSchema.safeParse({
        kind: "unknown",
      }).success,
    ).toBe(false);
  });
});

describe("taskIndicatorChatsAnswer", () => {
  const parsesAsAnswered = (ids: readonly string[]) => {
    const answer = taskIndicatorChatsAnswer(ids);
    expect(
      hostNotificationsTaskIndicatorChatsResponseSchema.parse(answer),
    ).toEqual(answer);
    return answer;
  };

  it("answers no ids as an empty list", () => {
    expect(parsesAsAnswered([])).toEqual({ kind: "chats", chatIds: [] });
  });

  it("orders the ids by code point, a prefix before its extension", () => {
    expect(parsesAsAnswered(["😀", "ab", "b", LAST_BMP, "a"])).toEqual({
      kind: "chats",
      chatIds: ["a", "ab", "b", LAST_BMP, "😀"],
    });
  });

  it("counts a repeated id once: 51 inputs with one duplicate are 50 ids", () => {
    const fifty = orderedIds(TASK_INDICATOR_CHATS_MAX_IDS, 8);

    expect(parsesAsAnswered([...fifty, fifty[0] ?? ""])).toEqual({
      kind: "chats",
      chatIds: fifty,
    });
  });

  it("overflows on 51 distinct ids", () => {
    expect(
      parsesAsAnswered(orderedIds(TASK_INDICATOR_CHATS_MAX_IDS + 1, 8)),
    ).toEqual({ kind: "overflow" });
  });

  it("stops reading a source at the 51st distinct id", () => {
    let asked = 0;
    function* fiftyOneThenThrow(): Generator<string> {
      for (let index = 0; index <= TASK_INDICATOR_CHATS_MAX_IDS; index += 1) {
        asked += 1;
        yield `id-${index}`;
      }
      throw new Error("a 52nd id was asked for");
    }

    expect(taskIndicatorChatsAnswer(fiftyOneThenThrow())).toEqual({
      kind: "overflow",
    });
    expect(asked).toBe(TASK_INDICATOR_CHATS_MAX_IDS + 1);
  });

  it("answers overflow for oversized ids with a long common prefix without comparing them", () => {
    const prefix = "x".repeat(2_000_000);
    const codePointAt = vi.spyOn(String.prototype, "codePointAt");
    try {
      expect(taskIndicatorChatsAnswer([`${prefix}b`, `${prefix}a`])).toEqual({
        kind: "overflow",
      });
      expect(
        codePointAt.mock.contexts.filter(
          (context) =>
            typeof context === "string" &&
            context.length > TASK_INDICATOR_CHATS_MAX_ID_UTF8_BYTES,
        ),
      ).toEqual([]);
    } finally {
      codePointAt.mockRestore();
    }
  });

  it.each([
    ["an empty id", ["a", ""]],
    ["an ill-formed id", ["a", "b\uD800"]],
    ["an id of 1,025 bytes", ["a", "x".repeat(1_025)]],
    ["an id of 1,025 bytes of multibyte characters", [`${"€".repeat(341)}xy`]],
  ])("overflows on %s", (_name, ids) => {
    expect(parsesAsAnswered(ids)).toEqual({ kind: "overflow" });
  });

  it("answers an id of exactly 1,024 bytes", () => {
    const id = "x".repeat(TASK_INDICATOR_CHATS_MAX_ID_UTF8_BYTES);

    expect(parsesAsAnswered([id])).toEqual({ kind: "chats", chatIds: [id] });
  });

  it("answers ids totalling 16,384 bytes and overflows on 16,385", () => {
    expect(parsesAsAnswered([...IDS_AT_TOTAL_LIMIT].reverse())).toEqual({
      kind: "chats",
      chatIds: IDS_AT_TOTAL_LIMIT,
    });
    expect(parsesAsAnswered(["0", ...IDS_AT_TOTAL_LIMIT])).toEqual({
      kind: "overflow",
    });
  });
});
