import type { UserSessionListItem } from "@traycer/protocol/auth/devices-sessions";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import {
  stopSignedInSandboxes,
  warnSandboxesStillRunning,
} from "@/lib/sandboxes/stop-session-sandboxes";
import { useAuthStore } from "@/stores/auth/auth-store";

let signIn: RealSignInBinding | null = null;

function realSignIn(): RealSignInBinding {
  if (signIn === null) throw new Error("no sign-in");
  return signIn;
}

function session(
  familyId: string,
  clientKind: string,
  hostId: string,
  displayLabel: string,
): UserSessionListItem {
  return {
    familyId,
    clientKind,
    hostId,
    displayLabel,
    platform: "linux",
    appVersion: null,
    location: null,
    createdAt: "2026-07-01T00:00:00.000Z",
    lastSeenAt: "2026-07-08T00:00:00.000Z",
    revoked: false,
    revokedAt: null,
    revokedBy: null,
    current: false,
  };
}

/** The account's signed-in sessions and its sandboxes, as the cloud lists them. */
function serve(
  sessions: UserSessionListItem[],
  sandboxHostIds: readonly string[],
) {
  const { auth } = realSignIn();
  vi.spyOn(auth, "fetchUserSessions").mockResolvedValue({ sessions });
  vi.spyOn(auth, "listSandboxes").mockResolvedValue({
    kind: "ok",
    response: {
      sandboxes: sandboxHostIds.map((hostId) =>
        sandboxSummaryFixture({ id: `sbx-of-${hostId}`, hostId }),
      ),
    },
  });
  return vi.spyOn(auth, "runSandboxVerb").mockResolvedValue({
    kind: "ok",
    settled: false,
    state: "stopped",
  });
}

function refused(status: number, code: string) {
  return {
    kind: "refused" as const,
    status,
    code,
    reason: null,
    shortfallMc: null,
    newRateMcPerHour: null,
    currentAwakeBurnMcPerHour: null,
    message: null,
  };
}

beforeEach(async () => {
  signIn = await createRealSignInBinding();
});

