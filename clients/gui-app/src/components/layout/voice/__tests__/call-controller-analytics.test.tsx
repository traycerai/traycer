import {
  CALL,
  advance,
  dial,
  dialLive,
  driver,
  endCall,
  events,
  setUpCall,
  settle,
  tearDownCall,
  world,
} from "./call-controller-harness";
import { act } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Analytics, sanitizeAnalyticsProperties } from "@/lib/analytics";
import { useVoiceSessionStore } from "@/stores/voice/voice-session-store";

type Report = readonly [event: string, properties: object | null];

/** Every report about a call, as it leaves the app. */
let queued: Report[] = [];
/** The ones that did not wait in the batch queue. */
let sentAtOnce: Report[] = [];

function reports(): ReadonlyArray<Report> {
  return [...queued, ...sentAtOnce];
}

beforeEach(async () => {
  await setUpCall();
  queued = [];
  sentAtOnce = [];
  const analytics = Analytics.getInstance();
  vi.spyOn(analytics, "track").mockImplementation((event, properties) => {
    queued.push([event, sanitizeAnalyticsProperties(event, properties)]);
    return true;
  });
  vi.spyOn(analytics, "trackNow").mockImplementation((event, properties) => {
    sentAtOnce.push([event, sanitizeAnalyticsProperties(event, properties)]);
    return true;
  });
});
afterEach(tearDownCall);

it("reports the press, the connection and the length of a call, once each across a replaced session", async () => {
  await dialLive(CALL);
  await advance(40_000);
  act(() => events().onClosed("connection"));
  await settle();
  expect(world().mint).toHaveBeenCalledTimes(2);
  expect(useVoiceSessionStore.getState().phase).toBe("live");
  await advance(35_000);
  await endCall();

  expect(reports()).toEqual([
    ["call_started", { surface: "chat" }],
    ["call_connected", {}],
    ["call_ended", { reason: "ended", duration_seconds: 75 }],
  ]);
});

it("reports the length of a call whose connection is lost for good", async () => {
  await dialLive(CALL);
  await advance(20_000);
  // Setting the clock does not change the length.
  vi.setSystemTime(Date.now() + 3_600_000);
  world().mint.mockResolvedValueOnce({ kind: "unavailable" });
  act(() => events().onClosed("connection"));
  await settle();

  expect(sentAtOnce).toEqual([
    ["call_ended", { reason: "connection", duration_seconds: 20 }],
  ]);
});

it("sends the length at once when the page goes away during a call", async () => {
  await dialLive(CALL);
  await advance(12_000);
  act(() => {
    window.dispatchEvent(new Event("pagehide"));
  });

  expect(sentAtOnce).toEqual([
    ["call_ended", { reason: "ended", duration_seconds: 12 }],
  ]);
});

it("reports a refused call as failed, with no length", async () => {
  world().mint.mockResolvedValueOnce({ kind: "credits-exhausted" });
  await dial(CALL);

  expect(reports()).toEqual([
    ["call_started", { surface: "chat" }],
    ["call_failed", { reason: "credits" }],
  ]);
});

it("reports a call from the start page that the person gives up while it connects", async () => {
  act(() => driver().startLanding("draft-1", true, vi.fn()));
  await settle();
  await endCall();

  expect(reports()).toEqual([
    ["call_started", { surface: "start_page" }],
    ["call_failed", { reason: "cancelled" }],
  ]);
});

it("reports nothing for an End with no call", async () => {
  await endCall();

  expect(reports()).toEqual([]);
});
