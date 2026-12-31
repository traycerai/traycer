import {
  QueryClient,
  QueryClientProvider,
  onlineManager,
} from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SandboxVerbFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import { SettingsSaveSignInEndedError } from "@/lib/environment/settings-save-follow";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";
import { sandboxSummaryFixture } from "./sandbox-fixtures";

const bound = vi.hoisted(
  (): { binding: RealSignInBinding["binding"] | null } => ({ binding: null }),
);
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () => bound.binding,
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({ refreshHostFleet: vi.fn() }),
}));
vi.mock("@/lib/host/fleet-refresh", () => ({
  requestFleetRefresh: vi.fn(),
}));

import {
  SANDBOX_DESTROY_BATCH_CONCURRENCY,
  useSandboxDestroyBatch,
} from "@/hooks/sandboxes/use-sandbox-destroy-batch-mutation";
import { useSandboxKeep } from "@/hooks/sandboxes/use-sandbox-keep-mutation";
import { useSandboxVerb } from "@/hooks/sandboxes/use-sandbox-verb-mutation";
import { startSandboxWake } from "@/lib/sandboxes/sandbox-wake";

const KEEP_TOAST = "Couldn't keep the sandbox.";
const OK: SandboxVerbFetchResult = { kind: "ok", settled: true };

let signIn: RealSignInBinding | null = null;

beforeEach(async () => {
  toast.dismiss();
  signIn = await createRealSignInBinding();
  bound.binding = signIn.binding;
});

afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  toast.dismiss();
  signIn?.dispose();
  signIn = null;
  bound.binding = null;
  useAuthStore.getState().setSignedOut();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function held(): RealSignInBinding {
  if (signIn === null) throw new Error("the sign-in is not set up");
  return signIn;
}

function storedToastTitles(): unknown[] {
  return toast
    .getToasts()
    .flatMap((entry) => ("title" in entry ? [entry.title] : []));
}

function clientWrapper(queryClient: QueryClient) {
  return (props: { readonly children: ReactNode }): ReactNode => (
    <QueryClientProvider client={queryClient}>
      {props.children}
    </QueryClientProvider>
  );
}

function newQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

function firstMutationState(queryClient: QueryClient) {
  return queryClient.getMutationCache().getAll()[0]?.state;
}

async function waitPaused(queryClient: QueryClient): Promise<void> {
  await waitFor(() =>
    expect(firstMutationState(queryClient).isPaused).toBe(true),
  );
}

describe("a sandbox keep whose press's sign-in ended while held", () => {
  it("is not sent, and says nothing, once another account signed in", async () => {
    const keep = vi.spyOn(held().auth, "keepSandbox").mockResolvedValue(OK);
    const queryClient = newQueryClient();
    const { result } = renderHook(() => useSandboxKeep("sbx_1"), {
      wrapper: clientWrapper(queryClient),
    });
    onlineManager.setOnline(false);
    act(() => result.current.mutate());
    await waitPaused(queryClient);

    await held().switchTo("user-b");
    onlineManager.setOnline(true);

    await waitFor(() =>
      expect(firstMutationState(queryClient).status).toBe("error"),
    );
    expect(keep).not.toHaveBeenCalled();
    expect(storedToastTitles()).toEqual([]);
  });

  it("is not sent, and says its fallback, once the same account re-entered", async () => {
    const keep = vi.spyOn(held().auth, "keepSandbox").mockResolvedValue(OK);
    const queryClient = newQueryClient();
    const { result } = renderHook(() => useSandboxKeep("sbx_1"), {
      wrapper: clientWrapper(queryClient),
    });
    onlineManager.setOnline(false);
    act(() => result.current.mutate());
    await waitPaused(queryClient);

    await held().reenter();
    onlineManager.setOnline(true);

    await waitFor(() => expect(storedToastTitles()).toContain(KEEP_TOAST));
    expect(keep).not.toHaveBeenCalled();
  });
});

