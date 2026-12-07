import { NO_SERVING_PEER_DECISION } from "@traycer-clients/shared/host-client/host-rpc-routing";
import {
  QueryClient,
  QueryClientProvider,
  onlineManager,
} from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  createTestSignIn,
  type TestSignIn,
} from "@/hooks/environment/__tests__/test-sign-in";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AutoPolicyGetResponse } from "@traycer/protocol/host/auto-mode/contracts";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { HostRuntime } from "@traycer-clients/shared/host-client/host-runtime";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { HostScope } from "@/components/settings/host-scope/use-host-scope";
import { RulesTab } from "@/components/settings/panels/permissions/rules-tab";
import { AuthService } from "@/lib/auth/auth-service";
import { HostDirectoryService } from "@/lib/host/host-directory-service";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { HostRpcRegistry } from "@/lib/host";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { profileResponse } from "@/components/settings/environment/__tests__/team-chat-auto-archive-test-support";

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  binding: null as HostRuntimeBinding<HostRpcRegistry> | null,
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => mocks.binding,
  useHostClient: () => ({
    getActiveHostId: () => POOL_HOST_ID,
    request: mocks.request,
  }),
}));
vi.mock("@/components/settings/host-scope/use-host-scope", async () => {
  const { hostScopeFixture: scope } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  const useHostScope = () =>
    scope({
      status: "following",
      hostId: "host-a",
      client: mocks.binding?.hostClient ?? null,
    });
  return { useHostScope, usePersonalHostScope: useHostScope };
});
vi.mock(
  "@/components/settings/host-scope/use-scoped-host-binding",
  async () => {
    const { scopedHostBindingFixture } =
      await import("@/components/settings/host-scope/host-scope-fixture");
    return {
      useScopedHostBinding: (scope: HostScope) => {
        const scoped = scopedHostBindingFixture(scope);
        if (
          mocks.binding === null ||
          scoped === null ||
          scope.client === null
        ) {
          return null;
        }
        return { ...mocks.binding, hostClient: scope.client, ...scoped };
      },
    };
  },
);
vi.mock("@/hooks/host/use-host-capability-probe", () => ({
  useHostCapabilityProbe: (): void => undefined,
}));
vi.mock("@/hooks/host/use-host-supports-method", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-supports-method")
  >()),
  useHostMethodSupport: (_hostId: string | null, method: string) =>
    method === "autoPolicy.get" ? true : null,
  useHostSupportsMethod: (_hostId: string | null, method: string) =>
    method === "autoPolicy.set",
}));
const STORED: AutoPolicyGetResponse = {
  body: "## Allow\n\n- Run the linter\n",
  updatedAt: "2026-09-10T00:00:00.000Z",
  source: "account",
  readState: "fresh",
};
vi.mock("@/hooks/auto-mode/use-auto-policy-query", () => ({
  useAutoPolicyQuery: () => ({
    data: STORED,
    isError: false,
    refetch: () => Promise.resolve({ isError: false }),
  }),
}));

const SAVED_TOAST = "Couldn't save the Auto mode policy.";

interface Fixture {
  readonly signIn: TestSignIn;
  readonly puts: string[];
  readonly dispose: () => void;
}

let fixture: Fixture | null = null;

