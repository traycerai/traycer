import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { markRequestNotSent } from "@traycer/protocol/host-transport/remote/rpc-types";
import {
  SettingsSaveSignInEndedError,
  type PendingSettingsSave,
} from "@/lib/environment/settings-save-follow";
import { hostWriteFailureOutcome } from "@/lib/host/host-write-outcome";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";

const held = vi.hoisted(
  (): {
    binding: RealSignInBinding["binding"] | null;
    prepare: ((method: string) => Promise<unknown>) | null;
  } => ({ binding: null, prepare: null }),
);
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () => held.binding,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => held.binding,
}));
vi.mock("@/hooks/environment/use-settings-save", () => {
  const prepare = () => (save: { readonly method: string }) =>
    held.prepare?.(save.method);
  return { useSettingsSave: prepare, useKeptSettingsSave: prepare };
});

import type { ShellConfigController } from "@/components/settings/panels/shell/shell-config-controller";
import { useRpcShellConfigController } from "@/components/settings/panels/shell/use-rpc-shell-config-controller";

const HOST_ID = mockLocalHostEntry.hostId;
const FALLBACK_TOAST = "Couldn't rename the variable";
const NOTHING_TO_FOLLOW: PendingSettingsSave = { kind: "send" };

interface Harness {
  readonly signIn: RealSignInBinding;
  readonly queryClient: QueryClient;
  readonly calls: (method: string) => number;
  readonly setReply: PromiseWithResolvers<{
    key: string;
    value: string | null;
  }>;
}

let harness: Harness | null = null;

async function mountHarness(): Promise<Harness> {
  const signIn = await createRealSignInBinding();
  held.binding = signIn.binding;
  held.prepare = () => Promise.resolve(NOTHING_TO_FOLLOW);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const setReply = Promise.withResolvers<{
    key: string;
    value: string | null;
  }>();
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "env-rename",
    handlers: {
      "config.env.set": () => setReply.promise,
      "config.env.delete": (request) => ({ key: request.key, deleted: true }),
    },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) => (hostId === HOST_ID ? mockLocalHostEntry : null),
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  const requester: HostClient<HostRpcRegistry> =
    spine.createRequester(mockLocalHostEntry);
  held.binding = { ...signIn.binding, hostClient: requester };
  return {
    signIn,
    queryClient,
    setReply,
    calls: (method) =>
      messenger.calls.filter((call) => call.method === method).length,
  };
}

function renderController(current: Harness) {
  return renderHook(
    () =>
      useRpcShellConfigController({ enabled: false, pickProgramFile: null }),
    {
      wrapper: (props: { readonly children: ReactNode }) => (
        <QueryClientProvider client={current.queryClient}>
          {props.children}
        </QueryClientProvider>
      ),
    },
  );
}

function rename(controller: { readonly current: ShellConfigController }): void {
  act(() =>
    controller.current.renameEnv(
      { oldKey: "OLD", newKey: "NEW", value: "v" },
      { onSuccess: () => undefined, onError: () => undefined },
    ),
  );
}

function storedToastTitles(): unknown[] {
  return toast
    .getToasts()
    .flatMap((entry) => ("title" in entry ? [entry.title] : []));
}

function renameMutation(current: Harness) {
  return current.queryClient.getMutationCache().getAll()[0];
}

function endedFailure(current: Harness): HostRpcError {
  const error = renameMutation(current).state.error;
  expect(error).toBeInstanceOf(SettingsSaveSignInEndedError);
  if (!(error instanceof HostRpcError)) throw new Error("not a host error");
  return error;
}

beforeEach(() => {
  toast.dismiss();
});

afterEach(() => {
  cleanup();
  toast.dismiss();
  harness?.signIn.dispose();
  harness = null;
  held.binding = null;
  held.prepare = null;
  useAuthStore.getState().setSignedOut();
  vi.unstubAllGlobals();
});

