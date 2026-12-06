import { ConfigurationHostAnswer } from "@traycer-clients/shared/environment/configuration-hosts";
import { environmentCloudQuery } from "@/hooks/environment/use-environment-cloud";
import { useSyncExternalStore } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { hostListItemToDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import { authQueryKeys, hostQueryKeys } from "@/lib/query-keys";
import type { HostRpcRegistry } from "@/lib/host";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { EnvironmentPicker } from "@/components/settings/environment-picker";
import {
  hostScopeFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import { OwnEnvironmentAuthProvider } from "@/hooks/environment/__tests__/own-environment-auth-provider";
import {
  createOwnEnvironmentAuthRuntime,
  installOwnEnvironmentTransport,
  jsonResponse,
  signInOwnEnvironment,
  type OwnEnvironmentAuthRuntime,
  type OwnEnvironmentTransport,
} from "@/hooks/environment/__tests__/own-environment-authn-test-support";
import {
  buildEnvironmentClient,
  environmentStatusFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { sandboxHostListItemFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { PERSONAL_PICK } from "@/lib/settings-environment-pages";

vi.mock("@/providers/use-runner-host", () => {
  const runner = {
    selectionAuthority: { activate: () => Promise.resolve({ ok: true }) },
    hostManagement: null,
  };
  return { useRunnerHost: () => runner, useRunnerHostOrNull: () => runner };
});
vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { hostOptionsFixture, hostScopeOptionFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  return {
    useHostOptions: () =>
      hostOptionsFixture({
        hosts: [hostScopeOptionFixture({ hostId: "fixture-host" })],
        activeHostId: "fixture-host",
      }),
  };
});

const HOST = "fixture-host";
const TEAM = { kind: "team", id: "team-1", name: "Example team" } as const;
const PERSON = { kind: "user", id: "user-1" } as const;
const local = environmentStatusFixture({
  principal: { kind: "personal" },
  planes: { records: "local", broker: "local", room: "local" },
});
const team = environmentStatusFixture({
  principal: { kind: "team", teamName: "Example team" },
  planes: { records: "local", broker: "local", room: "local" },
});
let runtime: OwnEnvironmentAuthRuntime;
let transport: OwnEnvironmentTransport;
let item: HostListItem;
let listeners: Set<() => void>;
let registryListeners: Set<() => void>;
let answer: typeof local;
let fail: boolean;
let requests: Array<(value: typeof local) => void>;
let queryClient: QueryClient;
let membership: boolean;
let remoteEnabled: boolean;
let personalCatalog: boolean;
const environment = {
  environmentId: "env-team",
  ownerKind: "organization",
  ownerId: "team-1",
  roomId: "room-team",
  label: "Example team",
  effectiveRole: "admin",
  kind: "team",
  hostCount: 1,
  providerHandle: null,
} as const;

beforeEach(async () => {
  const base = sandboxHostListItemFixture(HOST, null, false);
  item = {
    ...base,
    displayName: "Example computer",
    kind: "personal",
    owner: TEAM,
    status: { ...base.status, connectivity: "connectable", lastSeenAt: null },
  };
  listeners = new Set();
  registryListeners = new Set();
  answer = team;
  fail = false;
  requests = [];
  membership = true;
  remoteEnabled = true;
  personalCatalog = false;
  transport = installOwnEnvironmentTransport(
    (request) => {
      if (request.url.pathname === "/api/environments")
        return jsonResponse(200, {
          environments: [
            personalCatalog
              ? {
                  ...environment,
                  ownerKind: "user",
                  ownerId: "user-1",
                  kind: "personal",
                }
              : environment,
          ],
        });
      if (request.url.pathname.includes("/hosts"))
        return jsonResponse(200, {
          hosts: membership
            ? [
                {
                  hostId: HOST,
                  hostName: "Example computer",
                  hostKind: "personal",
                  reportedAt: null,
                  online: true,
                  purgePending: false,
                  items: [],
                  remoteAccess: {
                    enabled: remoteEnabled,
                    epoch: remoteEnabled ? 1 : 2,
                  },
                },
              ]
            : [],
        });
      if (request.url.pathname.endsWith("/members"))
        return jsonResponse(200, { viewer: { effectiveRole: "admin" } });
      return undefined;
    },
    { environments: [environment] },
  );
  runtime = createOwnEnvironmentAuthRuntime();
  await signInOwnEnvironment(runtime);
  useAuthStore.setState({ shareableTeams: [] });
  recordNegotiatedHostMethods(HOST, ["environment.status"]);
  useSettingsEnvironmentPickStore.setState({
    pick: null,
    defaultPick: PERSONAL_PICK,
  });
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  runtime.dispose();
  transport.restore();
  useAuthStore.setState({ status: "signed-out", shareableTeams: [] });
  resetNegotiatedManifests();
});

const statusKey = hostQueryKeys.method<HostRpcRegistry, "environment.status">(
  HOST,
  "environment.status",
  {},
);

function directoryEntry() {
  return hostListItemToDirectoryEntry(item, "https://relay.example.test");
}

function subscribeRegistry(listener: () => void): () => void {
  registryListeners.add(listener);
  return () => {
    registryListeners.delete(listener);
  };
}

function PickerFromRegistry() {
  const registryItem = useSyncExternalStore(subscribeRegistry, () => item);
  const host = hostScopeOptionFixture({
    hostId: HOST,
    name: "Example computer",
    isLocalMachine: !personalCatalog,
    item: registryItem,
  });
  return (
    <EnvironmentPicker
      scope={hostScopeFixture({ hosts: [host], host, activeHostId: HOST })}
    />
  );
}

function mount(): void {
  const fixture = buildEnvironmentClient({
    hostId: HOST,
    handlers: {
      "environment.status": () => {
        if (fail) throw new Error("unavailable");
        return new Promise((resolve) => {
          requests.push(resolve);
        });
      },
    },
  });
  vi.spyOn(runtime.binding.directory, "findById").mockImplementation(
    (hostId) => (hostId === HOST ? directoryEntry() : null),
  );
  vi.spyOn(runtime.binding.directory, "list").mockImplementation(() =>
    Promise.resolve([directoryEntry()]),
  );
  vi.spyOn(runtime.binding.directory, "onChange").mockImplementation(
    (listener) => {
      const notify = (): void => listener([directoryEntry()], null);
      listeners.add(notify);
      return {
        dispose: () => {
          listeners.delete(notify);
        },
      };
    },
  );
  render(
    <OwnEnvironmentAuthProvider
      binding={{ ...runtime.binding, hostClient: fixture.client }}
    >
      <QueryClientProvider client={queryClient}>
        <PickerFromRegistry />
      </QueryClientProvider>
    </OwnEnvironmentAuthProvider>,
  );
}

async function deliver(): Promise<void> {
  await waitFor(() => expect(requests.length).toBeGreaterThan(0));
  const resolve = requests.shift();
  if (resolve === undefined) throw new Error("No status request to deliver");
  await act(() => {
    resolve(answer);
    return Promise.resolve();
  });
}

function publish(next: HostListItem): void {
  act(() => {
    item = next;
    for (const notify of registryListeners) notify();
    for (const notify of listeners) notify();
  });
}

function open(): void {
  fireEvent.pointerDown(screen.getByTestId("environment-picker-trigger"), {
    button: 0,
    ctrlKey: false,
    pointerType: "mouse",
  });
}

it("shows a computer’s own settings after it is claimed back", async () => {
  const registryKey = authQueryKeys.registeredHosts(
    runtime.binding.auth,
    "user-1",
  );
  queryClient.setQueryData(registryKey, { hosts: [item] });
  const oldEntry = directoryEntry();
  mount();
  vi.spyOn(runtime.binding.directory, "findById").mockImplementation(
    (hostId) => (hostId === HOST ? oldEntry : null),
  );
  vi.spyOn(runtime.binding.directory, "list").mockResolvedValue([oldEntry]);
  await deliver();
  open();
  expect(screen.queryByTestId(`environment-picker-local-${HOST}`)).toBeNull();
  answer = local;
  act(() => {
    item = { ...item, owner: PERSON };
    queryClient.setQueryData(registryKey, { hosts: [item] });
    for (const notify of registryListeners) notify();
  });
  await deliver();
  expect(
    await screen.findByTestId(`environment-picker-local-${HOST}`),
  ).toBeTruthy();
});

it("removes a computer’s own-settings row after it is given to a team", async () => {
  item = { ...item, owner: PERSON };
  answer = local;
  mount();
  await deliver();
  open();
  expect(
    await screen.findByTestId(`environment-picker-local-${HOST}`),
  ).toBeTruthy();
  answer = team;
  publish({ ...item, owner: TEAM });
  await deliver();
  await waitFor(() =>
    expect(screen.queryByTestId(`environment-picker-local-${HOST}`)).toBeNull(),
  );
});

it("retries an unanswered status on a changed directory entry", async () => {
  item = { ...item, owner: PERSON };
  fail = true;
  mount();
  await waitFor(() =>
    expect(queryClient.getQueryState(statusKey)?.status).toBe("error"),
  );
  fail = false;
  vi.useFakeTimers();
  publish({ ...item });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10 * 60_000);
  });
  expect(requests).toHaveLength(0);
  vi.useRealTimers();
  answer = local;
  publish({ ...item, displayName: "Renamed computer" });
  await deliver();
  open();
  expect(
    await screen.findByTestId(`environment-picker-local-${HOST}`),
  ).toBeTruthy();
});

