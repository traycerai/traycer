import { describe, expect, it } from "vitest";
import type { OrganizationView } from "@traycer/protocol/host/organization/contracts";
import {
  botOrderRequests,
  botOrderScope,
  isBotOrderScope,
  mergeBotOrders,
  servesBotOrders,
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

describe("servesBotOrders", () => {
  const supported = { major: 1, minor: 2 };

  it("requires all three negotiated methods at version 1.2 or later", () => {
    expect(
      servesBotOrders({
        read: supported,
        refresh: supported,
        subscribe: supported,
      }),
    ).toBe(true);
    expect(
      servesBotOrders({
        read: supported,
        refresh: supported,
        subscribe: { major: 1, minor: 3 },
      }),
    ).toBe(true);
    for (const missing of ["read", "refresh", "subscribe"] as const) {
      expect(
        servesBotOrders({
          read: missing === "read" ? { major: 1, minor: 1 } : supported,
          refresh: missing === "refresh" ? { major: 1, minor: 1 } : supported,
          subscribe:
            missing === "subscribe" ? { major: 1, minor: 1 } : supported,
        }),
      ).toBe(false);
    }
    expect(
      servesBotOrders({
        read: null,
        refresh: supported,
        subscribe: supported,
      }),
    ).toBe(false);
    expect(
      servesBotOrders({
        read: false,
        refresh: supported,
        subscribe: supported,
      }),
    ).toBe(false);
    expect(
      servesBotOrders({
        read: { major: 2, minor: 2 },
        refresh: supported,
        subscribe: supported,
      }),
    ).toBe(false);
  });
});

describe("bot order request helpers", () => {
  it("chunks task ids into groups of ten and makes no empty request", () => {
    const ids = Array.from({ length: 25 }, (_, index) => `task-${index}`);
    expect(botOrderRequests(ids).map((chunk) => chunk.length)).toEqual([
      10, 10, 5,
    ]);
    expect(botOrderRequests([])).toEqual([]);
  });

  it("recognizes bot order pending scopes", () => {
    expect(botOrderScope("task-a")).toBe("botOrder:task-a");
    expect(isBotOrderScope(botOrderScope("task-a"))).toBe(true);
    expect(isBotOrderScope("history:task-a")).toBe(false);
  });
});
