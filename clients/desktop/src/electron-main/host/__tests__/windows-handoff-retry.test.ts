import { setImmediate } from "node:timers/promises";
import { afterEach, expect, it, vi } from "vitest";
import {
  createFakeAuthorityClock,
  createTestAuthority,
  fleetHost,
} from "@traycer-clients/shared/host-selection/__tests__/selection-authority-harness";
import * as identity from "../process-identity";
import { WindowsHandoffRetry } from "../windows-handoff-retry";

const host = {
  pid: process.pid,
  startedAt: "2026-12-01T00:00:00Z",
  version: "2.0.0",
  processStartIdentity: null,
};
const refusal = {
  kind: "failed",
  errorCode: "E_WINDOWS_HOST_REOPEN_REQUIRED",
  message: "Reopen Traycer",
} as const;
const other = { ...refusal, errorCode: "E_SERVICE_CONTROL_FAILED" };

afterEach(() => {
  vi.restoreAllMocks();
});

// Keep the local computer down. The real engine starts its cooldown on
// completion. Model 1.54 seconds spent in each CLI, zero on a held poll.
async function simulateDay(
  retry: WindowsHandoffRetry | null,
  failure: typeof other,
) {
  const published = {
    ...host,
    processStartIdentity: "win32:2026-12-01T00:00:00.0000000Z",
  };
  const clock = createFakeAuthorityClock(0);
  vi.spyOn(performance, "now").mockImplementation(clock.now);
  const starts: number[] = [];
  const attempt = async () => {
    starts.push(clock.now());
    clock.advance(1540);
    return failure;
  };
  const authority = createTestAuthority({
    initialFleet: {
      identityGeneration: 0,
      localHostId: "L",
      hosts: [fleetHost("L", "local")],
    },
    initialIdentityKey: "account",
    clock,
    localHostEnsure: {
      async ensureReady() {
        const result =
          retry === null
            ? await attempt()
            : await retry.run(published, true, attempt);
        if (result.kind === "ok") return { ok: true };
        return {
          ok: false,
          reason: result.kind,
          deferred: result.kind === "deferred",
        };
      },
    },
  });
  try {
    const end = 25 * 60 * 60 * 1000;
    while (clock.now() < end) {
      await setImmediate();
      if (clock.now() < end) clock.advance(Math.min(30_000, end - clock.now()));
    }
    return starts;
  } finally {
    authority.dispose();
  }
}

it("paces only the Windows refusal across 25 hours of local host selection", async () => {
  const verdict = vi
    .spyOn(identity, "getPublishedProcessIdentityVerdict")
    .mockResolvedValue("current");
  const baseline = await simulateDay(null, refusal);
  expect(baseline).toHaveLength(2854);
  expect(baseline.slice(0, 3)).toEqual([0, 31540, 63080]);
  const paced = await simulateDay(
    new WindowsHandoffRetry(async () => ({ kind: "named", hostId: "L" })),
    refusal,
  );
  expect(paced.slice(0, 6)).toEqual([
    0, 31540, 93080, 394620, 1296160, 2197700,
  ]);
  expect(paced).toHaveLength(103);
  verdict.mockResolvedValue("indeterminate");
  const uncertain = await simulateDay(
    new WindowsHandoffRetry(async () => ({ kind: "named", hostId: "L" })),
    refusal,
  );
  expect(uncertain.slice(0, 4)).toEqual([0, 31540, 93080, 154620]);
  expect(uncertain).toHaveLength(1463);
  expect(
    await simulateDay(
      new WindowsHandoffRetry(async () => ({ kind: "unenrolled" })),
      other,
    ),
  ).toEqual(baseline);
});

