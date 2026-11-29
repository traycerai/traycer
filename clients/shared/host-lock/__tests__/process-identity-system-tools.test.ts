import { afterEach, expect, it, vi } from "vitest";

const STAMP = "Sun Nov  1 07:00:00 2026";
const IDENTITY = "darwin:Sun Nov 1 07:00:00 2026";
const PID = 54_321;
const originalPlatform = process.platform;
const calls = vi.hoisted(() => ({
  sync: vi.fn(),
  async: vi.fn(),
}));

interface SpawnOptions {
  readonly env: NodeJS.ProcessEnv | undefined;
  readonly stdio: readonly string[] | undefined;
}

function hasDeterministicFormat(options: SpawnOptions): boolean {
  return options.env?.LC_ALL === "C" && options.env.TZ === "UTC";
}

vi.mock("node:child_process", () => ({
  execFileSync: (
    command: string,
    args: readonly string[],
    options: SpawnOptions,
  ) =>
    calls.sync(command, args, {
      deterministicFormat: hasDeterministicFormat(options),
      stdio: options.stdio,
    }),
  execFile: (
    command: string,
    args: readonly string[],
    options: SpawnOptions,
    reply: (error: null, stdout: string) => void,
  ) => {
    calls.async(command, args, hasDeterministicFormat(options));
    reply(null, args.includes("lstart=") ? `${STAMP}\n` : "00:00\n");
  },
}));

afterEach(() => {
  Object.defineProperty(process, "platform", { value: originalPlatform });
  vi.unstubAllEnvs();
  vi.resetAllMocks();
  vi.resetModules();
});

it.each([
  { name: "absent PATH", path: undefined },
  { name: "PATH containing only shims", path: "/fixture/shims" },
])("uses /bin/ps for both Darwin readers with $name", async ({ path }) => {
  Object.defineProperty(process, "platform", { value: "darwin" });
  vi.stubEnv("PATH", path);
  calls.sync.mockReturnValueOnce(`${STAMP}\n`).mockReturnValueOnce("00:00\n");
  const identity = await import("../process-identity");

  expect(identity.readProcessStartIdentity(PID)).toBe(IDENTITY);
  await expect(identity.observeProcessStartAsync(PID, null)).resolves.toEqual({
    kind: "identity",
    identity: IDENTITY,
  });
  expect(identity.readProcessStartTimeMs(PID)).toEqual(expect.any(Number));
  await expect(identity.ownProcessStartTimeMsAsync()).resolves.toEqual(
    expect.any(Number),
  );

  expect(calls.sync.mock.calls).toEqual([
    [
      "/bin/ps",
      ["-p", String(PID), "-o", "lstart="],
      {
        deterministicFormat: true,
        stdio: ["ignore", "pipe", "pipe"],
      },
    ],
    [
      "/bin/ps",
      ["-p", String(PID), "-o", "etime="],
      { deterministicFormat: false, stdio: ["ignore", "pipe", "pipe"] },
    ],
  ]);
  expect(calls.async.mock.calls).toEqual([
    ["/bin/ps", ["-p", String(PID), "-o", "lstart="], true],
    ["/bin/ps", ["-p", String(process.pid), "-o", "etime="], false],
  ]);
});
