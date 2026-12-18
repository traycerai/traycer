import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer, type Server } from "node:net";
import { writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

vi.mock("electron", () => ({
  app: { isPackaged: false, getAppPath: (): string => "/fake/app/path" },
}));

vi.mock("electron-log", () => ({
  default: {
    transports: { file: { level: "info" }, console: { level: "info" } },
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

// A re-check of an endpoint that does not answer is a call to the endpoint
// probe: the process-identity read is skipped for it. The probe still runs for
// real; this records when it was asked, and can hold it for `delayMs` of fake
// time to stand in for a slow check. `running` holds each real probe from its
// start (after the delay) to its settlement: it is real socket I/O with its own
// deadline timer, so the fake clock must not move while one is in flight.
const endpointProbe = vi.hoisted(() => ({
  askedAtMs: [] as number[],
  delayMs: 0,
  running: new Set<Promise<boolean>>(),
}));

vi.mock("../local-host-endpoint", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../local-host-endpoint")>();
  return {
    ...actual,
    probeLocalHostEndpoint: async (
      ...args: Parameters<typeof actual.probeLocalHostEndpoint>
    ): Promise<boolean> => {
      endpointProbe.askedAtMs.push(Date.now());
      if (endpointProbe.delayMs > 0) {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, endpointProbe.delayMs);
        });
      }
      const probing = actual.probeLocalHostEndpoint(...args);
      endpointProbe.running.add(probing);
      const done = (): void => {
        endpointProbe.running.delete(probing);
      };
      void probing.then(done, done);
      return probing;
    },
  };
});

import {
  HOST_READY_POLL_MS,
  HOST_READY_TIMEOUT_MS,
  waitForHostReady,
  type HostReadinessResult,
} from "../host-readiness";
import { __setAsyncProcessLivenessReaderForTest } from "../process-identity";

async function listenForWebsocket(): Promise<{ server: Server; port: number }> {
  const server = createServer((socket) => {
    socket.once("data", () => {
      socket.write(
        [
          "HTTP/1.1 101 Switching Protocols",
          "Upgrade: websocket",
          "Connection: Upgrade",
          "Sec-WebSocket-Accept: test",
          "",
          "",
        ].join("\r\n"),
      );
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("websocket listener has no port");
  }
  return { server, port: address.port };
}

async function closedPort(): Promise<number> {
  const { server, port } = await listenForWebsocket();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

function publishPidRecord(pidPath: string, pid: number, port: number): void {
  writeFileSync(
    pidPath,
    JSON.stringify({
      version: "1.0.0",
      pid,
      websocketUrl: `ws://127.0.0.1:${port}/rpc`,
      startedAt: new Date().toISOString(),
    }),
    "utf8",
  );
}

/**
 * Runs `waitForHostReady` at the production poll interval on a fake clock.
 * `onMs` sees each millisecond of the wait, with the poll asleep.
 */
async function waitOnFakeClock(
  timeoutMs: number,
  pidPath: string,
  onMs: (elapsedMs: number) => void,
): Promise<{ result: HostReadinessResult; elapsedMs: number }> {
  const startedAtMs = Date.now();
  let answeredAtMs: number | null = null;
  const wait = waitForHostReady(
    timeoutMs,
    pidPath,
    HOST_READY_POLL_MS,
    null,
  ).then(
    (result) => {
      answeredAtMs = Date.now();
      return result;
    },
    (error: unknown) => {
      // A rejection also ends the clock loop below; the `await` after it
      // rethrows the original error.
      answeredAtMs = Date.now();
      throw error;
    },
  );
  wait.catch(() => undefined);
  while (answeredAtMs === null) {
    // A real probe is socket I/O: let it settle before the clock moves, so its
    // own deadline timer cannot be advanced past while it is still answering.
    if (endpointProbe.running.size > 0) {
      await Promise.allSettled([...endpointProbe.running]);
      continue;
    }
    // The clock moves only while the poll is asleep, so real I/O time never
    // counts against it.
    if (vi.getTimerCount() === 0) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      continue;
    }
    onMs(Date.now() - startedAtMs);
    await vi.advanceTimersByTimeAsync(1);
  }
  return { result: await wait, elapsedMs: answeredAtMs - startedAtMs };
}

// `setImmediate` stays real: the pid read and the handshake are real I/O.
function useFakeClock(): void {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
}

afterEach(() => {
  endpointProbe.askedAtMs.length = 0;
  endpointProbe.delayMs = 0;
  endpointProbe.running.clear();
  __setAsyncProcessLivenessReaderForTest(null);
  vi.useRealTimers();
});

describe("waitForHostReady", () => {
  it("F1: rejects a handshake-reachable endpoint when pid metadata proves the publisher is dead", async () => {
    const dir = await mkdtemp(join(tmpdir(), "host-readiness-"));
    const pidPath = join(dir, "pid.json");
    const { server, port } = await listenForWebsocket();
    __setAsyncProcessLivenessReaderForTest(async () => "dead");
    try {
      await writeFile(
        pidPath,
        JSON.stringify({
          version: "1.0.0",
          pid: 999_999,
          websocketUrl: `ws://127.0.0.1:${port}/rpc`,
          startedAt: new Date().toISOString(),
        }),
        "utf8",
      );

      await expect(waitForHostReady(75, pidPath, 5, null)).resolves.toEqual({
        ready: false,
        version: null,
        pid: null,
        startedAt: null,
        reason: expect.stringContaining("published host process"),
      });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("answers ready within 50ms of a cold-starting host publishing its endpoint", async () => {
    const dir = await mkdtemp(join(tmpdir(), "host-readiness-"));
    const pidPath = join(dir, "pid.json");
    const { server, port } = await listenForWebsocket();
    __setAsyncProcessLivenessReaderForTest(async () => "alive");
    useFakeClock();
    try {
      // Just after a 50ms tick, so the next one is nearly a whole poll away.
      const { result, elapsedMs } = await waitOnFakeClock(
        HOST_READY_TIMEOUT_MS,
        pidPath,
        (ms) => {
          if (ms === 101) publishPidRecord(pidPath, process.pid, port);
        },
      );

      expect(result).toMatchObject({ ready: true, pid: process.pid });
      expect(elapsedMs - 101).toBeLessThanOrEqual(50);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("re-checks a published endpoint that does not answer every 250ms, not on every poll", async () => {
    const dir = await mkdtemp(join(tmpdir(), "host-readiness-"));
    const pidPath = join(dir, "pid.json");
    __setAsyncProcessLivenessReaderForTest(async () => "alive");
    publishPidRecord(pidPath, process.pid, await closedPort());
    useFakeClock();
    const startedAtMs = Date.now();
    try {
      const { result } = await waitOnFakeClock(1_000, pidPath, () => undefined);

      expect(result.ready).toBe(false);
      // At 0, 250, 500 and 750ms.
      expect(endpointProbe.askedAtMs.map((at) => at - startedAtMs)).toEqual([
        0, 250, 500, 750,
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("leaves the whole 250ms after a slow check answers before checking again", async () => {
    const dir = await mkdtemp(join(tmpdir(), "host-readiness-"));
    const pidPath = join(dir, "pid.json");
    publishPidRecord(pidPath, process.pid, await closedPort());
    useFakeClock();
    const startedAtMs = Date.now();
    __setAsyncProcessLivenessReaderForTest(async () => "alive");
    endpointProbe.delayMs = 200;
    try {
      await waitOnFakeClock(1_000, pidPath, () => undefined);

      // Each check takes 200ms, so the next starts 450ms after it did.
      expect(endpointProbe.askedAtMs.map((at) => at - startedAtMs)).toEqual([
        0, 450, 900,
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("checks a replacement record on the next poll, however recently the old one was checked", async () => {
    const dir = await mkdtemp(join(tmpdir(), "host-readiness-"));
    const pidPath = join(dir, "pid.json");
    const { server, port } = await listenForWebsocket();
    __setAsyncProcessLivenessReaderForTest(async () => "alive");
    publishPidRecord(pidPath, 999_999, await closedPort());
    useFakeClock();
    try {
      // The first record was checked at 0ms and is not due again until 250ms.
      const { result, elapsedMs } = await waitOnFakeClock(
        HOST_READY_TIMEOUT_MS,
        pidPath,
        (ms) => {
          if (ms === 101) publishPidRecord(pidPath, process.pid, port);
        },
      );

      expect(result).toMatchObject({ ready: true, pid: process.pid });
      expect(elapsedMs - 101).toBeLessThanOrEqual(50);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(dir, { recursive: true, force: true });
    }
  });
});