async function mountFixture(route: "account" | "host"): Promise<Fixture> {
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "https://authn.traycer.invalid",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  const userOfToken = (init: RequestInit | undefined): string =>
    new Headers(init?.headers).get("Authorization") === "Bearer token-b"
      ? "user-b"
      : "user-a";
  vi.stubGlobal(
    "fetch",
    (_input: string | URL | Request, init: RequestInit | undefined) =>
      Promise.resolve(profileResponse(userOfToken(init))),
  );
  const auth = new AuthService({ runnerHost });
  await runnerHost.tokenStore.signIn(
    { token: "token-a", refreshToken: "token-a-refresh" },
    { id: "user-a", email: "user-a@example.com", name: "user-a" },
  );
  await auth.start();
  const signIn = createTestSignIn("user-a");
  vi.spyOn(auth, "environmentCloud").mockImplementation(() =>
    signIn.environmentCloud(),
  );
  const directory = new HostDirectoryService({
    runnerHost,
    remoteFetcher: () => Promise.resolve({ kind: "hosts", entries: [] }),
    onRegistryPollTick: null,
    authContextId: () => auth.currentAuthEra().identity,
    credentialGeneration: () => auth.getCredentialGeneration(),
    localHostIdSeeder: () => Promise.resolve(null),
  });
  const runtime = new HostRuntime<HostRpcRegistry>({
    runnerHost,
    onHostTokenRenewal: () => undefined,
    registry: hostRpcRegistry,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "rules-tab-sign-in-ended",
      handlers: {},
    }),
    requestContextProvider: auth.getRequestContextProvider(),
    directory,
    invalidator: createHostQueryInvalidator(new QueryClient()),
    schedulingPolicy: hostRpcSchedulingPolicy,
    authorityRegistry: null,
    requestCoordinator: null,
    selectedHostId: () => POOL_HOST_ID,
    servingDecision: () => NO_SERVING_PEER_DECISION,
    connectionRegistry: null,
    singleAttemptMessenger: null,
  });
  mocks.binding = {
    runtime,
    hostClient: runtime.hostClient,
    directory,
    auth,
    hostId: POOL_HOST_ID,
  };
  // Without the refresh method the save goes through the computer, not the account.
  if (route === "account") {
    recordNegotiatedHostManifest(POOL_HOST_ID, {
      "host.accountSettings.refresh": { major: 1, minor: 0 },
    });
  }
  const puts: string[] = [];
  vi.spyOn(runnerHost, "saveAutoPolicy").mockImplementation((bearer) => {
    puts.push(bearer);
    return Promise.resolve({ kind: "ok", updatedAt: 1 });
  });
  return {
    signIn,
    puts,
    dispose: () => {
      runtime.dispose();
      directory.dispose();
      auth.dispose();
    },
  };
}

function storedToastTitles(): unknown[] {
  return toast
    .getToasts()
    .flatMap((entry) => ("title" in entry ? [entry.title] : []));
}

/** Presses Save on the open rules tab and holds it offline. */
async function pressSaveHeld(): Promise<QueryClient> {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RulesTab
        active
        drafts={[]}
        onDraftsConsumed={() => undefined}
        snapshot={null}
        onSnapshot={() => undefined}
      />
    </QueryClientProvider>,
  );
  const input = await screen.findByTestId("auto-policy-input-allow");
  fireEvent.change(input, {
    target: { value: "- Run the linter\n- Run tests" },
  });
  const save = screen.getByTestId("auto-policy-save");
  await waitFor(() => expect(save.hasAttribute("disabled")).toBe(false));
  onlineManager.setOnline(false);
  fireEvent.click(save);
  await waitFor(() => {
    expect(queryClient.getMutationCache().getAll()[0]?.state.isPaused).toBe(
      true,
    );
  });
  return queryClient;
}

beforeEach(() => {
  toast.dismiss();
});

afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  toast.dismiss();
  useAuthStore.getState().setSignedOut();
  fixture?.dispose();
  fixture = null;
  mocks.binding = null;
  mocks.request.mockReset();
  resetNegotiatedManifests();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Auto mode policy save whose sign-in ended while held", () => {
  it("sends nothing and says it on the open page when the same account re-enters", async () => {
    fixture = await mountFixture("account");
    await pressSaveHeld();

    act(() => fixture?.signIn.reenter());
    onlineManager.setOnline(true);

    await waitFor(() => expect(storedToastTitles()).toContain(SAVED_TOAST));
    expect(fixture.puts).toEqual([]);
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("sends nothing and says nothing when another account signed in", async () => {
    fixture = await mountFixture("account");
    const queryClient = await pressSaveHeld();

    act(() => fixture?.signIn.switchTo("user-b"));
    onlineManager.setOnline(true);

    await waitFor(() =>
      expect(queryClient.getMutationCache().getAll()[0]?.state.status).toBe(
        "error",
      ),
    );
    expect(fixture.puts).toEqual([]);
    expect(storedToastTitles()).toEqual([]);
  });
});

describe("Auto mode policy save through the computer whose sign-in ended while held", () => {
  it("sends nothing and says it on the open page when the same account re-enters", async () => {
    fixture = await mountFixture("host");
    await pressSaveHeld();

    act(() => fixture?.signIn.reenter());
    onlineManager.setOnline(true);

    await waitFor(() => expect(storedToastTitles()).toContain(SAVED_TOAST));
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("sends nothing and says nothing when another account signed in", async () => {
    fixture = await mountFixture("host");
    const queryClient = await pressSaveHeld();

    act(() => fixture?.signIn.switchTo("user-b"));
    onlineManager.setOnline(true);

    await waitFor(() =>
      expect(queryClient.getMutationCache().getAll()[0]?.state.status).toBe(
        "error",
      ),
    );
    expect(mocks.request).not.toHaveBeenCalled();
    expect(storedToastTitles()).toEqual([]);
  });
});
