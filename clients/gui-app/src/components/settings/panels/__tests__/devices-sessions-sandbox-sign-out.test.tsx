/**
 * Signing a sandbox out of Settings > Sessions: the real panel and hooks over a
 * real sign-in, with the cloud's answers stubbed at the auth service.
 */
import type { ReactNode } from "react";
import type { UserSessionListItem } from "@traycer/protocol/auth/devices-sessions";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useAuthStore } from "@/stores/auth/auth-store";

const bound = vi.hoisted(
  (): { binding: RealSignInBinding["binding"] | null } => ({ binding: null }),
);
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () => bound.binding,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => bound.binding,
  useAuthService: () => {
    if (bound.binding === null) throw new Error("no binding");
    return bound.binding.auth;
  },
}));

import { useAuthRevokeAllSessions } from "@/hooks/auth/use-revoke-all-sessions-mutation";
import { DevicesSessionsPanel } from "../devices-sessions-panel";

let signIn: RealSignInBinding | null = null;
let queryClient: QueryClient | null = null;

function realSignIn(): RealSignInBinding {
  if (signIn === null) throw new Error("no sign-in");
  return signIn;
}

function wrapper(props: { readonly children: ReactNode }): ReactNode {
  if (queryClient === null) throw new Error("no query client");
  return (
    <RunnerHostProvider runnerHost={realSignIn().runnerHost}>
      <QueryClientProvider client={queryClient}>
        {props.children}
      </QueryClientProvider>
    </RunnerHostProvider>
  );
}

function sandboxSession(
  familyId: string,
  hostId: string,
  displayLabel: string,
): UserSessionListItem {
  return {
    familyId,
    clientKind: "sandbox",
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

/** Two signed-in sandboxes, `build box` listed first. */
function serveTwoSandboxes() {
  const { auth } = realSignIn();
  const sessions = vi.spyOn(auth, "fetchUserSessions").mockResolvedValue({
    sessions: [
      {
        ...sandboxSession("family-1", "host-1", "build box"),
        lastSeenAt: "2026-07-09T00:00:00.000Z",
      },
      sandboxSession("family-2", "host-2", "gpu box"),
    ],
  });
  vi.spyOn(auth, "listSandboxes").mockResolvedValue({
    kind: "ok",
    response: {
      sandboxes: [
        sandboxSummaryFixture({ id: "sbx-2", hostId: "host-2" }),
        sandboxSummaryFixture({ id: "sbx-1", hostId: "host-1" }),
      ],
    },
  });
  const stop = vi.spyOn(auth, "runSandboxVerb").mockResolvedValue({
    kind: "ok",
    settled: false,
    state: "stopped",
  });
  return { sessions, stop };
}

function revokedAll() {
  return vi.spyOn(realSignIn().auth, "revokeAllSessions").mockResolvedValue({
    kind: "ok",
    response: {
      ok: true,
      tokenVersion: 2,
      hostsSignaled: 0,
      residual: { githubProviderTokenHours: 0 },
    },
  });
}

async function signOutBuildBox(): Promise<void> {
  vi.spyOn(realSignIn().auth, "revokeUserSession").mockResolvedValue({
    kind: "sandbox",
    hostId: "host-1",
  });
  render(<DevicesSessionsPanel />, { wrapper });
  await screen.findByText("build box / linux");
  fireEvent.click(screen.getAllByRole("button", { name: "Sign out" })[0]);
}

beforeEach(async () => {
  signIn = await createRealSignInBinding();
  bound.binding = signIn.binding;
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
});

afterEach(() => {
  cleanup();
  queryClient?.clear();
  queryClient = null;
  signIn?.dispose();
  signIn = null;
  bound.binding = null;
  useAuthStore.getState().setSignedOut();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("signing out one sandbox", () => {
  it("stops the sandbox of the named host and removes its row without reading the sessions again", async () => {
    const { sessions, stop } = serveTwoSandboxes();

    await signOutBuildBox();

    await waitFor(() =>
      expect(screen.queryByText("build box / linux")).toBeNull(),
    );
    expect(screen.getByText("gpu box / linux")).toBeDefined();
    expect(stop).toHaveBeenCalledTimes(1);
    expect(stop.mock.calls[0].slice(0, 3)).toEqual([
      "sbx-1",
      "stop",
      { gesture: null, answerOnceRecorded: true },
    ]);
    expect(sessions).toHaveBeenCalledTimes(1);
  });

  it("says a sandbox in use stays awake, and keeps its row", async () => {
    const { stop } = serveTwoSandboxes();
    stop.mockResolvedValue({
      kind: "refused",
      status: 409,
      code: "sandbox_busy",
      reason: null,
      shortfallMc: null,
      newRateMcPerHour: null,
      currentAwakeBurnMcPerHour: null,
      message: null,
    });

    await signOutBuildBox();

    expect(
      await screen.findByText(
        "It's in use (an agent turn or a running shell), so it stays awake.",
      ),
    ).toBeDefined();
    expect(screen.getByText("build box / linux")).toBeDefined();
  });
});

it("keeps the row of a sandbox whose stop was only noted, and says it is changing state", async () => {
  const { stop } = serveTwoSandboxes();
  stop.mockResolvedValue({ kind: "ok", settled: false, state: "awake" });

  await signOutBuildBox();

  expect(
    await screen.findByText(
      "This sandbox is changing state. Try again in a moment.",
    ),
  ).toBeDefined();
  expect(screen.getByText("build box / linux")).toBeDefined();
});

describe("signing out everywhere with sandboxes signed in", () => {
  function pressSignOutEverywhere() {
    const { result } = renderHook(() => useAuthRevokeAllSessions(), {
      wrapper,
    });
    const revocation = realSignIn().auth.prepareSessionRevocation(null);
    return result.current.mutateAsync(revocation.isCurrent);
  }

  it("stops them before it revokes, and still revokes when a stop fails", async () => {
    const { stop } = serveTwoSandboxes();
    stop.mockRejectedValueOnce(new Error("no answer"));
    const revoke = revokedAll();

    await expect(pressSignOutEverywhere()).resolves.toMatchObject({
      sandboxesStillRunning: ["build box"],
    });

    expect(revoke).toHaveBeenCalledTimes(1);
    expect(stop).toHaveBeenCalledTimes(2);
    expect(Math.max(...stop.mock.invocationCallOrder)).toBeLessThan(
      revoke.mock.invocationCallOrder[0],
    );
  });

  it("sends no revoke once another account signed in during the stops", async () => {
    const { stop } = serveTwoSandboxes();
    const stopping = Promise.withResolvers<void>();
    const stopSent = Promise.withResolvers<void>();
    stop.mockImplementation(async () => {
      stopSent.resolve();
      await stopping.promise;
      return { kind: "ok", settled: false, state: "stopped" };
    });
    const revoke = revokedAll();
    const signingOut = expect(pressSignOutEverywhere()).rejects.toThrow(
      "Sign in to manage sessions.",
    );
    await stopSent.promise;

    await realSignIn().switchTo("user-b");
    stopping.resolve();

    await signingOut;
    expect(revoke).not.toHaveBeenCalled();
  });
});
