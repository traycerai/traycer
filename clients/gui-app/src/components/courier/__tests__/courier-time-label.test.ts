import { describe, expect, it } from "vitest";
import {
  courierBubbleTimeLabel,
  courierClockLabel,
  courierDayClockLabel,
  courierDayLabel,
} from "@/components/courier/courier-time-label";

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

describe("courierBubbleTimeLabel", () => {
  const now = new Date(2026, 11, 27, 14, 30, 0, 0).getTime();

  it("shows relative minutes for messages under an hour old", () => {
    expect(courierBubbleTimeLabel(now, now)).toBe("Just now");
    expect(courierBubbleTimeLabel(now - 30 * 1000, now)).toBe("Just now");
    expect(courierBubbleTimeLabel(now + 10 * 1000, now)).toBe("Just now");
    expect(courierBubbleTimeLabel(now - MINUTE_MS, now)).toBe("1 minute ago");
    expect(courierBubbleTimeLabel(now - 4 * MINUTE_MS, now)).toBe(
      "4 minutes ago",
    );
    expect(courierBubbleTimeLabel(now - 59 * MINUTE_MS, now)).toBe(
      "59 minutes ago",
    );
  });

  it("keeps a new message at Just now through two minutes of clock skew", () => {
    expect(courierBubbleTimeLabel(now + 61_000, now)).toBe("Just now");
    expect(courierBubbleTimeLabel(now + 2 * MINUTE_MS, now)).toBe("Just now");

    const later = now + 2 * MINUTE_MS + 1;
    expect(courierBubbleTimeLabel(later, now)).toBe(
      `Today at ${courierClockLabel(later)}`,
    );
  });

  it("shows relative minutes across midnight when under an hour old", () => {
    const justAfterMidnight = new Date(2026, 11, 27, 0, 5, 0, 0).getTime();
    const tenMinEarlier = justAfterMidnight - 10 * MINUTE_MS;
    expect(courierBubbleTimeLabel(tenMinEarlier, justAfterMidnight)).toBe(
      "10 minutes ago",
    );
  });

  it("switches to 'Today at <clock>' at one hour", () => {
    const anHourAgo = now - HOUR_MS;
    expect(courierBubbleTimeLabel(anHourAgo, now)).toBe(
      `Today at ${courierClockLabel(anHourAgo)}`,
    );
  });

  it("shows 'Yesterday at <clock>' for yesterday's messages", () => {
    const yesterday = new Date(2026, 11, 26, 21, 37, 0, 0).getTime();
    expect(courierBubbleTimeLabel(yesterday, now)).toBe(
      `Yesterday at ${courierClockLabel(yesterday)}`,
    );
  });

  it("shows weekday and clock within six days, and date and clock when older", () => {
    const threeDaysAgo = now - 3 * DAY_MS;
    expect(courierBubbleTimeLabel(threeDaysAgo, now)).toBe(
      `${courierDayLabel(threeDaysAgo, now)} at ${courierClockLabel(threeDaysAgo)}`,
    );

    const tenDaysAgo = now - 10 * DAY_MS;
    expect(courierBubbleTimeLabel(tenDaysAgo, now)).toBe(
      courierDayClockLabel(tenDaysAgo, now),
    );
  });

  it("does not label future calendar dates as Today", () => {
    const lateTonight = new Date(2026, 11, 27, 23, 58, 0, 0).getTime();
    const earlyTomorrow = new Date(2026, 11, 28, 0, 2, 0, 0).getTime();
    expect(courierBubbleTimeLabel(earlyTomorrow, lateTonight)).toBe(
      `Tomorrow at ${courierClockLabel(earlyTomorrow)}`,
    );

    const nextYear = new Date(2027, 0, 2, 9, 15, 0, 0).getTime();
    expect(courierBubbleTimeLabel(nextYear, lateTonight)).toBe(
      courierDayClockLabel(nextYear, lateTonight),
    );
    expect(courierBubbleTimeLabel(nextYear, lateTonight)).not.toContain(
      "Today",
    );
  });
});
