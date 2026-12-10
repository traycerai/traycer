import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ServiceMutationAuthorityError } from "../../service/mutation-authority";

/** The clock the claim retry reads and sleeps on: a sleep moves it. */
const clock = vi.hoisted(() => ({ now: 0, overshoot: 0 }));
vi.mock("node:timers/promises", () => ({
  setTimeout: (ms: number): Promise<void> => {
    clock.now += ms + clock.overshoot;
    return Promise.resolve();
  },
}));

import {
  asWindowsHostStopWorker,
  isWindowsHostStopWorker,
  retryWindowsHostStopClaim,
  windowsHostStopHandoffMode,
  type WindowsHandoffMode,
  type WindowsHostAncestry,
} from "../windows-host-stop-handoff";

describe("windowsHostStopHandoffMode", () => {
  const PLATFORMS: readonly NodeJS.Platform[] = [
    "win32",
    "linux",
    "darwin",
    "freebsd",
  ];

  const probes = (
    ancestry: WindowsHostAncestry | null,
    restrictedJob: boolean,
  ) => ({
    host: vi.fn(() => Promise.resolve(ancestry)),
    job: vi.fn(() => Promise.resolve(restrictedJob)),
  });

  const ASKS_JOB: readonly WindowsHostAncestry[] = [
    "slot-parent",
    "unknown",
    "none",
  ];

  // ancestry x restrictive job: true / false / the probe throws.
  it.each<{
    readonly ancestry: WindowsHostAncestry | null;
    readonly job: "restricted" | "open" | "throws";
    readonly mode: WindowsHandoffMode | null;
  }>([
    { ancestry: null, job: "restricted", mode: null },
    { ancestry: null, job: "open", mode: null },
    { ancestry: null, job: "throws", mode: null },
    { ancestry: "direct", job: "restricted", mode: null },
    { ancestry: "direct", job: "open", mode: null },
    { ancestry: "direct", job: "throws", mode: null },
    { ancestry: "indirect", job: "restricted", mode: "exit" },
    { ancestry: "indirect", job: "open", mode: "exit" },
    { ancestry: "indirect", job: "throws", mode: "exit" },
    { ancestry: "slot-parent", job: "restricted", mode: "exit" },
    { ancestry: "slot-parent", job: "open", mode: null },
    { ancestry: "slot-parent", job: "throws", mode: null },
    { ancestry: "unknown", job: "restricted", mode: "exit" },
    { ancestry: "unknown", job: "open", mode: null },
    { ancestry: "unknown", job: "throws", mode: null },
    { ancestry: "none", job: "restricted", mode: "wait" },
    { ancestry: "none", job: "open", mode: null },
    { ancestry: "none", job: "throws", mode: null },
  ])(
    "on Windows with host ancestry $ancestry and a job that is $job: $mode",
    async ({ ancestry, job, mode }) => {
      const { host } = probes(ancestry, false);
      const probe = vi.fn(() =>
        job === "throws"
          ? Promise.reject(new Error("PowerShell could not start"))
          : Promise.resolve(job === "restricted"),
      );

      await expect(
        windowsHostStopHandoffMode("win32", host, probe),
      ).resolves.toBe(mode);
      expect(probe).toHaveBeenCalledTimes(
        ancestry !== null && ASKS_JOB.includes(ancestry) ? 1 : 0,
      );
    },
  );

  it.each(PLATFORMS.filter((platform) => platform !== "win32"))(
    "on %s the answer is local whatever the probes would say, and nothing is probed",
    async (platform) => {
      const { host, job } = probes("indirect", true);

      await expect(
        windowsHostStopHandoffMode(platform, host, job),
      ).resolves.toBeNull();
      expect(host).not.toHaveBeenCalled();
      expect(job).not.toHaveBeenCalled();
    },
  );

  it("surfaces a failed host probe instead of reading it as 'neither'", async () => {
    const failure = new Error("the process table could not be read");

    await expect(
      windowsHostStopHandoffMode(
        "win32",
        () => Promise.reject(failure),
        () => Promise.resolve(false),
      ),
    ).rejects.toBe(failure);
  });
});

