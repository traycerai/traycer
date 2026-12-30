import { expect, it, onTestFinished, vi } from "vitest";
import { appLogger } from "@/lib/logger";
import {
  finishSandboxDelivery,
  markSandboxDelivery,
  setSandboxDeliveryClockForTests,
} from "@/lib/sandboxes/sandbox-delivery-timing";

it("keeps hints sent before the handoff, as times before it", () => {
  let now = 10;
  setSandboxDeliveryClockForTests(() => now);
  const info = vi.spyOn(appLogger, "info").mockImplementation(() => undefined);
  onTestFinished(() => {
    info.mockRestore();
    setSandboxDeliveryClockForTests(null);
  });

  markSandboxDelivery("pending-early-hint", "hint1");
  now = 30;
  markSandboxDelivery("pending-early-hint", "hint2");
  now = 50;
  markSandboxDelivery("pending-early-hint", "handoff");
  now = 80;
  finishSandboxDelivery("pending-early-hint", "delivered");

  expect(info).toHaveBeenCalledExactlyOnceWith(
    "[sandbox-delivery]",
    expect.objectContaining({
      hint1Ms: -40,
      hint2Ms: -20,
      handoffMs: 0,
      totalMs: 30,
    }),
  );
});

it("writes no delivery line for a hint whose send never handed off", () => {
  const info = vi.spyOn(appLogger, "info").mockImplementation(() => undefined);
  onTestFinished(() => info.mockRestore());

  markSandboxDelivery("pending-hint-only", "hint1");
  finishSandboxDelivery("pending-hint-only", "withdrawn");

  expect(info).not.toHaveBeenCalled();
});
