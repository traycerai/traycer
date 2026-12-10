import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  QueryClient,
  QueryClientProvider,
  onlineManager,
} from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  createEndablePressBinding,
  type EndablePressBinding,
} from "@/hooks/epic/__tests__/endable-press-binding";

const mocks = vi.hoisted(() => ({
  openOneShotStreamTransport: vi.fn(),
  toastInfo: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  reportableWarningToast: vi.fn(),
}));
const bound = vi.hoisted(
  (): { binding: { readonly auth: EndablePressBinding["auth"] } | null } => ({
    binding: null,
  }),
);

vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () => bound.binding,
}));
vi.mock("sonner", () => ({
  toast: {
    info: mocks.toastInfo,
    success: mocks.toastSuccess,
    error: mocks.toastError,
    dismiss: () => undefined,
    getToasts: () => [],
  },
}));
vi.mock("@/lib/reportable-error-toast", () => ({
  reportableWarningToast: mocks.reportableWarningToast,
  reportableErrorToast: () => undefined,
}));
vi.mock("@/lib/host/one-shot-stream-transport", () => ({
  openOneShotStreamTransport: mocks.openOneShotStreamTransport,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostDirectory: () => ({ findById: () => ({ hostId: "host-1" }) }),
  useHostClient: () => ({
    getRequestContextUserId: (): string => "user-a",
    getRequestContext: () => ({ credentials: "token-a" }),
  }),
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({
    authnBaseUrl: "https://authn.invalid",
    hostTokens: {},
  }),
}));

import { useEpicSweepWorktrees } from "@/hooks/epic/use-epic-sweep-worktrees-mutation";

const ENDED_REASON = "The sign-in ended before the deletion was sent.";

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  bound.binding = null;
  useAuthStore.getState().setSignedOut();
});

/** Presses a sweep, ends its sign-in before the held mutation runs, and lets it run. */
async function sweepAfterEnd(end: (held: EndablePressBinding) => void) {
  const held = createEndablePressBinding();
  bound.binding = held;
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const invalidate = vi.spyOn(client, "invalidateQueries");
  const { result } = renderHook(() => useEpicSweepWorktrees(), {
    wrapper: (props: { readonly children: ReactNode }) =>
      createElement(QueryClientProvider, { client }, props.children),
  });
  onlineManager.setOnline(false);
  act(() =>
    result.current.mutate({
      hostId: "host-1",
      worktrees: [
        {
          worktreePath: "/wt/a",
          branch: null,
          repoIdentifier: null,
          stopOwners: false,
        },
        {
          worktreePath: "/wt/b",
          branch: null,
          repoIdentifier: null,
          stopOwners: false,
        },
      ],
    }),
  );
  await waitFor(() =>
    expect(client.getMutationCache().getAll()[0]?.state.isPaused).toBe(true),
  );
  act(() => end(held));
  onlineManager.setOnline(true);
  await waitFor(() =>
    expect(client.getMutationCache().getAll()[0]?.state.status).toBe("success"),
  );
  return { invalidate };
}

describe("a sweep whose press's sign-in ended before its streams opened", () => {
  it("dials nothing and says its paths were not removed, with the reason, where its notice shows", async () => {
    const { invalidate } = await sweepAfterEnd((held) =>
      held.endOnSameAccount(),
    );

    expect(mocks.openOneShotStreamTransport).not.toHaveBeenCalled();
    expect(mocks.reportableWarningToast).toHaveBeenCalledTimes(1);
    expect(mocks.reportableWarningToast).toHaveBeenCalledWith(
      "2 worktrees couldn't be removed",
      {
        description: `/wt/a: ${ENDED_REASON} · /wt/b: ${ENDED_REASON}`,
      },
      expect.anything(),
    );
    expect(invalidate).toHaveBeenCalled();
  });

  it("says nothing at all where its notice is hidden, and still refreshes the caches", async () => {
    const { invalidate } = await sweepAfterEnd((held) =>
      held.endOnAnotherAccount(),
    );

    expect(mocks.openOneShotStreamTransport).not.toHaveBeenCalled();
    expect(mocks.toastInfo).not.toHaveBeenCalled();
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
    expect(mocks.toastError).not.toHaveBeenCalled();
    expect(mocks.reportableWarningToast).not.toHaveBeenCalled();
    expect(invalidate).toHaveBeenCalled();
  });
});
