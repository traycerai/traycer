import { expect, it, vi, onTestFinished } from "vitest";
import { z } from "zod";
import {
  markConnection,
  markUnary,
} from "@traycer/protocol/host-transport/remote/delivery-marks";
import {
  sandboxReadTap,
  withSandboxReadTap,
} from "@traycer-clients/shared/host-client/sandbox-read-timing";
import { appLogger } from "@/lib/logger";
import {
  beginArrival,
  bindArrival,
  deliveryPoint,
  deliveryChange,
  hostChange,
  watchEligible,
  directoryResult,
  markSandboxDelivery,
  finishSandboxDelivery,
  startRead,
  readPoint,
  readTap,
  joinRead,
  endArrival,
} from "../sandbox-delivery-timing";

const points = z.array(
  z.array(
    z.object({
      ms: z.number(),
      name: z.string(),
      method: z.string().optional(),
    }),
  ),
);
function capture() {
  vi.useFakeTimers();
  const debug = vi.spyOn(appLogger, "debug");
  onTestFinished(() => {
    debug.mockRestore();
    vi.useRealTimers();
  });
  return () =>
    debug.mock.calls
      .filter(([name]) => name === "[sandbox-delivery-trace]")
      .map(([, fields]) => fields);
}

it.each(["create", "wake"] as const)(
  "keeps the %s timeline in monotonic order across a shared read and a reused session",
  (kind) => {
    const lines = capture();
    const id = "pending";
    const session = {};
    const tick = () => vi.advanceTimersByTime(1);
    beginArrival(id, kind, null, null);
    bindArrival(id, "sandbox", "host");
    deliveryPoint(id, "run", { operation: "operation" });
    tick();
    directoryResult([{ hostId: "host" }]);
    tick();
    watchEligible("host", 1, false);
    watchEligible("host", 1, true);
    tick();
    markConnection("host", session, 1, "dial");
    tick();
    markConnection("host", session, 1, "open");
    for (const name of ["seen", "setupAccepted", "stamp"]) {
      tick();
      deliveryChange(id, name, { stamp: 1 });
      deliveryChange(id, name, { stamp: 1 });
    }
    function rpc(method: string) {
      for (const event of ["enqueue", "reuse", "write", "reply"] as const) {
        tick();
        markUnary("host", session, 1, event, method, method + "-request");
      }
    }
    rpc("environment.status");
    tick();
    deliveryPoint(id, "stagedSettings", { result: "ready" });
    tick();
    markSandboxDelivery(id, "handoff");
    rpc("providers.list");
    tick();
    hostChange("host", "settingsStatus", { result: "ready" });
    tick();
    deliveryPoint(id, "lastGate", {});
    tick();
    markSandboxDelivery(id, "prepare");
    tick();
    deliveryPoint(id, "claim", { chatId: "chat" });
    tick();
    deliveryPoint(id, "claimBoundary", { result: "claimed" });
    tick();
    deliveryPoint(id, "reload", {});
    tick();
    startRead(2, "sandbox");
    tick();
    readPoint(2, "return", "failed");
    tick();
    deliveryPoint(id, "fallback", { reason: "list" });
    tick();
    startRead(3, null);
    tick();
    withSandboxReadTap(readTap(3), () => {
      const tap = sandboxReadTap();
      tap?.("get", "sent");
      tick();
      tap?.("getReturn", "answered");
    });
    tick();
    readPoint(3, "return", "ok");
    tick();
    joinRead(id, 3, "shared");
    joinRead(id, 3, "shared");
    tick();
    deliveryChange(id, "qualified", { sequence: 3 });
    tick();
    markSandboxDelivery(id, "issue");
    rpc("epic.createChat");
    tick();
    markSandboxDelivery(id, "answer");
    for (const name of ["callback", "receiptIPC", "receiptAck"]) {
      tick();
      deliveryPoint(id, name, {});
    }
    tick();
    markSandboxDelivery(id, "receipt");
    finishSandboxDelivery(id, "delivered");
    finishSandboxDelivery(id, "withdrawn");
    const [trace] = lines();
    expect(lines()).toHaveLength(1);
    expect(trace).toMatchObject({
      kind,
      hostId: "host",
      sandboxId: "sandbox",
      dropped: 0,
      outcome: "delivered",
    });
    const marks = points.parse(trace.pages).flat();
    expect(
      marks.map(({ name, method }) => (method ? method + " " + name : name)),
    ).toEqual([
      "run",
      "directory",
      "eligible",
      "dial",
      "open",
      "seen",
      "setupAccepted",
      "stamp",
      "environment.status enqueue",
      "environment.status reuse",
      "environment.status write",
      "environment.status reply",
      "stagedSettings",
      "handoff",
      "providers.list enqueue",
      "providers.list reuse",
      "providers.list write",
      "providers.list reply",
      "settingsStatus",
      "lastGate",
      "prepare",
      "claim",
      "claimBoundary",
      "reload",
      "dispatch",
      "return",
      "fallback",
      "dispatch",
      "get",
      "getReturn",
      "return",
      "join",
      "qualified",
      "issue",
      "epic.createChat enqueue",
      "epic.createChat reuse",
      "epic.createChat write",
      "epic.createChat reply",
      "answer",
      "callback",
      "receiptIPC",
      "receiptAck",
      "receipt",
    ]);
    expect(marks.map((point) => point.ms)).toEqual(
      marks.map((_, index) => index),
    );
  },
);

it("drops ambiguous host joins and late replies, and bounds an interrupted arrival", () => {
  const lines = capture();
  const session = {};
  beginArrival("first", "create", "sandbox", "host");
  markUnary("host", session, 1, "enqueue", "providers.list", "one");
  beginArrival("second", "wake", "sandbox", "host");
  markConnection("host", session, 1, "dial");
  endArrival("first", "cancelled");
  markUnary("host", session, 1, "reply", "providers.list", "one");
  for (let i = 0; i < 170; i++) deliveryPoint("second", "receiptHeld", {});
  deliveryPoint("second", "receiptAck", { result: "uncertain" });
  endArrival("second", "interrupted");
  const [first, second] = lines();
  expect(
    points
      .parse(first.pages)
      .flat()
      .map((point) => point.name),
  ).toEqual(["enqueue"]);
  expect(
    points
      .parse(second.pages)
      .flat()
      .map((point) => point.name),
  ).toEqual([
    ...Array.from({ length: 159 }, () => "receiptHeld"),
    "receiptAck",
  ]);
  expect(second.dropped).toBe(11);
});
