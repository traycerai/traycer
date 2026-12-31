import { expect, it } from "vitest";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { tryAcceptReadyRow } from "../send-wake-row";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";

const ready = sandboxSummaryFixture({
  state: "awake",
  phase: "ready",
  guestConfigured: true,
  wakeOperationId: "attempt",
  lastTransitionAt: 10,
});
const live = {
  sandboxId: ready.id,
  hostId: ready.hostId,
  operationId: "attempt",
  transition: 10,
  current: true,
  visible: true,
  signedIn: true,
  idle: true,
  unchanged: true,
  sequence: 5,
  boundary: 4,
  latest: 5,
  deadline: 2000,
};
const mismatches: readonly (readonly [
  string,
  Partial<SandboxSummary>,
  Partial<typeof live>,
])[] = [
  ["not awake", { state: "resuming" }, {}],
  ["failed", { state: "failed" }, {}],
  ["not ready", { phase: "attaching" }, {}],
  ["unknown phase", { phase: null }, {}],
  ["settings failed", { guestConfigured: false }, {}],
  ["unknown settings", { guestConfigured: null }, {}],
  ["frozen", { frozen: true }, {}],
  ["failure", { failureCode: "failed" }, {}],
  ["capacity", { capacityWait: { operationId: "attempt", since: 1 } }, {}],
  ["rate limit", { rateLimit: { limited: true, retryAfterAt: 2000 } }, {}],
  ["guest failure", { guestConfigFailureReason: "failed" }, {}],
  ["other sandbox", { id: "different" }, {}],
  ["other host", { hostId: "different" }, {}],
  ["other operation", { wakeOperationId: "other" }, {}],
  ["old transition", { lastTransitionAt: 9 }, {}],
  ["retired round or request", {}, { current: false }],
  ["hidden", {}, { visible: false }],
  ["replaced sign-in", {}, { signedIn: false }],
  ["ordinary fetch", {}, { idle: false }],
  ["intervening cache write", {}, { unchanged: false }],
  ["pre-request dispatch", {}, { boundary: 6 }],
  ["newer dispatch", {}, { latest: 6 }],
  ["expired", {}, { deadline: 1000 }],
];
it.each(mismatches)("ignores %s in isolation", (_case, row, wait) => {
  expect(
    tryAcceptReadyRow({ ...ready, ...row }, { ...live, ...wait }, 1000),
  ).toBe(false);
});
it("accepts a clean row in the same live operation", () => {
  expect(tryAcceptReadyRow(ready, live, 1000)).toBe(true);
});
