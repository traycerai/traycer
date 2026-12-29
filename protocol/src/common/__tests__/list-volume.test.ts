import { afterEach, expect, it, vi } from "vitest";
import { listVolume, parseListVolume } from "../list-volume";

afterEach(() => {
  vi.useRealTimers();
});

it("bounds versions and skips suspension without replaying totals on a reusable header", () => {
  vi.useFakeTimers();
  const clock = vi.spyOn(performance, "now").mockReturnValue(0);
  const close = listVolume.start(
    "phone",
    "local-account-build",
    () => false,
    vi.fn(),
  );
  try {
    listVolume.note("records", "fallbacks");
    clock.mockReturnValue(180000);
    vi.advanceTimersByTime(60000);
    expect(
      parseListVolume(listVolume.header("host-relay:user-action", false)),
    ).toMatchObject({ observations: [] });
    expect(
      parseListVolume(listVolume.header("phone-fleet:timer", true)),
    ).toEqual({
      read: "phone-fleet:timer",
      platform: "phone",
      release: "other",
      activity: "idle",
      activeMs: 0,
      idleMs: 0,
      observations: [
        { list: "records", accepted: 0, fallbacks: 1, ageMs: null },
      ],
    });
  } finally {
    clock.mockRestore();
    close();
  }
});

it("keeps the staging train without a commit or local build label", () => {
  const close = listVolume.start(
    "host",
    "2.0.0-staging.4321.g123abcd",
    () => true,
    vi.fn(),
  );
  try {
    expect(
      parseListVolume(listVolume.header("records-task:timer", true)),
    ).toMatchObject({ release: "2.0.0-staging.4321", activity: "active" });
    expect(
      parseListVolume(
        "records-task:timer;host;2.0.0-staging.123.g123abcd;idle;1;0",
      ),
    ).toBeNull();
  } finally {
    close();
  }
});