describe("retryWindowsHostStopClaim", () => {
  type Answer = { readonly denied: boolean };
  const DENIED: Answer = { denied: true };
  const GRANTED: Answer = { denied: false };
  const isDenied = (answer: Answer): boolean => answer.denied;
  const discard = (answer: Answer): Promise<boolean> =>
    Promise.resolve(!answer.denied);
  // Host rule: a terminal is busy for 10 s after output; five more seconds
  // for the host to see the caller finish.
  const SETTLE_MS = 15_000;

  beforeEach(() => {
    clock.now = 1_000;
    clock.overshoot = 0;
    vi.spyOn(performance, "now").mockImplementation(() => clock.now);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Claims a scripted sequence of answers, recording the instant of each. */
  function scripted(answers: readonly Answer[]) {
    const asked: number[] = [];
    let next = 0;
    return {
      asked,
      claim: (): Promise<Answer> => {
        asked.push(clock.now);
        const answer = answers[Math.min(next, answers.length - 1)] ?? DENIED;
        next += 1;
        return Promise.resolve(answer);
      },
    };
  }

  it("outside the worker, a denied claim is the answer: asked once, never re-asked", async () => {
    const { claim, asked } = scripted([DENIED, GRANTED]);

    await expect(
      retryWindowsHostStopClaim(claim, isDenied, discard),
    ).resolves.toBe(DENIED);
    expect(asked).toHaveLength(1);
  });

  it("in the worker, a granted first claim is never re-asked", async () => {
    const { claim, asked } = scripted([GRANTED]);

    await expect(
      asWindowsHostStopWorker("exit", () =>
        retryWindowsHostStopClaim(claim, isDenied, discard),
      ),
    ).resolves.toBe(GRANTED);
    expect(asked).toHaveLength(1);
  });

  it("in the worker, re-asks a denied claim every half second until the host grants it", async () => {
    const { claim, asked } = scripted([DENIED, DENIED, DENIED, GRANTED]);

    await expect(
      asWindowsHostStopWorker("exit", () =>
        retryWindowsHostStopClaim(claim, isDenied, discard),
      ),
    ).resolves.toBe(GRANTED);
    expect(asked).toEqual([1_000, 1_500, 2_000, 2_500]);
  });

  it("in the worker, a claim denied for the whole settle window stands as the answer, and nothing is asked after it", async () => {
    const { claim, asked } = scripted([DENIED]);

    await expect(
      asWindowsHostStopWorker("exit", () =>
        retryWindowsHostStopClaim(claim, isDenied, discard),
      ),
    ).resolves.toBe(DENIED);

    const first = asked[0] ?? 0;
    const last = asked.at(-1) ?? 0;
    expect(last - first).toBeLessThanOrEqual(SETTLE_MS);
    expect(last - first).toBeGreaterThanOrEqual(SETTLE_MS - 500);
    expect(asked).toHaveLength(SETTLE_MS / 500);
  });

  it("in a waiting worker, a denied claim is final: the foreground is still in its own terminal", async () => {
    const { claim, asked } = scripted([DENIED, GRANTED]);

    await expect(
      asWindowsHostStopWorker("wait", () =>
        retryWindowsHostStopClaim(claim, isDenied, discard),
      ),
    ).resolves.toBe(DENIED);
    expect(asked).toHaveLength(1);
  });

  it("keeps a denial when a subsequent claim fails", async () => {
    const claim = vi
      .fn<() => Promise<Answer>>()
      .mockResolvedValueOnce(DENIED)
      .mockRejectedValueOnce(new Error("host disconnected"));

    await expect(
      asWindowsHostStopWorker("exit", () =>
        retryWindowsHostStopClaim(claim, isDenied, discard),
      ),
    ).resolves.toBe(DENIED);
    expect(claim).toHaveBeenCalledTimes(2);
  });

  it("propagates lost mutation authority after a denial", async () => {
    const failure = new ServiceMutationAuthorityError(
      new Error("authority lost"),
    );
    const claim = vi
      .fn<() => Promise<Answer>>()
      .mockResolvedValueOnce(DENIED)
      .mockRejectedValueOnce(failure);
    await expect(
      asWindowsHostStopWorker("exit", () =>
        retryWindowsHostStopClaim(claim, isDenied, discard),
      ),
    ).rejects.toBe(failure);
    expect(claim).toHaveBeenCalledTimes(2);
  });

  it("in the worker, only a denied answer is re-asked: a rejection ends the retry at once", async () => {
    const failure = new Error("the host went away");
    let asked = 0;

    await expect(
      asWindowsHostStopWorker("exit", () =>
        retryWindowsHostStopClaim(
          () => {
            asked += 1;
            return Promise.reject(failure);
          },
          isDenied,
          discard,
        ),
      ),
    ).rejects.toBe(failure);
    expect(asked).toBe(1);
  });

  it("does not start a wait when less than an interval remains", async () => {
    const claim = vi
      .fn<(deadline: number | null) => Promise<Answer>>()
      .mockImplementation(async () => {
        clock.now += 14_800;
        return DENIED;
      });
    await expect(
      asWindowsHostStopWorker("exit", () =>
        retryWindowsHostStopClaim(claim, isDenied, discard),
      ),
    ).resolves.toBe(DENIED);
    expect(claim).toHaveBeenCalledTimes(1);
  });

  it("does not send a re-ask if a delayed wait crosses the deadline", async () => {
    clock.overshoot = 600;
    const claim = vi
      .fn<(deadline: number | null) => Promise<Answer>>()
      .mockImplementation(async () => {
        clock.now += 14_000;
        return DENIED;
      });
    await expect(
      asWindowsHostStopWorker("exit", () =>
        retryWindowsHostStopClaim(claim, isDenied, discard),
      ),
    ).resolves.toBe(DENIED);
    expect(claim).toHaveBeenCalledTimes(1);
    expect(clock.now).toBeGreaterThan(16_000);
  });

  it("releases a grant arriving exactly at the deadline and returns busy", async () => {
    const release = vi.fn(async (answer: Answer) => !answer.denied);
    const claim = vi
      .fn<(deadline: number | null) => Promise<Answer>>()
      .mockResolvedValueOnce(DENIED)
      .mockImplementationOnce(async (deadline) => {
        if (deadline === null) throw new Error("missing deadline");
        clock.now = deadline;
        return GRANTED;
      });
    await expect(
      asWindowsHostStopWorker("exit", () =>
        retryWindowsHostStopClaim(claim, isDenied, release),
      ),
    ).resolves.toBe(DENIED);
    expect(claim.mock.calls[0]).toEqual([null]);
    expect(claim.mock.calls[1]).toEqual([16_000]);
    expect(release).toHaveBeenCalledExactlyOnceWith(GRANTED);
  });

  it("does not discard a terminal refusal arriving at the deadline", async () => {
    const terminal = { denied: false, refusal: true };
    const claim = vi
      .fn<() => Promise<Answer>>()
      .mockResolvedValueOnce(DENIED)
      .mockImplementationOnce(async () => {
        clock.now += 15_000;
        return terminal;
      });
    const release = vi.fn(async () => false);
    await expect(
      asWindowsHostStopWorker("exit", () =>
        retryWindowsHostStopClaim(claim, isDenied, release),
      ),
    ).resolves.toBe(terminal);
  });

  it("the worker scope covers only the work run inside it", async () => {
    const inside = scripted([DENIED]);
    const outside = scripted([DENIED]);

    const worker = asWindowsHostStopWorker("exit", () =>
      retryWindowsHostStopClaim(inside.claim, isDenied, discard),
    );
    const plain = retryWindowsHostStopClaim(outside.claim, isDenied, discard);

    await expect(plain).resolves.toBe(DENIED);
    await expect(worker).resolves.toBe(DENIED);
    expect(outside.asked).toHaveLength(1);
    expect(inside.asked.length).toBeGreaterThan(1);
  });
});

describe("isWindowsHostStopWorker", () => {
  it("is true only inside the worker's scope, in either mode", async () => {
    expect(isWindowsHostStopWorker()).toBe(false);
    expect(asWindowsHostStopWorker("exit", isWindowsHostStopWorker)).toBe(true);
    expect(asWindowsHostStopWorker("wait", isWindowsHostStopWorker)).toBe(true);
    expect(isWindowsHostStopWorker()).toBe(false);
  });
});
