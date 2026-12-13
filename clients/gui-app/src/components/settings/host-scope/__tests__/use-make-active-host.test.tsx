import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { ActivateResult } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { hostScopeOptionFixture } from "../host-scope-fixture";

/**
 * `useMakeActiveHost` directly: the seam `useHostScopeFor` now delegates
 * to and the account menu's Host section calls straight. `activate-single-flight.test.tsx`
 * already pins the single-flight guard through `useHostScopeFor`; this suite
 * proves the extracted hook carries the same behaviour on its own, with no
 * `useHostScopeFor` in between - including the R1-A2 module-level latch,
 * which must survive a surface unmounting and must be shared by two mounted
 * at once.
 */
const activateCalls: string[] = [];
const activatedAccounts: string[] = [];
let activation: Promise<unknown> | null = null;
let resolveActivate: ((result: ActivateResult) => void) | null = null;
let rejectActivate: ((error: Error) => void) | null = null;

interface TestRequestContext {
  readonly userId: string;
  readonly abortController: AbortController;
  readonly abortSignal: AbortSignal;
}

function requestContextFor(userId: string): TestRequestContext {
  const abortController = new AbortController();
  return {
    userId,
    abortController,
    abortSignal: abortController.signal,
  };
}

let requestContext = requestContextFor("user-1");

const authority = {
  activate: (hostId: string): Promise<ActivateResult> => {
    activateCalls.push(hostId);
    activatedAccounts.push(requestContext.userId);
    return new Promise<ActivateResult>((resolve, reject) => {
      resolveActivate = resolve;
      rejectActivate = reject;
    });
  },
};

const mocks = vi.hoisted(() => ({
  toastError: vi.fn(),
  wake: vi.fn(),
}));

vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({ selectionAuthority: authority }),
}));

vi.mock("@/lib/host", () => ({
  useHostClient: () => ({
    getRequestContext: () => requestContext,
    getRequestContextUserId: () => requestContext.userId,
  }),
}));

vi.mock("sonner", () => ({ toast: { error: mocks.toastError } }));

vi.mock("@/lib/sandboxes/sandbox-wake", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sandboxes/sandbox-wake")>()),
  wakeSandboxOnPickWithNotice: mocks.wake,
}));

vi.mock("@/hooks/host/use-host-client-for", () => ({
  useHostClientFor: () => null,
}));

vi.mock("@/lib/analytics", () => ({
  Analytics: { getInstance: () => ({ track: () => undefined }) },
  AnalyticsEvent: { HostSelected: "HostSelected" },
}));

import { useMakeActiveHost } from "@/components/settings/host-scope/use-host-scope";

let queryClient = new QueryClient();

function renderMakeActiveHost(hosts: readonly HostScopeOption[]) {
  return renderHook(() => useMakeActiveHost(hosts), {
    wrapper: ({ children }: { readonly children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    ),
  });
}

const hosts = [
  hostScopeOptionFixture({ hostId: "host-a" }),
  hostScopeOptionFixture({ hostId: "host-b", isActive: false }),
];

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  requestContext = requestContextFor("user-1");
  mocks.toastError.mockReset();
  mocks.wake.mockReset();
});

afterEach(async () => {
  // The latch lives on a module-level `WeakMap` keyed by `authority`, which
  // this whole file shares - an unresolved `activate` from one test is still
  // the authority's pending entry when the next test's hook mounts. Settle it
  // first, or "nothing in flight" (every test's own precondition) is false
  // before that test even runs.
  const resolve = resolveActivate;
  if (resolve !== null) {
    await act(async () => {
      resolve({ ok: true });
      await activation;
    });
  }
  cleanup();
  queryClient.clear();
  activateCalls.length = 0;
  activatedAccounts.length = 0;
  resolveActivate = null;
  rejectActivate = null;
  activation = null;
  requestContext.abortController.abort();
  requestContext = requestContextFor("user-1");
});

