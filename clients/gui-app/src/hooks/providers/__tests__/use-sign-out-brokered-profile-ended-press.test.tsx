import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { EnvironmentCloudError } from "@traycer-clients/shared/environment/environment-cloud";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";
import {
  useSignOutBrokeredProfile,
  type BrokeredProfileConnection,
} from "@/hooks/providers/use-sign-out-brokered-profile-mutation";

interface Held<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
}

function held<T>(): Held<T> {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const bound = vi.hoisted(
  (): {
    binding: RealSignInBinding["binding"] | null;
    client: unknown;
    unlink: { current: Promise<{ outcome: "unlinked" }> | null };
    read: { gate: Promise<void> | null; entered: boolean };
  } => ({
    binding: null,
    client: null,
    unlink: { current: null },
    read: { gate: null, entered: false },
  }),
);
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () => bound.binding,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => bound.client,
}));
// The cloud calls the sign-out sends, scripted. A call made on an ended
// sign-in fails as the real transport's does (see `environment-cloud.ts`).
vi.mock(
  "@traycer-clients/shared/environment/configuration-settings",
  async (importOriginal) => {
    const onSignIn = (cloud: EnvironmentCloud): void => {
      if (!cloud.onOriginSignIn())
        throw new EnvironmentCloudError("no_response", "The sign-in changed.");
    };
    return {
      ...(await importOriginal<
        typeof import("@traycer-clients/shared/environment/configuration-settings")
      >()),
      readManagedProfileBinding: async (cloud: EnvironmentCloud) => {
        onSignIn(cloud);
        bound.read.entered = true;
        await bound.read.gate;
        return Promise.resolve({
          entryProfileId: "entry-1",
          bindingVersion: 1,
          spendScopeKey: null,
        });
      },
      readHarnessConnectionKind: () => Promise.resolve("oauth"),
      unlinkConfigurationPlanForHost: (cloud: EnvironmentCloud) => {
        onSignIn(cloud);
        return bound.unlink.current;
      },
    };
  },
);

const HOST_ID = mockRemoteHostEntry.hostId;
const CONNECTION: BrokeredProfileConnection = {
  profileId: "profile-1",
  environmentId: "env-1",
  environmentProfileId: "entry-1",
  providerId: "claude-code",
  credentialIdentity: {
    kind: "accountless",
    provenance: "test",
    reason: "the profile has no account",
  },
};

let signIn: RealSignInBinding | null = null;
let signOutRequests = 0;

function mountClient(): void {
  const queryClient = new QueryClient();
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "sign-out",
    handlers: {
      "environment.host.read": () =>
        ({
          sharingGeneration: 1,
          environment: { environmentId: CONNECTION.environmentId },
        }) as never,
      "providers.signOutProfile": () => {
        signOutRequests += 1;
        return {} as never;
      },
    },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) => (hostId === HOST_ID ? mockRemoteHostEntry : null),
    messenger,
    schedulingPolicy: hostRpcSchedulingPolicy,
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  recordNegotiatedHostManifest(HOST_ID, {
    "environment.host.read": { major: 1, minor: 0 },
    "providers.signOutProfile": { major: 1, minor: 0 },
  });
  bound.client = spine.createRequester(mockRemoteHostEntry);
}

function storedToastTitles(): unknown[] {
  return toast
    .getToasts()
    .flatMap((entry) => ("title" in entry ? [entry.title] : []));
}

async function press(): Promise<{
  readonly queryClient: QueryClient;
  readonly mutate: () => void;
}> {
  signIn = await createRealSignInBinding();
  bound.binding = signIn.binding;
  mountClient();
  const queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
  const { result } = renderHook(() => useSignOutBrokeredProfile(), {
    wrapper: (props: { readonly children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>
        {props.children}
      </QueryClientProvider>
    ),
  });
  return {
    queryClient,
    mutate: () => act(() => result.current.mutate(CONNECTION)),
  };
}

const status = (queryClient: QueryClient): string | undefined =>
  queryClient.getMutationCache().getAll()[0]?.state.status;

beforeEach(() => {
  toast.dismiss();
  signOutRequests = 0;
  bound.unlink.current = null;
  bound.read.gate = null;
  bound.read.entered = false;
});

afterEach(() => {
  cleanup();
  toast.dismiss();
  signIn?.dispose();
  signIn = null;
  bound.binding = null;
  bound.client = null;
  useAuthStore.getState().setSignedOut();
  resetNegotiatedManifests();
  vi.unstubAllGlobals();
});

describe("a brokered profile's Sign out whose sign-in ended", () => {
  it("sends no host sign-out and succeeds when it ended while the unlink's reply was held and the unlink landed", async () => {
    const unlink = held<{ outcome: "unlinked" }>();
    const { queryClient, mutate } = await press();
    bound.unlink.current = unlink.promise;
    mutate();
    await waitFor(() => expect(bound.unlink.current).not.toBeNull());
    await signIn?.switchTo("user-b");
    unlink.resolve({ outcome: "unlinked" });

    await waitFor(() => expect(status(queryClient)).toBe("success"));
    expect(signOutRequests).toBe(0);
    expect(storedToastTitles()).toEqual([]);
  });

  it.each([
    {
      name: "fails as an ended press, told to the account that pressed",
      end: (held: RealSignInBinding) => held.reenter(),
      toasts: ["Couldn't sign out."],
    },
    {
      name: "fails as an ended press, told nothing to the next account",
      end: (held: RealSignInBinding) => held.switchTo("user-b"),
      toasts: [] as unknown[],
    },
  ])("$name, when it ended before the unlink", async ({ end, toasts }) => {
    const readGate = held<undefined>();
    const { queryClient, mutate } = await press();
    bound.read.gate = readGate.promise.then(() => undefined);
    bound.unlink.current = Promise.resolve({ outcome: "unlinked" });
    mutate();
    await waitFor(() => expect(bound.read.entered).toBe(true));
    if (signIn === null) throw new Error("not mounted");
    await end(signIn);
    readGate.resolve(undefined);

    await waitFor(() => expect(status(queryClient)).toBe("error"));
    expect(signOutRequests).toBe(0);
    expect(storedToastTitles()).toEqual(toasts);
  });
});
