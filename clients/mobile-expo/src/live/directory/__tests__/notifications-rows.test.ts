import { EVERY_SEVERITY_COUNTED } from "@/lib/notifications/notification-count-gate";
import type { NotificationHostPlane } from "@/stores/notifications/host-copy-delta";
import type { HostNotificationFeedEntry } from "@/stores/notifications/host-notifications-store";
import { describe, expect, it, vi } from "vitest";
import {
  cloudCounts,
  heldHostCounts,
  hostCounts,
  sectionsOf,
} from "../notifications/rows";
import { noticeRow } from "./support";

// The stores read `localStorage` as they load.
await vi.hoisted(() => import("./support"));
vi.mock("react-native", async () => (await import("./support")).reactNative);

type Over = Parameters<typeof noticeRow>[1];

function held(
  rows: Readonly<Record<string, Over>>,
): Record<string, HostNotificationFeedEntry> {
  return Object.fromEntries(
    Object.entries(rows).map(([id, over]) => [id, noticeRow(id, over).entry]),
  );
}

const NO_APP_ROWS = { byId: {}, orderedIds: [] };

function plane(over: Partial<NotificationHostPlane>): NotificationHostPlane {
  return {
    reading: "released",
    copyRows: {},
    appliedJoin: null,
    hostById: {},
    otherOrigins: [],
    ...over,
  };
}

const sources = (rows: readonly { readonly sourceId: string }[]) =>
  rows.map(({ sourceId }) => sourceId);

describe("sectionsOf", () => {
  const host = held({
    old: { updatedAt: 1 },
    new: { updatedAt: 3 },
    seen: { updatedAt: 2, readAt: 2 },
    done: { kind: "agent.stopped", updatedAt: 4 },
    recovered: { kind: "agent.stopped", automaticRecovery: true },
  });

  it("puts unread prompts in attention and the rest in recent, newest first", () => {
    const got = sectionsOf("here", host, NO_APP_ROWS, null);
    expect(sources(got.attention)).toEqual(["new", "old"]);
    expect(sources(got.recent)).toEqual(["done", "seen"]);
    expect(got.attention[0].originHostId).toBe("here");
  });

  it("adds the account's rows, less those that recovered by themselves", () => {
    const got = sectionsOf(
      "here",
      {},
      NO_APP_ROWS,
      plane({
        copyRows: {
          far: noticeRow("far", {}),
          quiet: noticeRow("quiet", {
            kind: "agent.stopped",
            automaticRecovery: true,
          }),
        },
      }),
    );
    expect(sources(got.attention)).toEqual(["far"]);
    expect(got.recent).toEqual([]);
  });

  it("holds back the computer's rows until the copy is reconciled", () => {
    const got = sectionsOf(
      "here",
      host,
      NO_APP_ROWS,
      plane({ reading: "awaiting" }),
    );
    expect([...got.attention, ...got.recent]).toEqual([]);
  });
});

describe("hostCounts", () => {
  const rows = held({ shown: {}, hidden: {} });
  const none = { unread: 0, attention: 0 };

  it("is unknown without a summary", () => {
    expect(hostCounts(rows, null, EVERY_SEVERITY_COUNTED)).toBeNull();
  });

  it("is the computer's own count while every kind counts", () => {
    expect(
      hostCounts(
        rows,
        { unreadCount: 7, attentionCount: 3 },
        EVERY_SEVERITY_COUNTED,
      ),
    ).toEqual({ unread: 7, attention: 3 });
  });

  it("counts only the kinds that are on", () => {
    const summary = {
      unreadCount: 9,
      attentionCount: 6,
      bySeverity: {
        needs_action: { unread: 4, attention: 4 },
        failure: { unread: 2, attention: 2 },
        done: { unread: 3, attention: 0 },
        info: none,
      },
    };
    expect(
      hostCounts({}, summary, { ...EVERY_SEVERITY_COUNTED, failure: false }),
    ).toEqual({ unread: 7, attention: 4 });
  });
});

describe("cloudCounts", () => {
  const cloud = {
    rows: {},
    summary: {
      totalCount: 5,
      unreadCount: 5,
      attentionCount: 2,
    },
  };
  const own = { unread: 1, attention: 1 };
  const hostById = held({ a: {}, b: {} });

  it("adds the computer's count once the copy is released", () => {
    expect(
      cloudCounts(plane({ hostById }), cloud, own, EVERY_SEVERITY_COUNTED),
    ).toEqual({ unread: 6, attention: 3 });
  });

  it("counts the rows held where the computer sends a difference", () => {
    expect(
      cloudCounts(
        plane({ reading: "delta", hostById }),
        cloud,
        own,
        EVERY_SEVERITY_COUNTED,
      ),
    ).toEqual({ unread: 7, attention: 4 });
  });

  it("counts none of the computer's rows while the copy is unreconciled", () => {
    expect(
      cloudCounts(
        plane({ reading: "awaiting", hostById }),
        cloud,
        own,
        EVERY_SEVERITY_COUNTED,
      ),
    ).toEqual({ unread: 5, attention: 2 });
  });

  it("matches the held rows of a disconnected computer", () => {
    expect(heldHostCounts(hostById, EVERY_SEVERITY_COUNTED)).toEqual({
      unread: 2,
      attention: 2,
    });
  });
});