describe("useMakeActiveHost", () => {
  it("issues ONE activate when two calls land in the same batch", () => {
    const { result } = renderMakeActiveHost(hosts);

    expect(result.current.isActivating).toBe(false);

    act(() => {
      activation = result.current.makeActive("host-b");
      void result.current.makeActive("host-b");
    });

    expect(activateCalls).toEqual(["host-b"]);
    expect(result.current.isActivating).toBe(true);
    expect(result.current.activatingHostId).toBe("host-b");
  });

  it("keeps the latch across a close-and-reopen of the surface (R1-A2)", async () => {
    // A surface can unmount while its write is pending. That write must still
    // gate the next mount, even while no component watches it.
    const first = renderMakeActiveHost(hosts);

    act(() => {
      activation = first.result.current.makeActive("host-b");
    });
    expect(activateCalls).toEqual(["host-b"]);

    first.unmount();

    const second = renderMakeActiveHost(hosts);
    expect(second.result.current.isActivating).toBe(true);
    expect(second.result.current.activatingHostId).toBe("host-b");

    // A pick on the reopened surface must not fire a second write while the
    // first is still the authority's outstanding one.
    act(() => {
      void second.result.current.makeActive("host-a");
    });
    expect(activateCalls).toEqual(["host-b"]);

    await act(async () => {
      resolveActivate?.({ ok: true });
      await activation;
    });

    expect(second.result.current.isActivating).toBe(false);
    expect(second.result.current.activatingHostId).toBeNull();

    act(() => {
      activation = second.result.current.makeActive("host-a");
    });
    expect(activateCalls).toEqual(["host-b", "host-a"]);
  });

  it("shares the latch between two instances mounted at once (Settings + the menu)", () => {
    const settings = renderMakeActiveHost(hosts);
    const menu = renderMakeActiveHost(hosts);

    expect(settings.result.current.isActivating).toBe(false);
    expect(menu.result.current.isActivating).toBe(false);

    act(() => {
      activation = settings.result.current.makeActive("host-a");
    });

    expect(activateCalls).toEqual(["host-a"]);
    // The write came from `settings`, and `menu` sees it too - one window,
    // one in-flight activation, whichever surface asked.
    expect(menu.result.current.isActivating).toBe(true);
    expect(menu.result.current.activatingHostId).toBe("host-a");

    // The OTHER instance's pick must not slip a second write past the guard.
    act(() => {
      void menu.result.current.makeActive("host-b");
    });
    expect(activateCalls).toEqual(["host-a"]);
    expect(settings.result.current.isActivating).toBe(true);
  });

  it.each(["success", "refusal", "lost answer"] as const)(
    "does not use a delayed %s result after the signing-in request context changes",
    async (answer) => {
      const sandbox = hostScopeOptionFixture({
        hostId: "sandbox-host",
        name: "Named sandbox",
        isLocalMachine: false,
        isActive: false,
        kind: "sandbox",
        sandbox: {
          state: "suspended",
          frozen: false,
          summary: sandboxSummaryFixture({
            id: "sbx-owned",
            hostId: "sandbox-host",
            state: "suspended",
          }),
          ownerKind: "user",
          teamOwned: false,
        },
      });
      const { result } = renderMakeActiveHost([sandbox]);
      const showWakeRefusal = vi.fn<(show: () => void) => void>();
      const origin = requestContext;

      act(() => {
        activation = result.current.makeActiveWithWakeNotice(
          sandbox,
          showWakeRefusal,
          () => !origin.abortSignal.aborted,
        );
      });
      expect(activateCalls).toEqual(["sandbox-host"]);
      expect(activatedAccounts).toEqual(["user-1"]);

      requestContext.abortController.abort();
      requestContext = requestContextFor("user-2");
      await act(async () => {
        if (answer === "success") resolveActivate?.({ ok: true });
        else if (answer === "refusal")
          resolveActivate?.({ ok: false, reason: "unrecognized" });
        else rejectActivate?.(new Error("activation response was lost"));
        await activation;
      });

      expect(mocks.wake).not.toHaveBeenCalled();
      expect(mocks.toastError).not.toHaveBeenCalled();
      expect(showWakeRefusal).not.toHaveBeenCalled();
      expect(activatedAccounts).toEqual(["user-1"]);
    },
  );

  describe("a management-only row", () => {
    const withSummary = (hostId: string, summary: SandboxSummary | null) =>
      hostScopeOptionFixture({
        hostId,
        kind: "sandbox",
        isActive: false,
        sandbox: {
          state: "awake",
          frozen: false,
          summary,
          ownerKind: "unknown",
          teamOwned: false,
        },
      });
    const rows = [
      hostScopeOptionFixture({ hostId: "host-a" }),
      withSummary(
        "host-burst",
        sandboxSummaryFixture({ hostId: "host-burst", burst: true }),
      ),
      withSummary(
        "host-pod",
        sandboxSummaryFixture({ hostId: "host-pod", kind: "automation" }),
      ),
      withSummary("host-unconfirmed", null),
      withSummary(
        "host-sandbox",
        sandboxSummaryFixture({ hostId: "host-sandbox", burst: false }),
      ),
    ];

    it.each(["host-pod", "host-unconfirmed", "host-missing"])(
      "writes nothing when %s is made active, and holds no latch",
      async (hostId) => {
        const { result } = renderMakeActiveHost(rows);

        await act(async () => {
          await result.current.makeActive(hostId);
        });

        expect(activateCalls).toEqual([]);
        expect(result.current.isActivating).toBe(false);
        expect(result.current.activatingHostId).toBeNull();
      },
    );

    it("does not let a refused pick block the next legal one", () => {
      const { result } = renderMakeActiveHost(rows);

      act(() => {
        void result.current.makeActive("host-pod");
        activation = result.current.makeActive("host-a");
      });

      expect(activateCalls).toEqual(["host-a"]);
    });

    it("writes for a confirmed personal burst sandbox, which is explicitly activatable", () => {
      const { result } = renderMakeActiveHost(rows);

      act(() => {
        activation = result.current.makeActive("host-burst");
      });

      expect(activateCalls).toEqual(["host-burst"]);
    });

    it("still writes for a personal host and for an ordinary confirmed sandbox", async () => {
      const { result } = renderMakeActiveHost(rows);

      act(() => {
        activation = result.current.makeActive("host-sandbox");
      });
      expect(activateCalls).toEqual(["host-sandbox"]);

      await act(async () => {
        resolveActivate?.({ ok: true });
        await activation;
      });
      act(() => {
        activation = result.current.makeActive("host-a");
      });
      expect(activateCalls).toEqual(["host-sandbox", "host-a"]);
    });
  });
});
