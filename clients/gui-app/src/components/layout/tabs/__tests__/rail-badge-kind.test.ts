import { describe, expect, it } from "vitest";
import { railBadgeOf, type RailBadgeKind } from "../side-strip/rail-badge-kind";
import {
  EMPTY_NOTIFICATION_INDICATOR_STATE,
  type NotificationIndicatorState,
} from "@/stores/notifications/notification-indicator-state";

type Flag = "interview" | "approval" | "failure" | "done";

function indicator(flags: ReadonlyArray<Flag>): NotificationIndicatorState {
  return {
    ...EMPTY_NOTIFICATION_INDICATOR_STATE,
    pendingInterview: flags.includes("interview"),
    pendingApproval: flags.includes("approval"),
    unreadFailure: flags.includes("failure"),
    unreadNonTerminalFailure: flags.includes("failure"),
    unreadDone: flags.includes("done"),
  };
}

const ALL_FLAGS: ReadonlyArray<Flag> = [
  "interview",
  "approval",
  "failure",
  "done",
];

function subsets(): ReadonlyArray<ReadonlyArray<Flag>> {
  const out: Flag[][] = [];
  for (let mask = 0; mask < 1 << ALL_FLAGS.length; mask++) {
    out.push(ALL_FLAGS.filter((_flag, index) => (mask & (1 << index)) !== 0));
  }
  return out;
}

/** Lower is stronger, written out independently of the implementation. */
const STRENGTH: Readonly<Record<RailBadgeKind | "none", number>> = {
  reply: 0,
  approval: 1,
  failed: 2,
  unread: 3,
  none: 4,
};

type PrecedenceCase = readonly [ReadonlyArray<Flag>, RailBadgeKind | null];

const PRECEDENCE: ReadonlyArray<PrecedenceCase> = [
  [[], null],
  [["done"], "unread"],
  [["failure"], "failed"],
  [["failure", "done"], "failed"],
  [["interview"], "reply"],
  [["approval"], "approval"],
  [["approval", "failure"], "approval"],
  [["interview", "failure", "done"], "reply"],
  // Both waiting reasons pending: reply breaks the tie.
  [["interview", "approval"], "reply"],
];

describe("railBadgeOf", () => {
  it.each(PRECEDENCE)("%j gives %s", (flags, badge) => {
    expect(railBadgeOf(indicator(flags))).toBe(badge);
  });

  it("never gets weaker when a flag is added", () => {
    for (const flags of subsets()) {
      const base = railBadgeOf(indicator(flags)) ?? "none";
      for (const extra of ALL_FLAGS) {
        const more = railBadgeOf(indicator([...flags, extra])) ?? "none";
        expect(STRENGTH[more]).toBeLessThanOrEqual(STRENGTH[base]);
      }
    }
  });
});
