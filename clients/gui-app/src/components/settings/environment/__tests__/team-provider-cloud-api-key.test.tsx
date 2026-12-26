import "../../../../../__tests__/test-browser-apis";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
  type Queries,
  type RenderResult,
  renderHook,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { manualRedirectFetch } from "../../../../../../mobile/src/manual-redirect-fetch";
import type {
  NativeAnswer,
  NativeRequest,
  NativeRequester,
} from "../../../../../../mobile/src/native-environment-transport";
import {
  isProviderKeyProviderId,
  type ProviderKeyProviderId,
} from "@traycer-clients/shared/host-client/provider-api-key-change";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import {
  ConfigurationSourceContext,
  type ConfigurationSource,
} from "@/components/settings/environment/configuration-source";
import { EnvironmentProviderSource } from "@/components/settings/environment/environment-provider-source";
import { cloudProviderKeyKeys } from "@/lib/query-keys/cloud-provider-key-keys";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";
import {
  configurationItem,
  personalPoolSource,
  poolSource,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import type { AuthnSecretRow } from "@traycer-clients/shared/environment/authn-environment-schemas";
import { useConfigurationRevision } from "@/hooks/environment/use-configuration-revision";
import { useHostProviderExistingAuth } from "@/components/settings/hosts/tabs/host-provider-standing";
import { ORDERED_PROVIDERS } from "@/lib/provider-ordering";
import {
  authnSecretRowFixture,
  AUTHN_BASE,
  createOwnEnvironmentAuthRuntime,
  DIRECTORY_URL,
  installOwnEnvironmentTransport,
  jsonResponse,
  signInOwnEnvironment,
  signInOwnEnvironmentAs,
  type OwnEnvironmentAuthRuntime,
  type OwnEnvironmentTransport,
  type OwnEnvironmentTransportRequest,
} from "@/hooks/environment/__tests__/own-environment-authn-test-support";
import { HostRuntimeContext } from "@/lib/host/runtime";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { RunnerHostProvider } from "@/providers/runner-host-provider";

const PERSONAL_ENVIRONMENT = "env-personal";
const SECOND_PERSONAL_ENVIRONMENT = "env-personal-user-2";
const TEAM_ENVIRONMENT = "env-team";
const TEST_KEY = "cursor-private-test-key";
type PoolConfigurationSource = Extract<
  ConfigurationSource,
  { readonly kind: "pool" }
>;

interface ProviderKeyWireRow {
  readonly profileId: string;
  readonly providerId: ProviderKeyProviderId;
  readonly state: "live" | "removed";
  readonly signInNumber: string;
  readonly recordRevision: string;
  readonly personIntentNumber: string;
  readonly removedAt: number | null;
}

interface TransportFixtureState {
  readonly keysByEnvironment: Map<string, readonly ProviderKeyWireRow[]>;
  readonly itemsByEnvironment: Map<string, readonly unknown[]>;
  readonly connectionsByEnvironment: Map<string, readonly unknown[]>;
  readonly disabledProfileRecords: Set<string>;
  /** Environments whose key records wait for `heldProfileReads`. */
  readonly heldProfileRecords: Set<string>;
  /** Answers each held read, oldest first, with the keys held when it began. */
  readonly heldProfileReads: (() => void)[];
  readonly failedProfileRecords: Set<string>;
  readonly profileReads: OwnEnvironmentTransportRequest[];
  readonly writes: OwnEnvironmentTransportRequest[];
  holdNextSet: boolean;
  /** Saves the next key and loses the answer. */
  loseNextSet: boolean;
  releasePendingSet: (() => void) | null;
  secretRows: readonly AuthnSecretRow[];
  revision: number;
}

interface ProviderPageHarness {
  readonly runtime: OwnEnvironmentAuthRuntime;
  readonly binding: OwnEnvironmentAuthRuntime["binding"];
  readonly queryClient: QueryClient;
  readonly transport: OwnEnvironmentTransport;
  readonly state: TransportFixtureState;
  readonly source: { current: ConfigurationSource };
  readonly wrapper: (props: { readonly children?: ReactNode }) => ReactNode;
  dispose: () => void;
}

let activeHarness: ProviderPageHarness | null = null;

function keyWireRow(
  environmentId: string,
  providerId: ProviderKeyProviderId,
  state: ProviderKeyWireRow["state"],
  revision: number,
): ProviderKeyWireRow {
  return {
    profileId: "profile-" + environmentId + "-" + providerId,
    providerId,
    state,
    signInNumber: "1",
    recordRevision: String(revision),
    personIntentNumber: "1",
    removedAt: state === "removed" ? revision : null,
  };
}

function keyWriteResponse(row: ProviderKeyWireRow): object {
  return {
    profileId: row.profileId,
    providerId: row.providerId,
    state: row.state,
    signInNumber: row.signInNumber,
    recordRevision: row.recordRevision,
    personIntentNumber: row.personIntentNumber,
  };
}

function profileRecordsResponse(rows: readonly ProviderKeyWireRow[]): object {
  return {
    enabled: true,
    environmentRevision: "0",
    records: [],
    removed: [],
    aliases: [],
    providerKeys: rows,
  };
}

function authenticatedUserFor(userId: string): AuthenticatedUser {
  const user = createAuthenticatedUserFixture(undefined);
  return {
    ...user,
    user: { ...user.user, id: userId },
    userSubscription: { ...user.userSubscription, userID: userId },
  };
}

function noHostSource(environmentId: string): PoolConfigurationSource {
  const source = personalPoolSource();
  if (source.kind !== "pool") {
    throw new Error("Personal settings require a pool source");
  }
  return {
    ...source,
    environmentId,
    transportReadOnly: false,
  };
}

function teamSource(
  environmentId: string,
  role: "admin" | "editor" | "viewer" | null,
): PoolConfigurationSource {
  const source = poolSource(role ?? "viewer");
  if (source.kind !== "pool") {
    throw new Error("Team settings require a pool source");
  }
  return {
    ...source,
    environmentId,
    effectiveRole: role,
  };
}

function routeRequest(
  request: OwnEnvironmentTransportRequest,
  state: TransportFixtureState,
): Response | Promise<Response> | undefined {
  return (
    authValidationRequest(request) ??
    registeredHostsRequest(request) ??
    environmentRequest(request, state)
  );
}

function registeredHostsRequest(
  request: OwnEnvironmentTransportRequest,
): Response | undefined {
  if (
    request.url.origin === "https://server.test.invalid" &&
    request.url.pathname === "/api/sandboxes" &&
    request.method === "GET"
  ) {
    return jsonResponse(200, { sandboxes: [] });
  }
  if (
    request.url.origin !== AUTHN_BASE ||
    request.url.pathname !== "/api/v3/hosts" ||
    request.url.search !== "?include=sandboxState%2Cowner%2CpqKey" ||
    request.method !== "GET"
  ) {
    return undefined;
  }
  return jsonResponse(200, { hosts: [] });
}

function authValidationRequest(
  request: OwnEnvironmentTransportRequest,
): Response | undefined {
  if (
    request.url.origin === AUTHN_BASE &&
    request.url.pathname === "/api/v3/user/negotiated"
  ) {
    const userId =
      request.headers.get("authorization") === "Bearer user-2-token"
        ? "user-2"
        : "user-1";
    const response = jsonResponse(200, authenticatedUserFor(userId));
    response.headers.set("x-traycer-user-record-version", "3.0");
    return response;
  }
  return undefined;
}

function environmentRequest(
  request: OwnEnvironmentTransportRequest,
  state: TransportFixtureState,
): Response | Promise<Response> | undefined {
  if (request.url.toString() === DIRECTORY_URL) {
    return jsonResponse(200, { environments: [] });
  }

  const match = /^\/api\/v3\/environments\/([^/]+)\/(.+)$/u.exec(
    request.url.pathname,
  );
  const environmentId = match?.[1];
  const route = match?.[2];
  if (environmentId === undefined || route === undefined) return undefined;

  return (
    profileRecordsRequest(request, environmentId, route, state) ??
    providerKeyWriteRequest(request, environmentId, route, state) ??
    environmentReadRequest(request, environmentId, route, state)
  );
}

function profileRecordsRequest(
  request: OwnEnvironmentTransportRequest,
  environmentId: string,
  route: string,
  state: TransportFixtureState,
): Response | Promise<Response> | undefined {
  if (route !== "profile-records" || request.method !== "GET") return undefined;
  state.profileReads.push(request);
  if (state.heldProfileRecords.has(environmentId)) {
    const keys = state.keysByEnvironment.get(environmentId) ?? [];
    const held = Promise.withResolvers<Response>();
    state.heldProfileReads.push(() =>
      held.resolve(jsonResponse(200, profileRecordsResponse(keys))),
    );
    return held.promise;
  }
  if (state.failedProfileRecords.has(environmentId)) {
    return jsonResponse(503, {});
  }
  if (state.disabledProfileRecords.has(environmentId)) {
    return jsonResponse(200, { enabled: false });
  }
  return jsonResponse(
    200,
    profileRecordsResponse(state.keysByEnvironment.get(environmentId) ?? []),
  );
}

function providerKeyWriteRequest(
  request: OwnEnvironmentTransportRequest,
  environmentId: string,
  route: string,
  state: TransportFixtureState,
): Response | Promise<Response> | undefined {
  if (
    !route.startsWith("provider-keys/") ||
    (request.method !== "PUT" && request.method !== "DELETE")
  ) {
    return undefined;
  }
  state.writes.push(request);
  const providerId = route.slice("provider-keys/".length);
  if (!isProviderKeyProviderId(providerId)) return jsonResponse(404, {});
  const revision = state.writes.length;
  const next = keyWireRow(
    environmentId,
    providerId,
    request.method === "PUT" ? "live" : "removed",
    revision,
  );
  if (request.method === "PUT" && state.holdNextSet) {
    state.holdNextSet = false;
    const pending = Promise.withResolvers<Response>();
    state.releasePendingSet = () => {
      state.keysByEnvironment.set(environmentId, [next]);
      pending.resolve(jsonResponse(200, keyWriteResponse(next)));
      state.releasePendingSet = null;
    };
    return pending.promise;
  }
  state.keysByEnvironment.set(environmentId, [next]);
  if (request.method === "PUT" && state.loseNextSet) {
    state.loseNextSet = false;
    return Promise.reject(new TypeError("connection lost"));
  }
  return jsonResponse(200, keyWriteResponse(next));
}

function environmentReadRequest(
  request: OwnEnvironmentTransportRequest,
  environmentId: string,
  route: string,
  state: TransportFixtureState,
): Response | undefined {
  if (request.method !== "GET") return undefined;
  if (route === "hosts") return jsonResponse(200, { hosts: [] });
  if (route === "host-overrides/summary") {
    return jsonResponse(200, { hosts: [] });
  }
  if (route === "items") {
    return jsonResponse(200, {
      items: state.itemsByEnvironment.get(environmentId) ?? [],
    });
  }
  if (route === "revision") {
    return jsonResponse(200, { revision: String(state.revision) });
  }
  if (route === "secrets/harness-connections") {
    return jsonResponse(200, {
      connections: state.connectionsByEnvironment.get(environmentId) ?? [],
    });
  }
  if (route === "secrets") {
    return jsonResponse(200, {
      secrets: state.secretRows,
      removed: [],
    });
  }
  return undefined;
}

function createHarness(source: ConfigurationSource): ProviderPageHarness {
  useAuthStore.setState({ status: "signed-out" });
  useSelectionAuthorityStore.getState().reset();

  const runtime = createOwnEnvironmentAuthRuntime();
  const binding = { ...runtime.binding, hostId: null };
  const queryClient = new QueryClient({
    defaultOptions: {
      // As the app's own client: a service in a key counts as that instance,
      // not as its fields, which change while it reads.
      queries: { queryKeyHashFn: hashAppQueryKey, retry: false, gcTime: 0 },
      mutations: { retry: false, gcTime: Infinity },
    },
  });
  const state: TransportFixtureState = {
    keysByEnvironment: new Map(),
    itemsByEnvironment: new Map(),
    connectionsByEnvironment: new Map(),
    disabledProfileRecords: new Set(),
    heldProfileRecords: new Set(),
    heldProfileReads: [],
    failedProfileRecords: new Set(),
    profileReads: [],
    writes: [],
    holdNextSet: false,
    loseNextSet: false,
    releasePendingSet: null,
    secretRows: [
      authnSecretRowFixture({
        id: "legacy-cursor-key",
        name: "CURSOR_API_KEY",
        kind: "provider",
      }),
    ],
    revision: 0,
  };
  const sourceState = { current: source };
  const transport = installOwnEnvironmentTransport(
    (request) => routeRequest(request, state),
    { environments: [] },
  );

  const wrapper = (props: { readonly children?: ReactNode }) => (
    <RunnerHostProvider runnerHost={runtime.runnerHost}>
      <QueryClientProvider client={queryClient}>
        <HostRuntimeContext.Provider value={binding}>
          <ConfigurationSourceContext.Provider value={sourceState.current}>
            {props.children}
          </ConfigurationSourceContext.Provider>
        </HostRuntimeContext.Provider>
      </QueryClientProvider>
    </RunnerHostProvider>
  );

  const harness: ProviderPageHarness = {
    runtime,
    binding,
    queryClient,
    transport,
    state,
    source: sourceState,
    wrapper,
    dispose: () => {
      transport.restore();
      queryClient.clear();
      runtime.dispose();
    },
  };
  activeHarness = harness;
  return harness;
}

async function renderPage(
  harness: ProviderPageHarness,
): Promise<RenderResult<Queries, HTMLElement, HTMLElement>> {
  await signInOwnEnvironment(harness.runtime);
  return render(<EnvironmentProviderSource />, { wrapper: harness.wrapper });
}

async function renderPageWithNativeRequester(
  harness: ProviderPageHarness,
  requester: NativeRequester,
): Promise<RenderResult<Queries, HTMLElement, HTMLElement>> {
  await signInOwnEnvironment(harness.runtime);
  const nativeFetch = manualRedirectFetch(globalThis.fetch, requester);
  globalThis.fetch = (input, init) => nativeFetch(input, init);
  return render(<EnvironmentProviderSource />, { wrapper: harness.wrapper });
}

async function selectProvider(name: "Cursor" | "OpenRouter"): Promise<void> {
  const rail = await screen.findByRole("navigation", { name: "Providers" });
  await userEvent.click(
    within(rail).getByRole("button", { name: new RegExp(name) }),
  );
}

function profileReadsFor(
  harness: ProviderPageHarness,
  environmentId: string,
): readonly OwnEnvironmentTransportRequest[] {
  return harness.state.profileReads.filter(
    (request) =>
      request.url.pathname ===
      "/api/v3/environments/" + environmentId + "/profile-records",
  );
}

/** The rail's button for `name`, and whether its provider is the one shown. */
function railRow(name: "Cursor" | "Claude Code" | "Codex"): HTMLElement {
  const rail = screen.getByRole("navigation", { name: "Providers" });
  return within(rail).getByRole("button", { name: new RegExp(name) });
}

/** Reads poll only while the window has focus. */
function focusWindow(): void {
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
}

async function advanceThirtySeconds(): Promise<void> {
  await act(() => vi.advanceTimersByTimeAsync(30_000));
}

/** Requests for the environment's secrets list. */
function secretReads(
  harness: ProviderPageHarness,
): readonly OwnEnvironmentTransportRequest[] {
  return harness.transport.requests.filter((request) =>
    request.url.pathname.endsWith("/secrets"),
  );
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  activeHarness?.dispose();
  activeHarness = null;
  useAuthStore.setState({ status: "signed-out", shareableTeams: [] });
  useSelectionAuthorityStore.getState().reset();
});

