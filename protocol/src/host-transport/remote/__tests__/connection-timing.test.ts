import { queryObjects } from "node:v8";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import {
  observeConnectionTiming,
  beginDialTiming,
  dialDemanded,
  connectionSamples,
  observeSocketCreation,
  nativeSocketCreated,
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

it.each([
  {
    end: "its reply",
    finish: (request: object) =>
      settingsBoundary("host-timing", request, "settingsAnswerMs"),
  },
  {
    end: "its observer unsubscribed",
    finish: (_request: object, stop: () => void) => stop(),
  },
  {
    // The session drops the request; nothing tells the observer.
    end: "a disconnect with no answer",
    finish: () => undefined,
  },
])(
  "does not keep a settings request alive through its timing after $end",
  ({ finish }) => {
    // Fresh for each case, so the count sees this case's request alone.
    class SettingsRequest {
      readonly method = "settings";
    }
    const timing: ConnectionTiming = {};
    const stop = observeConnectionTiming("host-timing", 0, timing);
    onTestFinished(stop);
    const owned: SettingsRequest[] = [];
    // In its own frame, so this one never holds the request.
    const writeAndEnd = (): void => {
      const request = new SettingsRequest();
      owned.push(request);
      settingsBoundary("host-timing", request, "settingsWireMs");
      finish(request, stop);
    };

    writeAndEnd();
    // queryObjects runs a full garbage collection before it counts.
    expect(queryObjects(SettingsRequest, { format: "count" })).toBe(1);
    owned.length = 0;

    expect(queryObjects(SettingsRequest, { format: "count" })).toBe(0);
    // Read after the collection, so the record was still held through it.
    expect(timing.settingsWireMs).toBeDefined();
  },
);

it("separates abandoned dials, actual socket creation and tagged writes without logging payloads", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const timing: ConnectionTiming = {};
  const stop = observeConnectionTiming("target", 100, timing);
  onTestFinished(stop);
  vi.setSystemTime(101);
  dialDemanded("other", "stream", null);
  dialDemanded("target", "return-watch", null);
  dialDemanded("target", "unary", "environment.status");
  const first = beginDialTiming("target", "fresh", () => "secret");
  vi.setSystemTime(105);
  first?.end("superseded");
  const second = beginDialTiming("target", "fresh", undefined);
  if (!second) throw new Error("missing timing sample");
  const socket = {};
  observeSocketCreation(socket, second.created);
  vi.setSystemTime(110);
  nativeSocketCreated(socket);
  first?.mark("grantEndMs");
  vi.setSystemTime(115);
  second.end("accepted");
  second.written("environment.status", {});
  second.written("providers.list", { onlyProvider: "secret" });
  vi.setSystemTime(120);
  second.written("providers.list", { waitingProfileId: "secret" });
  stop();
  second.written("providers.list", { waitingProfileId: "secret" });
  expect(connectionSamples(timing)).toEqual({
    demandMs: 1,
    caller: "return-watch",
    dials: [
      { dial: 1, leg: "fresh", connectMs: 1, result: "superseded", endMs: 5, grantEndMs: 10 },
      { dial: 2, leg: "fresh", connectMs: 5, socketCreatedMs: 10, result: "accepted",
        endMs: 15, firstRpc: "status", firstRpcMs: 15, statusMs: 15, firstProviderMs: 15 },
    ],
    hints: [{ dial: 2, hint: 1, wireMs: 20 }],
  });
});
