import {
  QueryClient,
  QueryClientProvider,
  onlineManager,
} from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { EnvironmentHostReadResponseV11 } from "@traycer/protocol/host/environment/contracts";
import type { ProvidersNativeMutateResponseV15 } from "@traycer/protocol/host/provider-schemas";
import { wasRequestNotSent } from "@traycer/protocol/host-transport/remote/rpc-types";
import { SettingsSaveSignInEndedError } from "@/lib/environment/settings-save-follow";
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
    client: unknown;
  } => ({ binding: null, client: null }),
);
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () => held.binding,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => held.client,
}));

import { useProvidersPromoteToPersonal } from "@/hooks/providers/use-providers-promote-to-personal-mutation";

const HOST_ID = mockLocalHostEntry.hostId;
const FALLBACK_TOAST = "Couldn't add it to Acme.";
const OPERATION_ID = "00000000-0000-4000-8000-000000000001";
const PROMOTED: ProvidersNativeMutateResponseV15 = {
  result: { ok: true, kind: "mcp", servers: [] },
};

const BINDING: EnvironmentHostReadResponseV11 = {
  hostId: HOST_ID,
  environment: {
    environmentId: "env-a",
    ownerKind: "organization",
    ownerId: "team-a",
    roomId: "room-a",
    label: "Acme",
  },
  explicit: true,
  enrolledByUserId: "u-1",
  canUnbind: false,
  sharingGeneration: 7,
};

interface Harness {
  readonly signIn: RealSignInBinding;
  readonly queryClient: QueryClient;
  readonly calls: (method: string) => number;
  /** The authn requests that went out for the environment, with the HTTP method. */
  readonly authn: string[];
  readonly hostRead: PromiseWithResolvers<EnvironmentHostReadResponseV11>;
  /** Runs inside the host's own answer to the upload. */
  readonly upload: { run: () => Promise<ProvidersNativeMutateResponseV15> };
}

let harness: Harness | null = null;

async function mountHarness(): Promise<Harness> {
  const signIn = await createRealSignInBinding();
  held.binding = signIn.binding;
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const authn: string[] = [];
  const profileFetch = globalThis.fetch;
  vi.stubGlobal(
    "fetch",
    (input: string | URL, init: RequestInit | undefined) => {
      if (!String(input).includes("/environments/"))
        return profileFetch(input, init);
      const method = init?.method ?? "GET";
      authn.push(method);
      return Promise.resolve(
        method === "POST"
          ? Response.json({ operationId: OPERATION_ID, endsAt: 2_000_000_000 })
          : Response.json({ state: "consumed", mcpServerId: "server-1" }),
      );
    },
  );
  const hostRead = Promise.withResolvers<EnvironmentHostReadResponseV11>();
  const upload: { run: () => Promise<ProvidersNativeMutateResponseV15> } = {
    run: () => Promise.resolve(PROMOTED),
  };
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "promote",
    handlers: {
      "environment.host.read": () => hostRead.promise,
      "providers.nativeMutate": () => upload.run(),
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
  recordNegotiatedHostManifest(HOST_ID, {
    "environment.host.read": { major: 1, minor: 1 },
    "providers.nativeMutate": { major: 1, minor: 5 },
  });
  held.client = spine.createRequester(mockLocalHostEntry);
  return {
    signIn,
    queryClient,
    authn,
    hostRead,
    upload,
    calls: (method) =>
      messenger.calls.filter((call) => call.method === method).length,
  };
}

function wrapperFor(current: Harness) {
  return (props: { readonly children: ReactNode }) => (
    <QueryClientProvider client={current.queryClient}>
      {props.children}
    </QueryClientProvider>
  );
}

function renderPromote(current: Harness) {
  return renderHook(() => useProvidersPromoteToPersonal("Acme"), {
    wrapper: wrapperFor(current),
  });
}

function input(entryKind: "mcp" | "skills") {
  return {
    providerId: "claude-code" as const,
    entryKind,
    scope: "global" as const,
    workspaceRoot: null,
    name: "scratch",
    expectedEnvironmentId: "env-a",
  };
}

function storedToastTitles(): unknown[] {
  return toast
    .getToasts()
    .flatMap((entry) => ("title" in entry ? [entry.title] : []));
}

function mutationStatus(current: Harness): string | undefined {
  return current.queryClient.getMutationCache().getAll()[0]?.state.status;
}

function endedFailure(error: unknown): HostRpcError {
  expect(error).toBeInstanceOf(SettingsSaveSignInEndedError);
  if (!(error instanceof HostRpcError)) throw new Error("not a host error");
  return error;
}

beforeEach(() => {
  toast.dismiss();
});

afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  toast.dismiss();
  harness?.signIn.dispose();
  harness = null;
  held.binding = null;
  held.client = null;
  useAuthStore.getState().setSignedOut();
  resetNegotiatedManifests();
  vi.unstubAllGlobals();
});

