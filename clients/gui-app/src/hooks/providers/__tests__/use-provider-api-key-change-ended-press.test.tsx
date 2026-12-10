import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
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
import {
  providerMutationCliStateSchemaV21,
  providersSetApiKeyResponseSchema,
  type ProvidersBeginApiKeyChangeResponse,
} from "@traycer/protocol/host/provider-schemas";
import { hostV115MutationV20Fixtures } from "@traycer/protocol/host/__tests__/__fixtures__/host-v1.1.5-mutation-v20";
import { SettingsSaveSignInEndedError } from "@/lib/environment/settings-save-follow";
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
  useAuthService: () => {
    if (held.binding === null) throw new Error("no binding");
    return held.binding.auth;
  },
}));
vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => () => Promise.resolve(),
}));

import { useProvidersSetApiKey } from "@/hooks/providers/use-providers-set-api-key-mutation";

const HOST_ID = mockLocalHostEntry.hostId;
// What a legacy key set answers, were it ever sent.
const SET_STATE = providerMutationCliStateSchemaV21.parse({
  ...hostV115MutationV20Fixtures.minimalStatesByProviderId.codex,
  profiles: [],
});

interface Harness {
  readonly signIn: RealSignInBinding;
  readonly queryClient: QueryClient;
  readonly calls: (method: string) => number;
  readonly begin: PromiseWithResolvers<ProvidersBeginApiKeyChangeResponse>;
  readonly client: HostClient<HostRpcRegistry>;
}

let harness: Harness | null = null;

async function mountHarness(): Promise<Harness> {
  const signIn = await createRealSignInBinding();
  held.binding = signIn.binding;
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const begin = Promise.withResolvers<ProvidersBeginApiKeyChangeResponse>();
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "api-key-change",
    handlers: {
      "providers.beginApiKeyChange": () => begin.promise,
      "providers.setApiKey": () =>
        providersSetApiKeyResponseSchema.parse({ state: SET_STATE }),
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
    "providers.beginApiKeyChange": { major: 1, minor: 0 },
    "providers.setApiKey": { major: 2, minor: 1 },
  });
  const client = spine.createRequester(mockLocalHostEntry);
  held.client = client;
  return {
    signIn,
    queryClient,
    begin,
    client,
    calls: (method) =>
      messenger.calls.filter((call) => call.method === method).length,
  };
}

function storedToastTitles(): unknown[] {
  return toast
    .getToasts()
    .flatMap((entry) => ("title" in entry ? [entry.title] : []));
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
  held.client = null;
  useAuthStore.getState().setSignedOut();
  resetNegotiatedManifests();
  vi.unstubAllGlobals();
});

describe("a provider key change whose press's sign-in ended while its begin was held", () => {
  it("does not report a partially saved key to the next account", async () => {
    harness = await mountHarness();
    const current = harness;
    const record = Promise.withResolvers<{
      kind: "record";
      record: {
        profileId: string;
        providerId: "cursor";
        state: "live";
        signInNumber: string;
        recordRevision: string;
        personIntentNumber: string;
      };
    }>();
    const save = vi
      .spyOn(current.signIn.auth, "changeProviderKeyRecord")
      .mockReturnValue(record.promise);
    const wrapper = (props: { readonly children: ReactNode }) => (
      <QueryClientProvider client={current.queryClient}>
        {props.children}
      </QueryClientProvider>
    );
    const { result } = renderHook(
      () =>
        useProvidersSetApiKey(
          null,
          () => "sk-test-key",
          () => undefined,
        ),
      { wrapper },
    );
    act(() => result.current.mutate({ providerId: "cursor" }));
    await waitFor(() =>
      expect(current.calls("providers.beginApiKeyChange")).toBe(1),
    );
    current.begin.resolve({
      mode: "record",
      changeToken: "token",
      environmentId: "env-1",
    });
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    await current.signIn.switchTo("user-b");
    current.client.setRequestContext(
      createRequestContextFixture({ origin: "renderer", bearerToken: "tok-2" }),
    );
    record.resolve({
      kind: "record",
      record: {
        profileId: "profile-1",
        providerId: "cursor",
        state: "live",
        signInNumber: "1",
        recordRevision: "1",
        personIntentNumber: "1",
      },
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data?.keyChangeResult).toBe("unavailable");
    expect(storedToastTitles()).toEqual([]);
  });
  it.each([
    {
      name: "a legacy begin answer",
      answer: (begin: Harness["begin"]): void =>
        begin.resolve({
          mode: "legacy",
          changeToken: null,
          environmentId: null,
        }),
    },
    {
      name: "an unsupported begin",
      answer: (begin: Harness["begin"]): void =>
        begin.reject(
          new HostRpcError({
            code: "E_HOST_UNSUPPORTED",
            requestId: "api-key-change",
            method: "providers.beginApiKeyChange",
            message: "unsupported",
            fatalDetails: null,
          }),
        ),
    },
  ])("sends no legacy key set after $name, and says nothing", async (input) => {
    harness = await mountHarness();
    const current = harness;
    const wrapper = (props: { readonly children: ReactNode }) => (
      <QueryClientProvider client={current.queryClient}>
        {props.children}
      </QueryClientProvider>
    );
    const { result } = renderHook(
      () =>
        useProvidersSetApiKey(
          null,
          () => "sk-test-key",
          () => undefined,
        ),
      { wrapper },
    );

    act(() => result.current.mutate({ providerId: "cursor" }));
    await waitFor(() =>
      expect(current.calls("providers.beginApiKeyChange")).toBe(1),
    );
    await current.signIn.switchTo("user-b");
    input.answer(current.begin);

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error).toBeInstanceOf(SettingsSaveSignInEndedError);
    expect(current.calls("providers.setApiKey")).toBe(0);
    expect(storedToastTitles()).toEqual([]);
  });
});