describe("EnvironmentProviderSource cloud API keys", () => {
  it("reads no secrets list for an environment with key records, and knows at once what has nothing set up", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    focusWindow();
    const environmentId = "env-records-no-list";
    const harness = createHarness(teamSource(environmentId, "editor"));
    harness.state.keysByEnvironment.set(environmentId, [
      keyWireRow(environmentId, "cursor", "live", 1),
    ]);
    await renderPage(harness);

    // The page opens on Claude Code and leaves it once it reads as not set up.
    await waitFor(() => {
      expect(railRow("Cursor").getAttribute("aria-current")).toBe("true");
    });
    await advanceThirtySeconds();

    expect(secretReads(harness)).toEqual([]);
  });

  it("reads the list once for an environment without key records, and again when its revision moves", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    focusWindow();
    const environmentId = "env-without-records";
    const harness = createHarness(teamSource(environmentId, "editor"));
    harness.state.disabledProfileRecords.add(environmentId);
    await signInOwnEnvironment(harness.runtime);
    // The settings boundary around the page watches the revision. Its first
    // answer comes before the list's, so it asks for nothing twice.
    renderHook(() => useConfigurationRevision(environmentId, "team"), {
      wrapper: harness.wrapper,
    });
    await waitFor(() => {
      expect(harness.queryClient.isFetching()).toBe(0);
    });
    render(<EnvironmentProviderSource />, { wrapper: harness.wrapper });
    await waitFor(() => {
      expect(railRow("Cursor").textContent).toContain("key");
    });
    await advanceThirtySeconds();
    expect(secretReads(harness)).toHaveLength(1);

    harness.state.secretRows = [];
    harness.state.revision = 1;
    await advanceThirtySeconds();

    await waitFor(() => {
      expect(railRow("Cursor").textContent).not.toContain("key");
    });
    expect(secretReads(harness)).toHaveLength(2);
  });

  it.each(["not answered yet", "failed"] as const)(
    "asks for no list while the key records are %s, and still answers for a provider that takes no key",
    async (records) => {
      const environmentId = "env-records-unknown";
      const harness = createHarness(teamSource(environmentId, "editor"));
      (records === "failed"
        ? harness.state.failedProfileRecords
        : harness.state.heldProfileRecords
      ).add(environmentId);
      harness.state.connectionsByEnvironment.set(environmentId, [
        {
          profileId: "plan-codex",
          harnessId: "codex",
          kind: "subscription",
          status: "connected",
          linkedBy: null,
        },
      ]);
      await renderPage(harness);

      // Claude Code reads as not set up, so the page moves to the linked plan.
      await waitFor(() => {
        expect(railRow("Codex").getAttribute("aria-current")).toBe("true");
      });
      expect(railRow("Cursor").textContent).not.toContain("key");
      expect(secretReads(harness)).toEqual([]);
    },
  );

  it.each([
    { records: "has", listReads: 0 },
    { records: "lacks", listReads: 1 },
  ])(
    "waits on no list for a computer's providers when the environment $records key records",
    async ({ records, listReads }) => {
      const environmentId = "env-host-providers";
      const harness = createHarness(teamSource(environmentId, "editor"));
      if (records === "lacks") {
        harness.state.disabledProfileRecords.add(environmentId);
      }
      await signInOwnEnvironment(harness.runtime);
      const view = renderHook(
        () =>
          useHostProviderExistingAuth({
            environmentId,
            items: [],
            itemsReady: true,
            liveReadable: false,
            liveProviders: undefined,
          }),
        { wrapper: harness.wrapper },
      );

      await waitFor(() => {
        expect(view.result.current.fetchingFor(null)).toBe(false);
        expect(harness.queryClient.isFetching()).toBe(0);
      });

      expect(secretReads(harness)).toHaveLength(listReads);
      expect(
        ORDERED_PROVIDERS.filter(({ providerId }) =>
          view.result.current.fetchingFor(providerId),
        ),
      ).toEqual([]);
      // Only an environment without records takes its key from the list.
      expect(view.result.current.hasExistingAuth("cursor")).toBe(
        records === "lacks",
      );
    },
  );

  it("saves, reads back, and clears a Personal provider key", async () => {
    const harness = createHarness(noHostSource(PERSONAL_ENVIRONMENT));
    const view = await renderPage(harness);
    expect(harness.binding.hostId).toBeNull();
    expect(harness.binding.hostClient.getActiveHostId()).toBeNull();

    await selectProvider("Cursor");
    const input = await screen.findByLabelText("API key");
    expect(input.getAttribute("type")).toBe("password");
    expect(screen.getByText("Not set")).toBeTruthy();
    const rail = screen.getByRole("navigation", { name: "Providers" });
    expect(
      within(rail).getByRole("button", { name: /Cursor/ }).textContent,
    ).not.toContain("key");
    await userEvent.type(input, TEST_KEY);
    const save = screen.getByRole("button", { name: "Save for Personal" });
    expect(save.parentElement?.className).toContain("flex-wrap");
    expect(save.parentElement?.className).toContain("min-w-0");
    expect(save.className).toContain("shrink");
    expect(save.querySelector("span")?.className).toContain("truncate");
    await userEvent.click(save);

    expect(await screen.findByText("Key set")).toBeTruthy();
    await waitFor(() => {
      expect(harness.state.writes).toHaveLength(1);
      expect(
        profileReadsFor(harness, PERSONAL_ENVIRONMENT).length,
      ).toBeGreaterThan(1);
    });
    expect(harness.state.writes[0]?.url.pathname).toBe(
      "/api/v3/environments/" + PERSONAL_ENVIRONMENT + "/provider-keys/cursor",
    );
    expect(harness.state.writes[0]?.method).toBe("PUT");
    expect(harness.state.writes[0]?.body).toBe(
      JSON.stringify({ key: TEST_KEY, onlyIfAbsent: false }),
    );
    expect(harness.state.writes[0]?.headers.get("authorization")).toBe(
      "Bearer user-1-token",
    );
    expect(
      profileReadsFor(harness, PERSONAL_ENVIRONMENT)[0]?.headers.get(
        "authorization",
      ),
    ).toBe("Bearer user-1-token");
    await waitFor(() => expect(input).toHaveProperty("value", ""));
    expect(
      within(rail).getByRole("button", { name: /Cursor/ }).textContent,
    ).toContain("key");

    await userEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(await screen.findByText("Not set")).toBeTruthy();
    await waitFor(() => {
      expect(harness.state.writes).toHaveLength(2);
      expect(
        profileReadsFor(harness, PERSONAL_ENVIRONMENT).length,
      ).toBeGreaterThan(2);
      expect(
        harness.queryClient
          .getMutationCache()
          .getAll()
          .every((mutation) => mutation.state.status !== "pending"),
      ).toBe(true);
    });
    expect(harness.state.writes.map((request) => request.method)).toEqual([
      "PUT",
      "DELETE",
    ]);
    expect(harness.state.writes[1]?.body).toBe("{}");
    expect(harness.state.writes[1]?.headers.get("authorization")).toBe(
      "Bearer user-1-token",
    );
    expect(
      within(rail).getByRole("button", { name: /Cursor/ }).textContent,
    ).not.toContain("key");
    expect(
      harness.queryClient
        .getMutationCache()
        .getAll()
        .map((mutation) => mutation.state.variables),
    ).toEqual([{ action: "set" }, { action: "clear" }]);
    expect(
      JSON.stringify(
        harness.queryClient
          .getQueryCache()
          .getAll()
          .map((query) => query.state.data),
      ),
    ).not.toContain(TEST_KEY);
    view.unmount();
    expect(secretReads(harness)).toEqual([]);
  });

  it("shows a saved and a cleared key before the list is read again", async () => {
    const harness = createHarness(noHostSource(PERSONAL_ENVIRONMENT));
    await renderPage(harness);
    await selectProvider("Cursor");
    const input = await screen.findByLabelText("API key");
    expect(screen.getByText("Not set")).toBeTruthy();
    harness.state.heldProfileRecords.add(PERSONAL_ENVIRONMENT);

    await userEvent.type(input, TEST_KEY);
    await userEvent.click(
      screen.getByRole("button", { name: "Save for Personal" }),
    );
    expect(await screen.findByText("Key set")).toBeTruthy();
    await waitFor(() => expect(input).toHaveProperty("disabled", false));

    await userEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(await screen.findByText("Not set")).toBeTruthy();
    expect(harness.state.writes.map((request) => request.method)).toEqual([
      "PUT",
      "DELETE",
    ]);
  });

  it("keeps a saved key when a read that began before the save answers late", async () => {
    const harness = createHarness(noHostSource(PERSONAL_ENVIRONMENT));
    await renderPage(harness);
    await selectProvider("Cursor");
    const input = await screen.findByLabelText("API key");
    harness.state.heldProfileRecords.add(PERSONAL_ENVIRONMENT);
    void harness.queryClient.invalidateQueries();
    await waitFor(() => expect(harness.state.heldProfileReads).toHaveLength(1));

    await userEvent.type(input, TEST_KEY);
    await userEvent.click(
      screen.getByRole("button", { name: "Save for Personal" }),
    );
    expect(await screen.findByText("Key set")).toBeTruthy();
    await waitFor(() => expect(harness.state.heldProfileReads).toHaveLength(2));
    const [beforeSave, afterSave] = harness.state.heldProfileReads;

    await act(async () => {
      beforeSave();
      await Promise.resolve();
    });
    expect(screen.getByText("Key set")).toBeTruthy();
    await act(async () => {
      afterSave();
      await Promise.resolve();
    });
    expect(screen.getByText("Key set")).toBeTruthy();
  });

  it("keeps Save busy until the list is read again when the answer is lost", async () => {
    const harness = createHarness(noHostSource(PERSONAL_ENVIRONMENT));
    await renderPage(harness);
    await selectProvider("Cursor");
    const input = await screen.findByLabelText("API key");
    harness.state.heldProfileRecords.add(PERSONAL_ENVIRONMENT);
    harness.state.loseNextSet = true;

    await userEvent.type(input, TEST_KEY);
    await userEvent.click(
      screen.getByRole("button", { name: "Save for Personal" }),
    );
    await waitFor(() => expect(harness.state.heldProfileReads).toHaveLength(1));
    expect(input).toHaveProperty("disabled", true);
    expect(screen.getByText("Not set")).toBeTruthy();

    harness.state.heldProfileReads[0]();
    expect(await screen.findByText("Key set")).toBeTruthy();
    await waitFor(() => expect(input).toHaveProperty("disabled", false));
  });

  it("keeps B's draft when A's save settles late", async () => {
    const harness = createHarness(noHostSource(PERSONAL_ENVIRONMENT));
    harness.state.holdNextSet = true;
    const view = await renderPage(harness);
    expect(harness.binding.hostId).toBeNull();
    expect(harness.binding.hostClient.getActiveHostId()).toBeNull();

    await selectProvider("Cursor");
    await userEvent.type(await screen.findByLabelText("API key"), TEST_KEY);
    await userEvent.click(
      screen.getByRole("button", { name: "Save for Personal" }),
    );
    await waitFor(() => expect(harness.state.releasePendingSet).not.toBeNull());

    const variables = harness.queryClient
      .getMutationCache()
      .getAll()
      .map((mutation) => mutation.state.variables);
    expect(variables).toEqual([{ action: "set" }]);
    expect(JSON.stringify(variables)).not.toContain(TEST_KEY);
    expect(harness.state.writes[0]?.url.pathname).toBe(
      "/api/v3/environments/" + PERSONAL_ENVIRONMENT + "/provider-keys/cursor",
    );
    expect(harness.state.writes[0]?.body).toBe(
      JSON.stringify({ key: TEST_KEY, onlyIfAbsent: false }),
    );
    const saveWhilePending = screen.getByRole("button", {
      name: "Save for Personal",
    });
    expect(saveWhilePending.getAttribute("disabled")).not.toBeNull();
    await userEvent.click(saveWhilePending);
    expect(harness.state.writes).toHaveLength(1);

    const rail = screen.getByRole("navigation", { name: "Providers" });
    await userEvent.click(
      within(rail).getByRole("button", { name: /OpenRouter/ }),
    );
    expect(
      within(rail)
        .getByRole("button", { name: /OpenRouter/ })
        .getAttribute("aria-current"),
    ).toBe("true");

    await act(async () => {
      await harness.runtime.auth.signOut();
      useAuthStore.setState({ status: "signed-out" });
    });
    harness.source.current = noHostSource(SECOND_PERSONAL_ENVIRONMENT);
    view.rerender(<EnvironmentProviderSource />);
    await signInOwnEnvironmentAs(harness.runtime, "user-2", "user-2-token");
    await waitFor(() => {
      expect(harness.runtime.auth.chosenSignIn().userId).toBe("user-2");
    });

    await selectProvider("Cursor");
    const nextInput = await screen.findByLabelText("API key");
    await userEvent.type(nextInput, "user-two-unsent-draft");
    expect(nextInput).toHaveProperty("value", "user-two-unsent-draft");
    const previousEnvironmentReads = profileReadsFor(
      harness,
      PERSONAL_ENVIRONMENT,
    ).length;

    const release = harness.state.releasePendingSet;
    if (release === null) throw new Error("the Personal save was not held");
    await act(async () => {
      release();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(
        harness.queryClient
          .getMutationCache()
          .getAll()
          .every((mutation) => mutation.state.status !== "pending"),
      ).toBe(true);
      expect(nextInput).toHaveProperty("value", "user-two-unsent-draft");
    });
    expect(profileReadsFor(harness, PERSONAL_ENVIRONMENT)).toHaveLength(
      previousEnvironmentReads,
    );
    await waitFor(() => {
      expect(
        profileReadsFor(harness, SECOND_PERSONAL_ENVIRONMENT).length,
      ).toBeGreaterThan(0);
    });
    expect(
      profileReadsFor(harness, SECOND_PERSONAL_ENVIRONMENT)[0]?.headers.get(
        "authorization",
      ),
    ).toBe("Bearer user-2-token");
    expect(harness.state.writes).toHaveLength(1);
    expect(harness.state.writes[0]?.url.pathname).toBe(
      "/api/v3/environments/" + PERSONAL_ENVIRONMENT + "/provider-keys/cursor",
    );
    expect(harness.state.writes[0]?.headers.get("authorization")).toBe(
      "Bearer user-1-token",
    );
    expect(await screen.findByText("Not set")).toBeTruthy();
  });

  it("abandons A's clear paused in onMutate after B takes over", async () => {
    const harness = createHarness(noHostSource(PERSONAL_ENVIRONMENT));
    harness.state.keysByEnvironment.set(PERSONAL_ENVIRONMENT, [
      keyWireRow(PERSONAL_ENVIRONMENT, "cursor", "live", 1),
    ]);
    await signInOwnEnvironment(harness.runtime);
    const onMutateStarted = Promise.withResolvers<void>();
    const releaseOnMutate = Promise.withResolvers<void>();
    harness.queryClient.setMutationDefaults(
      cloudProviderKeyKeys.change(
        "user-1",
        harness.runtime.auth.getIdentityGeneration(),
        PERSONAL_ENVIRONMENT,
        "cursor",
      ),
      {
        onMutate: async () => {
          onMutateStarted.resolve();
          await releaseOnMutate.promise;
        },
      },
    );
    const view = render(<EnvironmentProviderSource />, {
      wrapper: harness.wrapper,
    });

    await selectProvider("Cursor");
    expect(await screen.findByText("Key set")).toBeTruthy();
    const clear = screen.getByRole("button", { name: "Clear" });
    expect(clear.getAttribute("disabled")).toBeNull();
    await userEvent.click(clear);
    await onMutateStarted.promise;
    expect(
      harness.queryClient
        .getMutationCache()
        .getAll()
        .map((mutation) => mutation.state.variables),
    ).toEqual([{ action: "clear" }]);
    expect(harness.state.writes).toEqual([]);

    const rail = screen.getByRole("navigation", { name: "Providers" });
    await userEvent.click(
      within(rail).getByRole("button", { name: /OpenRouter/ }),
    );
    expect(
      within(rail)
        .getByRole("button", { name: /OpenRouter/ })
        .getAttribute("aria-current"),
    ).toBe("true");
    await act(async () => {
      await harness.runtime.auth.signOut();
      useAuthStore.setState({ status: "signed-out" });
    });
    harness.source.current = noHostSource(SECOND_PERSONAL_ENVIRONMENT);
    view.rerender(<EnvironmentProviderSource />);
    await signInOwnEnvironmentAs(harness.runtime, "user-2", "user-2-token");
    await waitFor(() => {
      expect(harness.runtime.auth.chosenSignIn().userId).toBe("user-2");
    });

    await selectProvider("Cursor");
    const nextInput = await screen.findByLabelText("API key");
    await userEvent.type(nextInput, "user-two-unsent-draft");
    expect(nextInput).toHaveProperty("value", "user-two-unsent-draft");
    await waitFor(() => {
      expect(
        profileReadsFor(harness, SECOND_PERSONAL_ENVIRONMENT).length,
      ).toBeGreaterThan(0);
    });
    expect(
      profileReadsFor(harness, SECOND_PERSONAL_ENVIRONMENT)[0]?.headers.get(
        "authorization",
      ),
    ).toBe("Bearer user-2-token");
    const previousEnvironmentReads = profileReadsFor(
      harness,
      PERSONAL_ENVIRONMENT,
    ).length;
    expect(
      profileReadsFor(harness, PERSONAL_ENVIRONMENT).every(
        (request) =>
          request.headers.get("authorization") === "Bearer user-1-token",
      ),
    ).toBe(true);

    act(() => {
      releaseOnMutate.resolve();
    });
    await waitFor(() => {
      expect(
        harness.queryClient
          .getMutationCache()
          .getAll()
          .every((mutation) => mutation.state.status !== "pending"),
      ).toBe(true);
      expect(nextInput).toHaveProperty("value", "user-two-unsent-draft");
    });
    expect(harness.state.writes).toEqual([]);
    expect(profileReadsFor(harness, PERSONAL_ENVIRONMENT)).toHaveLength(
      previousEnvironmentReads,
    );
    expect(await screen.findByText("Not set")).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "Save for Personal" })
        .getAttribute("disabled"),
    ).toBeNull();
    view.unmount();
  });

  it("allows the existing Editor role to set a team key", async () => {
    const harness = createHarness(teamSource(TEAM_ENVIRONMENT, "editor"));
    await renderPage(harness);
    expect(harness.binding.hostId).toBeNull();
    expect(harness.binding.hostClient.getActiveHostId()).toBeNull();

    await selectProvider("Cursor");
    await userEvent.type(await screen.findByLabelText("API key"), TEST_KEY);
    await userEvent.click(
      screen.getByRole("button", { name: "Save for this team" }),
    );

    expect(await screen.findByText("Key set")).toBeTruthy();
    expect(harness.state.writes).toHaveLength(1);
    expect(harness.state.writes[0]?.url.pathname).toBe(
      "/api/v3/environments/" + TEAM_ENVIRONMENT + "/provider-keys/cursor",
    );
  });

  it("preserves legacy standing with disabled profile records", async () => {
    const environmentId = "env-profile-records-disabled";
    const harness = createHarness(teamSource(environmentId, "editor"));
    harness.state.disabledProfileRecords.add(environmentId);
    await renderPage(harness);

    await selectProvider("Cursor");
    await waitFor(() => {
      expect(
        within(screen.getByRole("navigation", { name: "Providers" })).getByRole(
          "button",
          { name: /Cursor/ },
        ).textContent,
      ).toContain("key");
    });
    expect(screen.queryByLabelText("API key")).toBeNull();
    expect(profileReadsFor(harness, environmentId).length).toBeGreaterThan(0);
    expect(harness.state.writes).toEqual([]);
  });

  it("keeps legacy keys out of the rail when reads fail", async () => {
    const environmentId = "env-profile-records-unreadable";
    const harness = createHarness(teamSource(environmentId, "editor"));
    harness.state.failedProfileRecords.add(environmentId);
    await renderPage(harness);

    await selectProvider("Cursor");
    expect(await screen.findByText(/Couldn't read .* keys\./u)).toBeTruthy();
    const rail = screen.getByRole("navigation", { name: "Providers" });
    expect(
      within(rail).getByRole("button", { name: /Cursor/ }).textContent,
    ).not.toContain("key");
    expect(harness.state.writes).toEqual([]);
    expect(secretReads(harness)).toEqual([]);
  });

  it("keeps navigation live on read-only Personal settings", async () => {
    const source = {
      ...noHostSource(PERSONAL_ENVIRONMENT),
      transportReadOnly: true,
    };
    const harness = createHarness(source);
    harness.state.keysByEnvironment.set(PERSONAL_ENVIRONMENT, [
      keyWireRow(PERSONAL_ENVIRONMENT, "cursor", "live", 1),
    ]);
    await renderPage(harness);

    await selectProvider("Cursor");
    const input = await screen.findByLabelText("API key");
    const save = screen.getByRole("button", { name: "Save for Personal" });
    const clear = screen.getByRole("button", { name: "Clear" });
    expect(await screen.findByText("Key set")).toBeTruthy();
    expect(input.getAttribute("disabled")).not.toBeNull();
    expect(save.getAttribute("disabled")).not.toBeNull();
    expect(clear.getAttribute("disabled")).not.toBeNull();

    const rail = screen.getByRole("navigation", { name: "Providers" });
    const openRouter = within(rail).getByRole("button", { name: /OpenRouter/ });
    expect(openRouter.getAttribute("disabled")).toBeNull();
    await userEvent.click(openRouter);
    expect(openRouter.getAttribute("aria-current")).toBe("true");
    expect(harness.state.writes).toEqual([]);
  });

  it("keeps the provider key field absent for Viewer and unknown roles after reads settle", async () => {
    const harness = createHarness(teamSource("env-viewer", "viewer"));
    harness.state.keysByEnvironment.set("env-viewer", [
      keyWireRow("env-viewer", "cursor", "live", 1),
    ]);
    const view = await renderPage(harness);

    const expectReadOnlySettlement = async (
      environmentId: string,
    ): Promise<void> => {
      const rail = screen.getByRole("navigation", { name: "Providers" });
      await waitFor(() => {
        expect(profileReadsFor(harness, environmentId).length).toBeGreaterThan(
          0,
        );
        expect(
          within(rail).getByRole("button", { name: /Cursor/ }).textContent,
        ).toContain("key");
      });
      expect(
        screen
          .getByRole("tab", { name: "Account" })
          .getAttribute("aria-selected"),
      ).toBe("true");
      expect(
        within(screen.getByRole("tabpanel")).getByText("Key set"),
      ).toBeTruthy();
      expect(screen.getByLabelText("API key")).toHaveProperty("disabled", true);
      expect(harness.state.writes).toEqual([]);
    };

    await selectProvider("Cursor");
    await expectReadOnlySettlement("env-viewer");

    harness.source.current = teamSource("env-unknown-role", null);
    harness.state.keysByEnvironment.set("env-unknown-role", [
      keyWireRow("env-unknown-role", "cursor", "live", 2),
    ]);
    view.rerender(<EnvironmentProviderSource />);
    await selectProvider("Cursor");
    await expectReadOnlySettlement("env-unknown-role");
    view.unmount();
  });

  it.each([
    {
      configuredBy: "managed profile",
      environmentId: "env-profile-precedence",
      provider: "Cursor" as const,
      items: [
        configurationItem({
          kind: "managed_profile",
          key: "cursor:profile-1",
          value: {
            name: "Work",
            color: null,
            harnessId: "cursor",
            accountIdentity: "ada@example.com",
            needsLink: false,
            enabled: true,
          },
        }),
      ],
      connections: [],
    },
    {
      configuredBy: "linked plan",
      environmentId: "env-plan-precedence",
      provider: "OpenRouter" as const,
      items: [],
      connections: [
        {
          profileId: "plan-openrouter",
          harnessId: "openrouter",
          bindingVersion: null,
          kind: "harness",
          status: "connected",
          linkedBy: { displayName: "Ada", you: false },
        },
      ],
    },
  ])(
    "preserves $configuredBy precedence when provider-key records are empty",
    async ({ environmentId, provider, items, connections }) => {
      const harness = createHarness(teamSource(environmentId, "editor"));
      harness.state.itemsByEnvironment.set(environmentId, items);
      harness.state.connectionsByEnvironment.set(environmentId, connections);
      await renderPage(harness);

      const rail = await screen.findByRole("navigation", {
        name: "Providers",
      });
      await waitFor(() => {
        expect(
          within(rail)
            .getByRole("button", { name: new RegExp(provider) })
            .getAttribute("aria-current"),
        ).toBe("true");
      });
      expect(await screen.findByText("Not set")).toBeTruthy();
      expect(profileReadsFor(harness, environmentId).length).toBeGreaterThan(0);
      expect(harness.state.writes).toEqual([]);
    },
  );

  it.each([307, 308, 0])(
    "refuses native provider-key requests without following status %i",
    async (nativeStatus) => {
      const harness = createHarness(noHostSource(PERSONAL_ENVIRONMENT));
      harness.state.keysByEnvironment.set(PERSONAL_ENVIRONMENT, [
        keyWireRow(PERSONAL_ENVIRONMENT, "cursor", "live", 1),
      ]);
      const nativeCalls: NativeRequest[] = [];
      const unexpectedNativeCalls: NativeRequest[] = [];
      let failProfileRead = false;
      let redirectBodyReads = 0;
      const profilePath =
        "/api/v3/environments/" + PERSONAL_ENVIRONMENT + "/profile-records";
      const keyPath =
        "/api/v3/environments/" +
        PERSONAL_ENVIRONMENT +
        "/provider-keys/cursor";
      const redirectedAnswer: NativeAnswer = {
        status: nativeStatus,
        headers: { location: "https://redirect-target.invalid/key" },
        get text() {
          redirectBodyReads += 1;
          return "redirect body";
        },
      };
      const requester: NativeRequester = async (request) => {
        nativeCalls.push(request);
        const url = new URL(request.url);
        const profileRead =
          url.pathname === profilePath && request.method === "GET";
        const providerKeyWrite =
          url.pathname === keyPath &&
          (request.method === "PUT" || request.method === "DELETE");
        if (
          url.origin === AUTHN_BASE &&
          ((profileRead && failProfileRead) || providerKeyWrite)
        ) {
          return redirectedAnswer;
        }
        const response = await routeRequest(
          {
            url,
            method: request.method,
            headers: new Headers(request.headers),
            body: typeof request.data === "string" ? request.data : null,
            signal: undefined,
          },
          harness.state,
        );
        if (response === undefined) {
          unexpectedNativeCalls.push(request);
          return { status: 404, headers: {}, text: "" };
        }
        return {
          status: response.status,
          headers: Object.fromEntries(response.headers.entries()),
          text: await response.text(),
        };
      };
      const view = await renderPageWithNativeRequester(harness, requester);
      await selectProvider("Cursor");

      const input = await screen.findByLabelText("API key");
      expect(await screen.findByText("Key set")).toBeTruthy();
      await userEvent.type(input, TEST_KEY);
      await userEvent.click(
        screen.getByRole("button", { name: "Save for Personal" }),
      );
      await waitFor(() => {
        const mutations = harness.queryClient.getMutationCache().getAll();
        expect(mutations.map((mutation) => mutation.state.variables)).toEqual([
          { action: "set" },
        ]);
        expect(mutations.map((mutation) => mutation.state.status)).toEqual([
          "error",
        ]);
      });
      expect(await screen.findByText("Key set")).toBeTruthy();

      await userEvent.click(screen.getByRole("button", { name: "Clear" }));
      await waitFor(() => {
        const mutations = harness.queryClient.getMutationCache().getAll();
        expect(mutations.map((mutation) => mutation.state.variables)).toEqual([
          { action: "set" },
          { action: "clear" },
        ]);
        expect(mutations.map((mutation) => mutation.state.status)).toEqual([
          "error",
          "error",
        ]);
      });
      expect(await screen.findByText("Key set")).toBeTruthy();

      failProfileRead = true;
      const recordsKey = cloudProviderKeyKeys.records(
        "user-1",
        harness.runtime.auth.getIdentityGeneration(),
        PERSONAL_ENVIRONMENT,
      );
      await act(async () => {
        await harness.queryClient.invalidateQueries({
          queryKey: recordsKey,
          exact: true,
        });
      });
      await waitFor(() => {
        expect(harness.queryClient.getQueryState(recordsKey)?.status).toBe(
          "error",
        );
      });
      expect(await screen.findByText(/Couldn't read .* keys\./u)).toBeTruthy();
      expect(screen.queryByText("Key set")).toBeNull();
      expect(screen.queryByText("Not set")).toBeNull();
      const rail = screen.getByRole("navigation", { name: "Providers" });
      expect(
        within(rail).getByRole("button", { name: /Cursor/ }).textContent,
      ).not.toContain("key");

      const providerApiCalls = nativeCalls.filter((request) => {
        const url = new URL(request.url);
        return (
          url.origin === AUTHN_BASE &&
          (url.pathname === profilePath || url.pathname === keyPath)
        );
      });
      expect(
        providerApiCalls.some(
          (request) =>
            request.method === "GET" && request.url.endsWith(profilePath),
        ),
      ).toBe(true);
      expect(
        providerApiCalls.some(
          (request) =>
            request.method === "PUT" && request.url.endsWith(keyPath),
        ),
      ).toBe(true);
      expect(
        providerApiCalls.some(
          (request) =>
            request.method === "DELETE" && request.url.endsWith(keyPath),
        ),
      ).toBe(true);
      for (const request of providerApiCalls) {
        expect(request.headers.authorization).toBe("Bearer user-1-token");
      }
      expect(
        providerApiCalls.find((request) => request.method === "PUT")?.data,
      ).toBe(JSON.stringify({ key: TEST_KEY, onlyIfAbsent: false }));
      expect(
        providerApiCalls.find((request) => request.method === "DELETE")?.data,
      ).toBe("{}");
      expect(unexpectedNativeCalls).toEqual([]);
      expect(
        nativeCalls.some((request) =>
          request.url.includes("redirect-target.invalid"),
        ),
      ).toBe(false);
      expect(
        harness.transport.requests.some(
          (request) =>
            request.url.pathname === profilePath ||
            request.url.pathname === keyPath ||
            request.url.hostname === "redirect-target.invalid",
        ),
      ).toBe(false);
      expect(redirectBodyReads).toBe(0);
      expect(
        JSON.stringify(
          harness.queryClient
            .getMutationCache()
            .getAll()
            .map((mutation) => mutation.state.variables),
        ),
      ).not.toContain(TEST_KEY);
      view.unmount();
    },
  );
});