describe("a promote to Personal whose press's sign-in ended", () => {
  it("sends no upload for a skill once the sign-in ended before the dispatch, and fails as never sent", async () => {
    harness = await mountHarness();
    const current = harness;
    const { result } = renderPromote(current);
    onlineManager.setOnline(false);

    act(() => result.current.mutate(input("skills")));
    await waitFor(() =>
      expect(
        current.queryClient.getMutationCache().getAll()[0]?.state.isPaused,
      ).toBe(true),
    );
    await current.signIn.switchTo("user-b");
    onlineManager.setOnline(true);

    await waitFor(() => expect(mutationStatus(current)).toBe("error"));
    const error = endedFailure(result.current.error);
    expect(wasRequestNotSent(error)).toBe(true);
    expect(hostWriteFailureOutcome(error, HOST_ID)).toBe("not-sent");
    expect(storedToastTitles()).toEqual([]);
  });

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
    "records no intent and uploads nothing once the sign-in ended while the host read was held, and $name",
    async ({ end, toasts }) => {
      harness = await mountHarness();
      const current = harness;
      const { result } = renderPromote(current);

      act(() => result.current.mutate(input("mcp")));
      await waitFor(() =>
        expect(current.calls("environment.host.read")).toBe(1),
      );
      await end(current);
      current.hostRead.resolve(BINDING);

      await waitFor(() => expect(mutationStatus(current)).toBe("error"));
      expect(current.authn).toEqual([]);
      expect(current.calls("providers.nativeMutate")).toBe(0);
      // Only a read left before the sign-in ended, so nothing of the press was sent.
      expect(
        hostWriteFailureOutcome(endedFailure(result.current.error), HOST_ID),
      ).toBe("not-sent");
      expect(storedToastTitles()).toEqual(toasts);
    },
  );

  it("fails as the ended press, not as a refusal, when the sign-in ended after the upload answered", async () => {
    harness = await mountHarness();
    const current = harness;
    current.upload.run = async () => {
      await current.signIn.switchTo("user-b");
      return PROMOTED;
    };
    current.hostRead.resolve(BINDING);
    const { result } = renderPromote(current);

    act(() => result.current.mutate(input("mcp")));

    await waitFor(() => expect(mutationStatus(current)).toBe("error"));
    expect(current.calls("providers.nativeMutate")).toBe(1);
    expect(current.authn).toEqual(["POST"]);
    const error = endedFailure(result.current.error);
    expect(hostWriteFailureOutcome(error, HOST_ID)).toBe("unknown");
  });

  it("still sends the upload after a token rotation of the same sign-in", async () => {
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
    const { result } = renderPromote(current);

    act(() => result.current.mutate(input("mcp")));
    await waitFor(() => expect(current.calls("environment.host.read")).toBe(1));
    const rotation = await current.signIn.runnerHost.tokenStore.rotate({
      token: "token-a",
      userId: "user-a",
    });
    expect(rotation.outcome).toBe("applied");
    current.hostRead.resolve(BINDING);

    await waitFor(() =>
      expect(current.calls("providers.nativeMutate")).toBe(1),
    );
  });
});
