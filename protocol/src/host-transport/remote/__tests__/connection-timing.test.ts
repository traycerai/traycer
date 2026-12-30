import { afterEach, expect, it, vi } from "vitest";
import {
  observeConnectionTiming,
  settingsBoundary,
  type ConnectionTiming,
} from "../connection-timing";

afterEach(() => {
  vi.useRealTimers();
});

it("times the answer of the first settings request written, not the first answered", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const timing: ConnectionTiming = {};
  const stop = observeConnectionTiming("host-timing", 0, timing);
  const first = {};
  const second = {};

  vi.setSystemTime(10);
  settingsBoundary("host-timing", first, "settingsWireMs");
  vi.setSystemTime(20);
  settingsBoundary("host-timing", second, "settingsWireMs");
  vi.setSystemTime(30);
  settingsBoundary("host-timing", second, "settingsAnswerMs");
  vi.setSystemTime(40);
  settingsBoundary("host-timing", first, "settingsAnswerMs");
  stop();

  expect(timing).toEqual({ settingsWireMs: 10, settingsAnswerMs: 40 });
});