describe("a sandbox lifecycle verb whose press's sign-in ended while held", () => {
  it("is not sent, and says nothing, once another account signed in", async () => {
    const verb = vi.spyOn(held().auth, "runSandboxVerb").mockResolvedValue({
      kind: "ok",
      settled: true,
      state: null,
    });
    const queryClient = newQueryClient();
    const { result } = renderHook(() => useSandboxVerb("sbx_1"), {
      wrapper: clientWrapper(queryClient),
    });
    onlineManager.setOnline(false);
    act(() => result.current.mutate("suspend"));
    await waitPaused(queryClient);

    await held().switchTo("user-b");
    onlineManager.setOnline(true);

    await waitFor(() =>
      expect(firstMutationState(queryClient).status).toBe("error"),
    );
    expect(verb).not.toHaveBeenCalled();
    expect(storedToastTitles()).toEqual([]);
  });
});

describe("a batch Destroy whose sign-in ends between two targets", () => {
  it("never sends the second target, and fails as that press", async () => {
    const count = SANDBOX_DESTROY_BATCH_CONCURRENCY + 1;
    const sandboxes = Array.from({ length: count }, (_, index) =>
      sandboxSummaryFixture({
        id: `sbx_${index + 1}`,
        burst: true,
        state: "suspended",
      }),
    );
    vi.spyOn(held().auth, "listSandboxes").mockResolvedValue({
      kind: "ok",
      response: { sandboxes },
    });
    const inFlight: Array<() => void> = [];
    const destroy = vi.spyOn(held().auth, "destroySandbox").mockImplementation(
      () =>
        new Promise<SandboxVerbFetchResult>((resolve) => {
          inFlight.push(() => resolve(OK));
        }),
    );
    const queryClient = newQueryClient();
    const { result } = renderHook(() => useSandboxDestroyBatch(), {
      wrapper: clientWrapper(queryClient),
    });

    let outcome: Promise<unknown> = Promise.resolve();
    act(() => {
      outcome = result.current.mutateAsync({
        targets: sandboxes.map((row) => ({
          sandboxId: row.id,
          hostId: row.hostId,
          name: row.displayName,
          guard: "idle",
        })),
        startedBy: "user-a",
      });
    });
    await waitFor(() =>
      expect(destroy).toHaveBeenCalledTimes(SANDBOX_DESTROY_BATCH_CONCURRENCY),
    );
    await held().reenter();
    for (const release of inFlight) {
      release();
    }

    await expect(outcome).rejects.toBeInstanceOf(SettingsSaveSignInEndedError);
    expect(destroy).toHaveBeenCalledTimes(SANDBOX_DESTROY_BATCH_CONCURRENCY);
    expect(destroy).not.toHaveBeenCalledWith(
      `sbx_${count}`,
      expect.anything(),
      expect.anything(),
    );
    expect(storedToastTitles()).toContain("Couldn't destroy these sandboxes.");
  });
});

describe("a sandbox wake", () => {
  it("sends no verb once the same account has signed in again", async () => {
    const binding = held().binding;
    const list: { release: () => void } = { release: () => undefined };
    vi.spyOn(binding.auth, "listSandboxes").mockImplementation(
      () =>
        new Promise((resolve) => {
          list.release = () =>
            resolve({
              kind: "ok",
              response: {
                sandboxes: [
                  sandboxSummaryFixture({
                    id: "sbx_1",
                    hostId: "host-sbx_1",
                    state: "suspended",
                  }),
                ],
              },
            });
        }),
    );
    const verb = vi.spyOn(binding.auth, "runSandboxVerb").mockResolvedValue({
      kind: "ok",
      settled: true,
      state: null,
    });
    const wake: Promise<unknown> = startSandboxWake(
      newQueryClient(),
      { auth: binding.auth, directory: binding.directory },
      "host-sbx_1",
      null,
    );

    await held().reenter();
    list.release();
    await expect(wake).resolves.toBeNull();
    expect(verb).not.toHaveBeenCalled();
  });
});