describe("an environment variable rename whose press's sign-in ended", () => {
  it.each([
    {
      name: "says nothing to another account",
      end: (current: Harness) => current.signIn.switchTo("user-b"),
      toasts: [] as unknown[],
    },
    {
      name: "says its fallback to the same account",
      end: (current: Harness) => current.signIn.reenter(),
      toasts: [FALLBACK_TOAST],
    },
  ])(
    "sends no delete once the sign-in ended while the set's reply was held, fails as possibly reached, and $name",
    async ({ end, toasts }) => {
      harness = await mountHarness();
      const current = harness;
      const { result } = renderController(current);

      rename(result);
      await waitFor(() => expect(current.calls("config.env.set")).toBe(1));
      await end(current);
      current.setReply.resolve({ key: "NEW", value: "v" });

      await waitFor(() =>
        expect(renameMutation(current).state.status).toBe("error"),
      );
      expect(current.calls("config.env.delete")).toBe(0);
      expect(hostWriteFailureOutcome(endedFailure(current), HOST_ID)).toBe(
        "unknown",
      );
      expect(storedToastTitles()).toEqual(toasts);
    },
  );

  it("sends nothing and fails as never sent once the sign-in ended before the set", async () => {
    harness = await mountHarness();
    const current = harness;
    const prepared = Promise.withResolvers<PendingSettingsSave>();
    held.prepare = () => prepared.promise;
    const { result } = renderController(current);

    rename(result);
    await waitFor(() =>
      expect(renameMutation(current).state.status).toBe("pending"),
    );
    await current.signIn.switchTo("user-b");
    prepared.resolve(NOTHING_TO_FOLLOW);

    await waitFor(() =>
      expect(renameMutation(current).state.status).toBe("error"),
    );
    expect(current.calls("config.env.set")).toBe(0);
    expect(current.calls("config.env.delete")).toBe(0);
    expect(hostWriteFailureOutcome(endedFailure(current), HOST_ID)).toBe(
      "not-sent",
    );
  });

  it("fails as possibly reached when the delete's own prepare refuses on the ended sign-in", async () => {
    harness = await mountHarness();
    const current = harness;
    held.prepare = (method) =>
      Promise.resolve(
        method === "config.env.delete"
          ? {
              kind: "refused",
              error: markRequestNotSent(
                new SettingsSaveSignInEndedError(
                  method,
                  { shows: () => true, hold: () => undefined },
                  null,
                  null,
                ),
              ),
            }
          : NOTHING_TO_FOLLOW,
      );
    const { result } = renderController(current);

    rename(result);
    await waitFor(() => expect(current.calls("config.env.set")).toBe(1));
    await current.signIn.reenter();
    current.setReply.resolve({ key: "NEW", value: "v" });

    await waitFor(() =>
      expect(renameMutation(current).state.status).toBe("error"),
    );
    expect(current.calls("config.env.delete")).toBe(0);
    expect(hostWriteFailureOutcome(endedFailure(current), HOST_ID)).toBe(
      "unknown",
    );
  });

  it("still sends the delete after a token rotation of the same sign-in", async () => {
    harness = await mountHarness();
    const current = harness;
    const profileFetch = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      (input: string | URL, init: RequestInit | undefined) =>
        String(input).endsWith("/api/v3/auth/refresh")
          ? Promise.resolve(
              Response.json({
                token: "rotated-a",
                refreshToken: "rotated-a-refresh",
              }),
            )
          : profileFetch(input, init),
    );
    const { result } = renderController(current);

    rename(result);
    await waitFor(() => expect(current.calls("config.env.set")).toBe(1));
    const rotation = await current.signIn.runnerHost.tokenStore.rotate({
      token: "token-a",
      userId: "user-a",
    });
    expect(rotation.outcome).toBe("applied");
    current.setReply.resolve({ key: "NEW", value: "v" });

    await waitFor(() => expect(current.calls("config.env.delete")).toBe(1));
  });
});