it("keeps the cached answer when only the registry last-seen time changes", async () => {
  item = { ...item, owner: PERSON };
  answer = local;
  mount();
  await deliver();
  open();
  expect(
    await screen.findByTestId(`environment-picker-local-${HOST}`),
  ).toBeTruthy();
  vi.useFakeTimers();
  publish({
    ...item,
    status: { ...item.status, lastSeenAt: "2026-12-04T12:00:00.000Z" },
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10 * 60_000);
  });
  expect(requests).toHaveLength(0);
  expect(screen.getByTestId(`environment-picker-local-${HOST}`)).toBeTruthy();
  vi.useRealTimers();
});

it("refreshes a changed placement delivered by the cloud when the picker opens", async () => {
  item = { ...item, owner: PERSON };
  mount();
  await deliver();
  await waitFor(() =>
    expect(
      queryClient
        .getQueryCache()
        .findAll()
        .some(
          (query) =>
            query.queryKey[2] === "environment.host.list" &&
            query.state.status === "success",
        ),
    ).toBe(true),
  );
  open();
  await waitFor(() =>
    expect(
      queryClient
        .getQueryCache()
        .findAll()
        .some(
          (query) =>
            query.queryKey[2] === "environment.host.list" &&
            query.state.fetchStatus === "idle",
        ),
    ).toBe(true),
  );
  fireEvent.keyDown(document, { key: "Escape" });
  await waitFor(() =>
    expect(screen.queryByTestId("environment-picker-menu")).toBeNull(),
  );
  membership = false;
  answer = local;
  open();
  await deliver();
  expect(
    await screen.findByTestId(`environment-picker-local-${HOST}`),
  ).toBeTruthy();
});

