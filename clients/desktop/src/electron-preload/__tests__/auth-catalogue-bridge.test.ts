import { afterEach, expect, it, vi } from "vitest";
import { RunnerHostInvoke } from "../../ipc-contracts/ipc-channels";

const fake = vi.hoisted(() => ({
  invoke: vi.fn<(channel: string, ...args: unknown[]) => Promise<unknown>>(() =>
    Promise.resolve({ kind: "ok", catalogue: { providers: [] } }),
  ),
}));
vi.mock("electron", () => ({
  ipcRenderer: { invoke: fake.invoke, on: vi.fn(), removeListener: vi.fn() },
}));
import { buildAuthBridge } from "../auth-bridge";
afterEach(() => fake.invoke.mockClear());

it("forwards the contextual catalogue request and an explicit legacy null", async () => {
  const bridge = buildAuthBridge();
  const context = {
    environmentId: null,
    os: "linux" as const,
    cpus: 2,
    memoryMb: 4096,
    diskMb: null,
    region: "us-east",
  };
  await bridge.getSandboxCatalogue("test-bearer", context);
  await bridge.getSandboxCatalogue("test-bearer", null);
  expect(fake.invoke.mock.calls).toEqual([
    [RunnerHostInvoke.getSandboxCatalogue, "test-bearer", context],
    [RunnerHostInvoke.getSandboxCatalogue, "test-bearer", null],
  ]);
});

it("keeps the five-argument runSandboxVerb call for old callers and forwards the opt-in only when passed", async () => {
  const bridge = buildAuthBridge();
  await bridge.runSandboxVerb("test-bearer", "sbx_1", "start", "send", 87_000);
  await bridge.runSandboxVerb(
    "test-bearer",
    "sbx_1",
    "resume",
    "open-files",
    87_000,
    true,
  );
  expect(fake.invoke.mock.calls).toEqual([
    [
      RunnerHostInvoke.runSandboxVerb,
      "test-bearer",
      "sbx_1",
      "start",
      "send",
      87_000,
    ],
    [
      RunnerHostInvoke.runSandboxVerb,
      "test-bearer",
      "sbx_1",
      "resume",
      "open-files",
      87_000,
      true,
    ],
  ]);
});

it("sends runSandboxVerb's once-recorded flag after the capacity-wait slot, only when it is asked for", async () => {
  const bridge = buildAuthBridge();
  await bridge.runSandboxVerb(
    "test-bearer",
    "sbx_1",
    "suspend",
    null,
    87_000,
    undefined,
    true,
  );
  await bridge.runSandboxVerb(
    "test-bearer",
    "sbx_1",
    "resume",
    null,
    87_000,
    true,
    true,
  );
  expect(fake.invoke.mock.calls).toEqual([
    [
      RunnerHostInvoke.runSandboxVerb,
      "test-bearer",
      "sbx_1",
      "suspend",
      null,
      87_000,
      false,
      true,
    ],
    [
      RunnerHostInvoke.runSandboxVerb,
      "test-bearer",
      "sbx_1",
      "resume",
      null,
      87_000,
      true,
      true,
    ],
  ]);
});

it("sends destroySandbox's once-recorded flag only when it is asked for", async () => {
  const bridge = buildAuthBridge();
  await bridge.destroySandbox("test-bearer", "sbx_1", true);
  await bridge.destroySandbox("test-bearer", "sbx_1", true, true);
  expect(fake.invoke.mock.calls).toEqual([
    [RunnerHostInvoke.destroySandbox, "test-bearer", "sbx_1", true],
    [RunnerHostInvoke.destroySandbox, "test-bearer", "sbx_1", true, true],
  ]);
});

it("cancels a capacity wait over its own channel", async () => {
  fake.invoke.mockResolvedValueOnce({ kind: "ok" });
  const bridge = buildAuthBridge();
  const operationId = "550e8400-e29b-41d4-a716-446655440000";
  await expect(
    bridge.cancelSandboxWake("test-bearer", "sbx_1", operationId),
  ).resolves.toEqual({ kind: "ok" });
  expect(RunnerHostInvoke.cancelSandboxWake).toBe(
    "runnerHost:sandboxes:cancelWake",
  );
  expect(fake.invoke.mock.calls).toEqual([
    [RunnerHostInvoke.cancelSandboxWake, "test-bearer", "sbx_1", operationId],
  ]);
});

it("passes the environment on both booking reads", async () => {
  const bridge = buildAuthBridge();
  await bridge.getSandboxBookings("test-bearer", "env_personal");
  await bridge.getSandboxBookingOffers("test-bearer", "env_personal");
  expect(fake.invoke.mock.calls).toEqual([
    [RunnerHostInvoke.getSandboxBookings, "test-bearer", "env_personal"],
    [RunnerHostInvoke.getSandboxBookingOffers, "test-bearer", "env_personal"],
  ]);
});
