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
import {
  installFakeWebLocks,
  type FakeWebLocks,
} from "@/lib/persist/test-support/fake-web-locks";
import { reportClosedCall } from "@/lib/voice/call-analytics";
import { useVoiceSessionStore } from "@/stores/voice/voice-session-store";

type Report = readonly [event: string, properties: object | null];

/** Every report about a call, as it leaves the app. */
let queued: Report[] = [];
/** The ones that did not wait in the batch queue. */
let sentAtOnce: Report[] = [];
/** The ones dated back, with their date. */
let sentLater: (readonly [...report: Report, at: Date])[] = [];
let locks: FakeWebLocks;

function reports(): ReadonlyArray<Report> {
  return [...queued, ...sentAtOnce];
}

/** The app starts again, or another window of it opens. */
async function startApp(): Promise<void> {
  reportClosedCall();
  await settle();
}

beforeEach(async () => {
  locks = installFakeWebLocks();
  localStorage.clear();
  await setUpCall();
  queued = [];
  sentAtOnce = [];
  sentLater = [];
  const analytics = Analytics.getInstance();
  vi.spyOn(analytics, "track").mockImplementation((event, properties) => {
    queued.push([event, sanitizeAnalyticsProperties(event, properties)]);
    return true;
  });
  vi.spyOn(analytics, "trackNow").mockImplementation((event, properties) => {
    sentAtOnce.push([event, sanitizeAnalyticsProperties(event, properties)]);
    return true;
  });
  vi.spyOn(analytics, "trackAt").mockImplementation((event, properties, at) => {
    sentLater.push([event, sanitizeAnalyticsProperties(event, properties), at]);
    return true;
  });
});
afterEach(() => {
  tearDownCall();
  locks.releaseAll();
  locks.restore();
});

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

it("reports the length at the next start when the app quits during a call", async () => {
  await dialLive(CALL);
  await advance(12_000);
  const quitAt = new Date();
  act(() => {
    window.dispatchEvent(new Event("pagehide"));
  });
  expect(sentAtOnce).toEqual([]);

  await advance(60_000);
  await startApp();
  await startApp();
  expect(sentLater).toEqual([
    ["call_ended", { reason: "app-closed", duration_seconds: 12 }, quitAt],
  ]);
  expect(sentAtOnce).toEqual([]);
});

it("reports the last saved length at the next start after a crash", async () => {
  await dialLive(CALL);
  await advance(120_000);
  const savedAt = new Date();
  await advance(59_000);
  locks.release(locks.heldNames());

  await startApp();
  expect(sentLater).toEqual([
    ["call_ended", { reason: "app-closed", duration_seconds: 120 }, savedAt],
  ]);
});

it("leaves a running call to its own window, and nothing behind once it ended", async () => {
  await dialLive(CALL);
  await advance(30_000);
  await startApp();
  expect(sentLater).toEqual([]);

  await endCall();
  await settle();
  await startApp();
  expect(sentLater).toEqual([]);
  expect(sentAtOnce).toEqual([
    ["call_ended", { reason: "ended", duration_seconds: 30 }],
  ]);
});

it("sends the length at once when the page goes away and nothing can be saved", async () => {
  locks.remove();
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