it("refreshes a changed placement when a host-list answer is delivered while open", async () => {
  item = { ...item, owner: PERSON };
  mount();
  await deliver();
  await waitFor(() =>
    expect(
      queryClient
        .getQueryCache()
        .findAll()
        .some(
          (query) =>
            query.queryKey[2] === "environment.host.list" &&
            query.state.status === "success",
        ),
    ).toBe(true),
  );
  open();
  await waitFor(() =>
    expect(
      queryClient
        .getQueryCache()
        .findAll()
        .some(
          (query) =>
            query.queryKey[2] === "environment.host.list" &&
            query.state.fetchStatus === "idle",
        ),
    ).toBe(true),
  );
  membership = false;
  answer = local;
  await act(async () => {
    await queryClient.refetchQueries({
      predicate: (query) => query.queryKey[2] === "environment.host.list",
    });
  });
  await deliver();
  expect(
    await screen.findByTestId(`environment-picker-local-${HOST}`),
  ).toBeTruthy();
});

it("keeps the held status when remote access hides and reveals a Personal computer", async () => {
  personalCatalog = true;
  item = { ...item, owner: PERSON };
  answer = local;
  mount();
  await deliver();
  const listKey = environmentCloudQuery(
    "environment.host.list",
    { environmentId: environment.environmentId },
    "user-1",
    [],
  ).queryKey;
  await waitFor(() =>
    expect(queryClient.getQueryState(listKey)?.status).toBe("success"),
  );
  open();
  expect(
    await screen.findByTestId(`environment-picker-local-${HOST}`),
  ).toBeTruthy();
  await waitFor(() =>
    expect(queryClient.getQueryState(listKey)?.fetchStatus).toBe("idle"),
  );
  vi.useFakeTimers();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
  for (const enabled of [false, true]) {
    remoteEnabled = enabled;
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: listKey, exact: true });
      await vi.advanceTimersByTimeAsync(1);
    });
    const cached = queryClient.getQueryData<ConfigurationHostAnswer>(listKey);
    expect(cached).toBeInstanceOf(ConfigurationHostAnswer);
    if (cached === undefined) throw new Error("Host list did not answer");
    const shown = cached.shown(null);
    expect(shown.hosts.map((host) => host.hostId)).toEqual(
      enabled ? [HOST] : [],
    );
    expect(shown.hidden.map((host) => host.hostId)).toEqual(
      enabled ? [] : [HOST],
    );
    expect(queryClient.getQueryState(statusKey)?.fetchStatus).toBe("idle");
    expect(queryClient.getQueryData(statusKey)).toEqual(local);
    expect(requests).toHaveLength(0);
  }
  vi.useRealTimers();
});