afterEach(() => {
  signIn?.dispose();
  signIn = null;
  useAuthStore.getState().setSignedOut();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("stopSignedInSandboxes", () => {
  it("stops each sandbox on its own and names only the one whose stop failed", async () => {
    const stop = serve(
      [
        session("family-1", "sandbox", "host-1", "build box"),
        session("family-2", "sandbox", "host-2", "gpu box"),
      ],
      ["host-1", "host-2"],
    );
    stop.mockRejectedValueOnce(new Error("no answer"));

    await expect(stopSignedInSandboxes(realSignIn().auth)).resolves.toEqual([
      "build box",
    ]);
    expect(stop.mock.calls.map(([sandboxId]) => sandboxId)).toEqual([
      "sbx-of-host-1",
      "sbx-of-host-2",
    ]);
  });

  it("leaves running a sandbox that only a host session names", async () => {
    const stop = serve(
      [session("family-1", "host", "host-1", "build box")],
      ["host-1"],
    );

    await expect(stopSignedInSandboxes(realSignIn().auth)).resolves.toEqual([]);
    expect(stop).not.toHaveBeenCalled();
  });

  it("stops one in use too, asks for an answer once the stop is recorded, and waits 30 seconds for it", async () => {
    const stop = serve(
      [session("family-1", "sandbox", "host-1", "build box")],
      ["host-1"],
    );

    await stopSignedInSandboxes(realSignIn().auth);

    expect(stop).toHaveBeenCalledExactlyOnceWith(
      "sbx-of-host-1",
      "stop",
      { gesture: null, answerOnceRecorded: true, force: true },
      30_000,
    );
  });

  it.each([
    [
      "rejects",
      () => Promise.reject(new Error("Couldn't reach Traycer.")),
    ] as const,
    ["answers nothing", () => Promise.resolve(null)] as const,
  ])("answers null when the session read %s", async (_name, read) => {
    vi.spyOn(realSignIn().auth, "fetchUserSessions").mockImplementation(read);

    await expect(stopSignedInSandboxes(realSignIn().auth)).resolves.toBeNull();
  });

  it.each([
    ["stopping", []],
    ["stopped", []],
    ["released", []],
    ["destroying", []],
    ["destroyed", []],
    ["awake", ["build box"]],
    ["suspending", ["build box"]],
    [null, ["build box"]],
  ] as const)(
    "after a stop answered with a sandbox in state %s, names %j",
    async (state, named) => {
      const stop = serve(
        [session("family-1", "sandbox", "host-1", "build box")],
        ["host-1"],
      );
      stop.mockResolvedValue({ kind: "ok", settled: false, state });

      await expect(stopSignedInSandboxes(realSignIn().auth)).resolves.toEqual(
        named,
      );
    },
  );

  it("names the person's own sandboxes that are still waking, and no team's", async () => {
    const stop = serve(
      [session("family-1", "sandbox", "host-1", "build box")],
      [],
    );
    const member = { userId: "user-a", displayName: "A" };
    vi.spyOn(realSignIn().auth, "listSandboxes").mockResolvedValue({
      kind: "ok",
      response: {
        sandboxes: [
          // Signed in by the time the sessions are read, so it is stopped.
          { hostId: "host-1", state: "resuming" as const },
          { displayName: "new box", state: "creating" as const },
          { displayName: "cold box", state: "starting" as const },
          { displayName: "warm box", state: "resuming" as const },
          { displayName: "asleep box", state: "suspended" as const },
          {
            displayName: "team box",
            state: "creating" as const,
            createdBy: member,
          },
          {
            displayName: "pod",
            state: "starting" as const,
            kind: "automation" as const,
          },
        ].map((row, index) =>
          sandboxSummaryFixture({
            id: `sbx-${index}`,
            hostId: `waking-${index}`,
            ...row,
          }),
        ),
      },
    });

    await expect(stopSignedInSandboxes(realSignIn().auth)).resolves.toEqual([
      "new box",
      "cold box",
      "warm box",
    ]);
    expect(stop.mock.calls.map(([sandboxId]) => sandboxId)).toEqual(["sbx-0"]);
  });

  it.each([
    ["no sandbox is signed in", [], null],
    [
      "one is signed in",
      [session("family-1", "sandbox", "host-1", "build box")],
      ["build box"],
    ],
  ])(
    "when the sandboxes can't be listed and %s, does not say all is stopped",
    async (_name, sessions, answer) => {
      serve(sessions, []);
      vi.spyOn(realSignIn().auth, "listSandboxes").mockRejectedValue(
        new Error("no answer"),
      );

      await expect(stopSignedInSandboxes(realSignIn().auth)).resolves.toEqual(
        answer,
      );
    },
  );

  it("counts a sandbox that is no longer listed as stopped", async () => {
    const stop = serve(
      [session("family-1", "sandbox", "host-1", "build box")],
      [],
    );

    await expect(stopSignedInSandboxes(realSignIn().auth)).resolves.toEqual([]);
    expect(stop).not.toHaveBeenCalled();
  });

  it("counts a stop answered 404 as stopped", async () => {
    const stop = serve(
      [session("family-1", "sandbox", "host-1", "build box")],
      ["host-1"],
    );
    stop.mockResolvedValue(refused(404, "sandbox_not_found"));

    await expect(stopSignedInSandboxes(realSignIn().auth)).resolves.toEqual([]);
    expect(stop).toHaveBeenCalledTimes(1);
  });
});

describe("warnSandboxesStillRunning", () => {
  it.each([
    ["every sandbox stopped", [], null],
    [
      "some are named",
      ["build box", "gpu box"],
      "build box, gpu box. Sign in again to stop them.",
    ],
    ["they could not be listed", null, "Sign in again to check."],
  ])("when %s", (_name, names, description) => {
    const warning = vi.spyOn(toast, "warning");

    warnSandboxesStillRunning(names);

    expect(warning.mock.calls).toEqual(
      description === null
        ? []
        : [
            [
              "Sandboxes may still be running",
              { description, duration: Infinity },
            ],
          ],
    );
  });
});