it.each([
  { change: "new pid", next: { ...host, pid: process.ppid }, automatic: true },
  {
    change: "same pid, new start",
    next: { ...host, startedAt: "2026-12-02T00:00:00Z" },
    automatic: true,
  },
  {
    change: "new kernel start identity",
    next: { ...host, processStartIdentity: "windows:123456789" },
    automatic: true,
  },
  { change: "no host", next: null, automatic: true },
  { change: "explicit retry", next: host, automatic: false },
])(
  "restarts at 30 seconds after $change during a longer wait",
  async ({ next, automatic }) => {
    const retry = new WindowsHandoffRetry(async () => ({ kind: "unenrolled" }));
    const clock = createFakeAuthorityClock(0);
    vi.spyOn(performance, "now").mockImplementation(clock.now);
    const attempt = vi.fn(async () => refusal);
    await retry.run(host, true, attempt);
    clock.advance(30_000);
    await retry.run(host, true, attempt);
    await retry.run(next, automatic, attempt);
    expect(attempt).toHaveBeenCalledTimes(3);
    clock.advance(29_999);
    expect(await retry.run(next, true, attempt)).toEqual({
      kind: "deferred",
      message: refusal.message,
    });
    expect(attempt).toHaveBeenCalledTimes(3);
    clock.advance(1);
    await retry.run(next, true, attempt);
    expect(attempt).toHaveBeenCalledTimes(4);
  },
);

it.each([
  { kind: "ok", value: { running: true, version: "2.0.1" } } as const,
  other,
])("clears the wait on an intervening $kind outcome", async (outcome) => {
  const retry = new WindowsHandoffRetry(async () => ({ kind: "unenrolled" }));
  const clock = createFakeAuthorityClock(0);
  vi.spyOn(performance, "now").mockImplementation(clock.now);
  const attempt = vi.fn(async () => refusal);
  await retry.run(host, true, attempt);
  clock.advance(30_000);
  expect(await retry.run(host, true, async () => outcome)).toBe(outcome);
  await retry.run(host, true, attempt);
  clock.advance(30_000);
  await retry.run(host, true, attempt);
  expect(attempt).toHaveBeenCalledTimes(3);
});

it("admits another attempt if the host exits leaving pid.json behind", async () => {
  const existence = vi
    .spyOn(identity, "probeProcessExistenceWithoutSpawn")
    .mockReturnValue("exists");
  const retry = new WindowsHandoffRetry(async () => ({ kind: "unenrolled" }));
  const attempt = vi.fn(async () => refusal);
  await retry.run(host, true, attempt);
  existence.mockReturnValue("gone");
  await retry.run(host, true, attempt);
  await retry.run(host, true, attempt);
  expect(attempt).toHaveBeenCalledTimes(2);
});

it("paces unknown process observations separately from a verified host", async () => {
  const verdict = vi
    .spyOn(identity, "getPublishedProcessIdentityVerdict")
    .mockResolvedValue("current");
  const published = {
    ...host,
    processStartIdentity: "win32:2026-12-01T00:00:00.0000000Z",
  };
  const retry = new WindowsHandoffRetry(async () => ({
    kind: "named",
    hostId: "local",
  }));
  const attempt = vi.fn(async () => refusal);
  await retry.run(published, true, attempt);
  verdict.mockResolvedValue("indeterminate");
  await retry.run(published, true, attempt);
  await retry.run(published, true, attempt);
  expect(attempt).toHaveBeenCalledTimes(2);
  verdict.mockResolvedValue("current");
  await retry.run(published, true, attempt);
  expect(attempt).toHaveBeenCalledTimes(3);
});

it("reads the retry identity only after a refusal or to check an active wait", async () => {
  const read = vi.fn(async () => ({ kind: "named", hostId: "local" }) as const);
  const retry = new WindowsHandoffRetry(read);
  const success = async () =>
    ({ kind: "ok", value: { running: true, version: "2.0.0" } }) as const;
  await retry.run(host, true, success);
  await retry.run(host, true, async () => other);
  await retry.run(host, true, async () => {
    expect(read).not.toHaveBeenCalled();
    return refusal;
  });
  expect(read).toHaveBeenCalledOnce();
  expect((await retry.run(host, true, success)).kind).toBe("deferred");
  expect(read).toHaveBeenCalledTimes(2);
  expect((await retry.run(host, false, success)).kind).toBe("ok");
  expect(read).toHaveBeenCalledTimes(2);
});

it("discards a refusal reset during the identity read", async () => {
  const retry = new WindowsHandoffRetry(async () => {
    retry.reset();
    return { kind: "unenrolled" };
  });
  expect((await retry.run(host, true, async () => refusal)).kind).toBe(
    "deferred",
  );
  expect(await retry.run(host, true, async () => other)).toBe(other);
});
