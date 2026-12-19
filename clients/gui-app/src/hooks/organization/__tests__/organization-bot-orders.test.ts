import { describe, expect, it } from "vitest";
import type { OrganizationView } from "@traycer/protocol/host/organization/contracts";
import {
  botOrderSupport,
  isBotOrderScope,
  mergeBotOrders,
  nextBotOrderRequests,
  upgradedBotOrders,
} from "@/hooks/organization/organization-bot-orders";

const held: NonNullable<OrganizationView["botOrders"]> = [
  { taskId: "requested", version: "1", entries: ["me:a"] },
  { taskId: "unrequested", version: "2", entries: ["me:b"] },
];

describe("mergeBotOrders", () => {
  it("keeps held orders when the answer omits botOrders, including undefined", () => {
    expect(mergeBotOrders(held, undefined, ["requested"])).toEqual(held);
    expect(mergeBotOrders(undefined, undefined, ["requested"])).toBeUndefined();
  });

  it("replaces requested orders, removes omitted requested tasks, and retains unrequested orders", () => {
    expect(
      mergeBotOrders(
        held,
        [{ taskId: "requested", version: "3", entries: ["me:new"] }],
        ["requested"],
      ),
    ).toEqual([
      { taskId: "unrequested", version: "2", entries: ["me:b"] },
      { taskId: "requested", version: "3", entries: ["me:new"] },
    ]);
  });

  it("ignores answered orders for tasks that were not requested", () => {
    expect(
      mergeBotOrders(
        [],
        [{ taskId: "other", version: "1", entries: [] }],
        ["requested"],
      ),
    ).toEqual([]);
  });
});

describe("upgradedBotOrders", () => {
  it("takes only newer versions for held tasks and adds or removes nothing", () => {
    const held: NonNullable<OrganizationView["botOrders"]> = [
      { taskId: "newer", version: "3", entries: ["me:held"] },
      { taskId: "equal", version: "3", entries: ["me:equal-held"] },
      { taskId: "older", version: "4", entries: ["me:older-held"] },
      { taskId: "omitted", version: "2", entries: ["me:omitted-held"] },
    ];
    const answered: NonNullable<OrganizationView["botOrders"]> = [
      { taskId: "newer", version: "4", entries: ["me:newer-answer"] },
      { taskId: "equal", version: "3", entries: ["me:equal-answer"] },
      { taskId: "older", version: "3", entries: ["me:older-answer"] },
      { taskId: "unheld", version: "9", entries: ["me:unheld-answer"] },
    ];

    expect(upgradedBotOrders(held, answered)).toEqual([
      { taskId: "newer", version: "4", entries: ["me:newer-answer"] },
      { taskId: "equal", version: "3", entries: ["me:equal-held"] },
      { taskId: "older", version: "4", entries: ["me:older-held"] },
      { taskId: "omitted", version: "2", entries: ["me:omitted-held"] },
    ]);
  });
});

describe("botOrderSupport", () => {
  const supported = { major: 1, minor: 2 };

  it("serves only when all three methods are known at 1.2 or later", () => {
    expect(
      botOrderSupport({
        read: supported,
        refresh: supported,
        subscribe: { major: 1, minor: 3 },
      }),
    ).toBe("serves");
  });

  it("refuses when any method is known to be older or absent", () => {
    for (const method of ["read", "refresh", "subscribe"] as const) {
      for (const known of [{ major: 1, minor: 1 }, false] as const) {
        expect(
          botOrderSupport({
            read: method === "read" ? known : supported,
            refresh: method === "refresh" ? known : supported,
            subscribe: method === "subscribe" ? known : null,
          }),
        ).toBe("refuses");
      }
    }
    expect(
      botOrderSupport({
        read: { major: 2, minor: 2 },
        refresh: supported,
        subscribe: supported,
      }),
    ).toBe("refuses");
  });

  it("is unknown while a method's version is not known and none refuses", () => {
    expect(
      botOrderSupport({ read: supported, refresh: null, subscribe: supported }),
    ).toBe("unknown");
  });
});

describe("nextBotOrderRequests", () => {
  const ids = (count: number, prefix: string): string[] =>
    Array.from({ length: count }, (_, index) => `${prefix}-${index}`);

  it("asks for at most ten tasks a request, and makes no empty request", () => {
    expect(
      nextBotOrderRequests([], ids(25, "task")).map(
        (request) => request.length,
      ),
    ).toEqual([10, 10, 5]);
    expect(nextBotOrderRequests([], [])).toEqual([]);
  });

  it("keeps a request whose tasks are all open, and puts a new task in the last request with room", () => {
    const full = ids(10, "a");
    const held = [full, ["b-0"]];
    const next = nextBotOrderRequests(held, [...full, "b-0", "b-1"]);
    expect(next[0]).toBe(full);
    expect(next[1]).toEqual(["b-0", "b-1"]);
  });

  it("puts a new task in an earlier request with room before starting one", () => {
    const first = ids(10, "a");
    const second = ids(10, "b");
    const open = [...first.slice(1), ...second, "c-0"];
    const next = nextBotOrderRequests([first, second], open);
    expect(next).toEqual([[...first.slice(1), "c-0"], second]);
    expect(next[1]).toBe(second);
  });

  it("changes only the request of a closed task", () => {
    const first = ids(10, "a");
    const second = ["b-0", "b-1"];
    const next = nextBotOrderRequests(
      [first, second],
      [...first.slice(1), ...second],
    );
    expect(next[0]).toEqual(first.slice(1));
    expect(next[1]).toBe(second);
    expect(nextBotOrderRequests([first, second], first)).toEqual([first]);
  });
});

describe("isBotOrderScope", () => {
  it("recognizes bot order pending scopes", () => {
    expect(isBotOrderScope("botOrder:task-a")).toBe(true);
    expect(isBotOrderScope("history:task-a")).toBe(false);
  });
});
