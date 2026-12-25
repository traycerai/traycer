import { act, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

const f = vi.hoisted(() => ({
  active: "host-a",
  scoped: vi.fn(),
  other: vi.fn(),
  transport: vi.fn(),
  toast: vi.fn(),
}));
vi.mock("@/lib/host-error-toast", () => ({ toastFromHostError: f.toast }));
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => f.active,
  useDerivedEffectiveHostId: () => f.active,
}));
vi.mock("@/lib/host", async (original) => ({
  ...(await original<typeof import("@/lib/host")>()),
  useHostBinding: () => ({
    hostId: "host-a",
    hostClient: {
      request: f.scoped,
      createRequesterForHostId: () => ({ request: f.other }),
    },
    auth: {
      environmentCloud: () => ({
        authnBaseUrl: "https://authn.example.test",
        bearer: { kind: "cloud", getBearerToken: () => "token" },
        onOriginSignIn: () => true,
        transport: f.transport,
      }),
    },
  }),
}));
import {
  beginEnvironmentCloudOperation,
  useEnvironmentCloud,
  useEnvironmentCloudMutation,
  useEnvironmentHandOver,
} from "@/hooks/environment/use-environment-cloud";
import { environmentMutationKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";

const put = {
  environmentId: "env-1",
  kind: "variable" as const,
  key: "KEY",
  os: null,
  value: { value: "v" },
  revision: null,
  from: null,
};
function useOperation() {
  const source = useEnvironmentCloud();
  const handOver = useEnvironmentHandOver();
  return () => beginEnvironmentCloudOperation(source, handOver);
}
function wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={new QueryClient()}>
      {children}
    </QueryClientProvider>
  );
}
beforeEach(() => {
  f.active = "host-a";
  f.toast.mockReset();
  f.scoped.mockReset().mockResolvedValue({ applied: true });
  f.other.mockReset().mockResolvedValue({ applied: true });
  f.transport.mockReset().mockResolvedValue({ status: 204, text: "" });
  useAuthStore.setState({ status: "signed-in" });
});
afterEach(() => useAuthStore.setState({ status: "signed-out" }));
describe("environment hand-over", () => {
  it.each(["host-a", "host-b"])(
    "sends to scoped and active hosts: %s",
    async (active) => {
      f.active = active;
      const { result } = renderHook(() => useOperation(), {
        wrapper,
      });
      const answer = await result.current()(
        "environment.configuration.items.put",
        put,
      );
      expect(answer).toEqual({
        outcome: "saved",
        revision: null,
        refusedAt: null,
        movedTo: null,
      });
      expect(f.scoped).toHaveBeenCalledExactlyOnceWith("environment.readNow", {
        environmentId: "env-1",
      });
      expect(f.other).toHaveBeenCalledTimes(active === "host-a" ? 0 : 1);
    },
  );
  it.each(["reject", "not applied"])("keeps the write on %s", async (mode) => {
    if (mode === "reject") f.scoped.mockRejectedValue(new Error("offline"));
    else f.scoped.mockResolvedValue({ applied: false });
    const { result } = renderHook(() => useOperation(), {
      wrapper,
    });
    expect(
      await result.current()("environment.configuration.items.put", put),
    ).toEqual({
      outcome: "saved",
      revision: null,
      refusedAt: null,
      movedTo: null,
    });
    expect(f.toast).not.toHaveBeenCalled();
  });
  it("does not hand over a read", async () => {
    f.transport.mockResolvedValue({ status: 200, text: '{"revision":"3"}' });
    const { result } = renderHook(() => useOperation(), {
      wrapper,
    });
    expect(
      await result.current()("environment.configuration.revision", {
        environmentId: "env-1",
      }),
    ).toEqual({ revision: "3" });
    expect(f.scoped).not.toHaveBeenCalled();
  });
  it("hands over a refused write and preserves its answer", async () => {
    f.transport.mockResolvedValue({ status: 403, text: "{}" });
    const { result } = renderHook(() => useOperation(), {
      wrapper,
    });
    expect(
      await result.current()("environment.configuration.items.put", put),
    ).toEqual({ outcome: "forbidden", refusedAt: null, movedTo: null });
    expect(f.scoped).toHaveBeenCalledExactlyOnceWith("environment.readNow", {
      environmentId: "env-1",
    });
  });
  it("does not hand over when authn throws", async () => {
    f.transport.mockRejectedValue(new Error("offline"));
    const { result } = renderHook(() => useOperation(), {
      wrapper,
    });
    await expect(
      result.current()("environment.configuration.items.put", put),
    ).rejects.toBeDefined();
    expect(f.scoped).not.toHaveBeenCalled();
  });
  it.each(["host-a", "host-b"])(
    "settles the write while the answers are still out: %s",
    async (active) => {
      f.active = active;
      const unanswered = () => new Promise(() => undefined);
      f.scoped.mockImplementation(unanswered);
      f.other.mockImplementation(unanswered);
      const { result } = renderHook(() => useOperation(), {
        wrapper,
      });

      expect(
        await result.current()("environment.configuration.items.put", put),
      ).toEqual({
        outcome: "saved",
        revision: null,
        refusedAt: null,
        movedTo: null,
      });

      expect(f.scoped).toHaveBeenCalledOnce();
    },
  );
  it("settles a page's item save while the answer is still out", async () => {
    f.scoped.mockImplementation(() => new Promise(() => undefined));
    const queries = new QueryClient();
    const { result } = renderHook(
      () =>
        useEnvironmentCloudMutation({
          method: "environment.configuration.items.put",
          mutationKey: environmentMutationKeys.configurationItemsPut(),
          errorMessage: null,
          invalidateMethods: [],
        }),
      {
        wrapper: ({ children }) => (
          <QueryClientProvider client={queries}>{children}</QueryClientProvider>
        ),
      },
    );

    await act(async () => {
      await result.current.mutateAsync(put);
    });

    expect(f.scoped).toHaveBeenCalledExactlyOnceWith("environment.readNow", {
      environmentId: "env-1",
    });
  });
});
