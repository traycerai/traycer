import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CAPABILITIES_HEADER,
  EnvironmentCloudError,
  type EnvironmentCloud,
  type EnvironmentTransport,
  type EnvironmentTransportAnswer,
  type EnvironmentTransportRequest,
} from "@traycer-clients/shared/environment/environment-cloud";
import {
  ITEM_ROUTE_KINDS,
  MANAGED_PROFILE_IDENTITY_CAPABILITY,
} from "@traycer-clients/shared/environment/authn-environment-schemas";
import { readConfigurationItems } from "@traycer-clients/shared/environment/configuration-settings";
import type { EnvironmentDirectoryResult } from "@traycer-clients/shared/host-client/environment-directory";
import { HostRequestControlFlowError } from "@traycer-clients/shared/host-client/host-request-coordinator";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { SandboxConfigurationDefaults } from "@traycer-clients/shared/sandboxes/sandbox-stage-shape";
import type { EnvironmentDescriptor } from "@traycer/protocol/host/environment/contracts";
import {
  createTestSignIn,
  type TestSignIn,
} from "@/hooks/environment/__tests__/test-sign-in";
import { invalidateConfigurationReads } from "@/hooks/environment/environment-host-list-key";
import {
  useConfigurationRevision,
  useConfigurationRevisionCheck,
} from "@/hooks/environment/use-configuration-revision";
import { useConfigurationItemMutations } from "@/hooks/environment/team/use-configuration-item-mutations";
import {
  ENVIRONMENT_CLOUD_QUERY_SCOPE,
  beginEnvironmentCloudRead,
  invalidateEnvironmentReads,
  useEnvironmentCloudOwnRead,
} from "@/hooks/environment/use-environment-cloud";
import {
  useEnvironmentItemsQuery,
  type ItemsPage,
} from "@/hooks/environment/use-environment-items-query";
import {
  SANDBOX_DEFAULTS_KEY,
  SANDBOX_DEFAULTS_KIND,
  useConfigurationSandboxDefaults,
  useSandboxDefaults,
  usePersonalRestingPeriod,
  useSandboxDefaultsLookup,
  type SandboxDefaultsRead,
} from "@/hooks/sandboxes/use-sandbox-defaults";
import type { HostRpcRegistry } from "@/lib/host";
import { HostControlFlowCancelledError } from "@/lib/query/host-query-error-boundary";
import { hostQueryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";

type ScopedHostRequest = (
  method: string,
  params: { readonly environmentId: string },
) => Promise<{ readonly applied: boolean }>;

interface TestAuth {
  readonly listEnvironments: () => Promise<EnvironmentDirectoryResult>;
  readonly environmentCloud: () => EnvironmentCloud;
}

interface TestBinding {
  readonly hostId: string;
  readonly hostClient: {
    readonly request: ScopedHostRequest;
    readonly createRequesterForHostId: () => {
      readonly request: ScopedHostRequest;
    };
  };
  readonly auth: TestAuth | null;
}

const host = vi.hoisted(() => ({ binding: null as TestBinding | null }));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => host.binding,
}));
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "host-a",
  useDerivedEffectiveHostId: () => "host-a",
}));
vi.mock("@/lib/host-error-toast", () => ({ toastFromHostError: vi.fn() }));

const anyFunction: unknown = expect.any(Function);
const STORAGE_POLICY_KIND = "storage_policy";
const SANDBOX_DEFAULTS_FULL_KINDS = [...ITEM_ROUTE_KINDS].sort();
const ITEMS_PATH = /^\/api\/v3\/environments\/([^/]+)\/items$/u;
const ENVIRONMENT_ROUTE = /^\/api\/v3\/environments\/([^/]+)\/(.+)$/u;

const TEAM_COUNT = 8;
const PERSONAL: EnvironmentDescriptor = {
  environmentId: "env-personal",
  ownerKind: "user",
  ownerId: "user-a",
  roomId: "room-personal",
  label: "Personal",
};
const TEAM_NUMBERS = Array.from({ length: TEAM_COUNT }, (_, i) => i + 1);
const DIRECTORY: readonly EnvironmentDescriptor[] = [
  PERSONAL,
  ...TEAM_NUMBERS.map((number): EnvironmentDescriptor => ({
    environmentId: `env-team-${String(number)}`,
    ownerKind: "organization",
    ownerId: `team-${String(number)}`,
    roomId: `room-team-${String(number)}`,
    label: `Team ${String(number)}`,
  })),
];
const TEAMS = TEAM_NUMBERS.map((number) => ({
  teamId: `team-${String(number)}`,
  slug: `team-${String(number)}`,
  avatarUrl: null,
}));

function defaultsOf(cpus: number) {
  return {
    os: "linux" as const,
    cpus,
    memoryMb: 16_384,
    diskMb: 102_400,
    idleMinutes: 30,
    restingMinutes: null,
  };
}

function ready(
  defaults: SandboxConfigurationDefaults | null,
  revision: number | null,
): SandboxDefaultsRead {
  return { kind: "ready", value: { defaults, revision }, refreshing: false };
}

interface ServerRow {
  readonly kind: string;
  readonly key: string;
  readonly value: unknown;
  readonly revision: number;
}

function defaultsRow(cpus: number, revision: number): ServerRow {
  return {
    kind: SANDBOX_DEFAULTS_KIND,
    key: SANDBOX_DEFAULTS_KEY,
    value: defaultsOf(cpus),
    revision,
  };
}

function storageRow(revision: number): ServerRow {
  return {
    kind: STORAGE_POLICY_KIND,
    key: "storage",
    value: { chats: false, idleTaskDays: 14, archivedChatHours: 12 },
    revision,
  };
}

type Answer = EnvironmentTransportAnswer | Promise<EnvironmentTransportAnswer>;

interface ServerState {
  rows: Map<string, readonly ServerRow[]>;
  roles: Map<string, "admin" | "editor" | "viewer">;
  revisions: Map<string, number>;
  /** Answers an items read in place of the rows; `null` leaves it to them. */
  itemsOverride:
    | ((request: EnvironmentTransportRequest, environmentId: string) => Answer)
    | null;
  put: ((environmentId: string) => EnvironmentTransportAnswer) | null;
}

const server: ServerState = {
  rows: new Map(),
  roles: new Map(),
  revisions: new Map(),
  itemsOverride: null,
  put: null,
};
const requests: EnvironmentTransportRequest[] = [];
const scopedHostRequest = vi.fn<ScopedHostRequest>();
const listEnvironments = vi.fn<() => Promise<EnvironmentDirectoryResult>>();
const clients: QueryClient[] = [];

function json(status: number, body: unknown): EnvironmentTransportAnswer {
  return { status, text: JSON.stringify(body) };
}

function authnRow(row: ServerRow) {
  return {
    kind: row.kind,
    key: row.key,
    os: null,
    value: row.value,
    revision: row.revision,
    updatedAt: 1,
    writtenBy: { source: "user", hostId: null, hostName: null },
  };
}

function answerItems(
  request: EnvironmentTransportRequest,
  environmentId: string,
): Answer {
  const override = server.itemsOverride;
  if (override !== null) return override(request, environmentId);
  const kind = new URL(request.url).searchParams.get("kind");
  const rows = server.rows.get(environmentId) ?? [];
  return json(200, {
    items: rows.filter((row) => row.kind === kind).map(authnRow),
  });
}

function route(request: EnvironmentTransportRequest): Answer {
  const match = ENVIRONMENT_ROUTE.exec(new URL(request.url).pathname);
  if (match === null) return json(404, {});
  const environmentId = decodeURIComponent(match[1]);
  const rest = match[2];
  if (request.method === "GET" && rest === "items")
    return answerItems(request, environmentId);
  if (request.method === "GET" && rest === "revision")
    return json(200, {
      revision: String(server.revisions.get(environmentId) ?? 1),
    });
  if (request.method === "GET" && rest === "hosts")
    return json(200, { hosts: [] });
  if (request.method === "GET" && rest === "members") {
    const effectiveRole = server.roles.get(environmentId) ?? "admin";
    return json(200, { viewer: { effectiveRole } });
  }
  if (request.method === "PUT" && server.put !== null)
    return server.put(environmentId);
  return json(404, {});
}

const transport: EnvironmentTransport = (request) => {
  requests.push(request);
  return Promise.resolve(route(request));
};

let signIn: TestSignIn = createTestSignIn("user-a");

const auth: TestAuth = {
  listEnvironments: () => listEnvironments(),
  environmentCloud: () => ({ ...signIn.environmentCloud(), transport }),
};

function bindingWith(authority: TestAuth | null): TestBinding {
  return {
    hostId: "host-a",
    hostClient: {
      request: scopedHostRequest,
      createRequesterForHostId: () => ({ request: scopedHostRequest }),
    },
    auth: authority,
  };
}

beforeEach(() => {
  server.rows = new Map();
  server.roles = new Map();
  server.revisions = new Map();
  server.itemsOverride = null;
  server.put = null;
  requests.length = 0;
  signIn = createTestSignIn("user-a");
  useAuthStore.setState({ shareableTeams: TEAMS });
  listEnvironments
    .mockReset()
    .mockImplementation(() =>
      Promise.resolve({ kind: "ok", list: { environments: [...DIRECTORY] } }),
    );
  scopedHostRequest.mockReset().mockResolvedValue({ applied: true });
  host.binding = bindingWith(auth);
});

afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  host.binding = null;
});

interface Mounted {
  readonly queryClient: QueryClient;
  readonly wrapper: (props: { readonly children: ReactNode }) => ReactNode;
}

function mountClient(): Mounted {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  clients.push(queryClient);
  const wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <QueryClientProvider client={queryClient}>
      {props.children}
    </QueryClientProvider>
  );
  return { queryClient, wrapper };
}

interface ItemRead {
  readonly environmentId: string;
  readonly kind: string;
  readonly request: EnvironmentTransportRequest;
}

/** The items reads sent from the `since`th request on. */
function itemReads(since: number): ItemRead[] {
  return requests.slice(since).flatMap((request) => {
    const url = new URL(request.url);
    const match = ITEMS_PATH.exec(url.pathname);
    if (request.method !== "GET" || match === null) return [];
    return [
      {
        environmentId: decodeURIComponent(match[1]),
        kind: url.searchParams.get("kind") ?? "",
        request,
      },
    ];
  });
}

function kindsOf(reads: readonly ItemRead[]): string[] {
  return reads.map((read) => read.kind).sort();
}

function rowKinds(items: readonly { readonly kind: string }[] | undefined) {
  return (items ?? []).map((item) => item.kind).sort();
}

function firstRequest(
  seen: readonly EnvironmentTransportRequest[],
): EnvironmentTransportRequest {
  const first = seen.at(0);
  if (first === undefined) throw new Error("no request was sent");
  return first;
}

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

async function settled(queryClient: QueryClient): Promise<void> {
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
}

/** A page that draws every item kind, beside the one kind the defaults are. */
const EVERY_KIND_PAGE: ItemsPage = {
  name: "every-kind",
  kinds: ITEM_ROUTE_KINDS,
};

function useFullItems(environmentId: string) {
  return useEnvironmentItemsQuery({
    page: EVERY_KIND_PAGE,
    environmentId,
    enabled: true,
    mapItems: (items) => items,
  });
}

describe("the nine-environment defaults lookup", () => {
  it("reads one defaults item per environment and no other kind", async () => {
    server.rows.set("env-personal", [defaultsRow(2, 1)]);
    server.rows.set("env-team-1", [defaultsRow(4, 1), storageRow(2)]);
    server.rows.set("env-team-2", [defaultsRow(8, 2)]);
    server.rows.set("env-team-3", [storageRow(1)]);
    const { wrapper, queryClient } = mountClient();

    const view = renderHook(() => useSandboxDefaultsLookup(true), { wrapper });

    await waitFor(() => {
      expect(view.result.current("personal")).toEqual(defaultsOf(2));
      expect(view.result.current("team-1")).toEqual(defaultsOf(4));
      expect(view.result.current("team-2")).toEqual(defaultsOf(8));
    });
    await settled(queryClient);
    expect(view.result.current("team-3")).toBeNull();
    const reads = itemReads(0);
    expect(reads.map((read) => read.environmentId).sort()).toEqual(
      DIRECTORY.map((entry) => entry.environmentId).sort(),
    );
    expect(kindsOf(reads)).toEqual(DIRECTORY.map(() => SANDBOX_DEFAULTS_KIND));
  });
});

describe("readers that must send nothing", () => {
  it("reads nothing for a disabled lookup", async () => {
    const { wrapper, queryClient } = mountClient();
    const view = renderHook(() => useSandboxDefaultsLookup(false), { wrapper });

    await settled(queryClient);

    expect(view.result.current("personal")).toBeNull();
    expect(itemReads(0)).toHaveLength(0);
    expect(listEnvironments).not.toHaveBeenCalled();
  });

  it("reads nothing for no environments", async () => {
    const { wrapper, queryClient } = mountClient();
    renderHook(() => useSandboxDefaults([]), { wrapper });

    await settled(queryClient);

    expect(itemReads(0)).toHaveLength(0);
  });

  it.each([
    {
      reader: "no authn client",
      unready: () => {
        host.binding = bindingWith(null);
      },
    },
    {
      reader: "no viewer",
      unready: () => {
        useAuthStore.setState({ profile: null, contextMetadata: null });
      },
    },
    {
      reader: "a signed-out session",
      unready: () => {
        useAuthStore.setState({ status: "signed-out" });
      },
    },
  ])("reads nothing for $reader", async ({ unready }) => {
    unready();
    const { wrapper, queryClient } = mountClient();
    const view = renderHook(() => useSandboxDefaults(["env-1", "env-2"]), {
      wrapper,
    });

    await settled(queryClient);

    expect(view.result.current.get("env-1")).toEqual({ kind: "pending" });
    expect(itemReads(0)).toHaveLength(0);
  });
});

describe("the defaults cache beside a full items cache", () => {
  beforeEach(() => {
    server.rows.set("env-team-1", [defaultsRow(8, 3), storageRow(2)]);
  });

  /** Fresh for a minute, so a reader that found a colliding entry would not read again. */
  function mountFreshClient(): Mounted {
    const mounted = mountClient();
    mounted.queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: 60_000 },
      mutations: { retry: false },
    });
    return mounted;
  }

  it("serves the defaults item when a full items reader mounted first", async () => {
    const { wrapper, queryClient } = mountFreshClient();
    const full = renderHook(() => useFullItems("env-team-1"), { wrapper });
    await waitFor(() => expect(full.result.current.data).toBeDefined());
    expect(kindsOf(itemReads(0))).toEqual(SANDBOX_DEFAULTS_FULL_KINDS);
    const mark = requests.length;

    const defaults = renderHook(() => useSandboxDefaults(["env-team-1"]), {
      wrapper,
    });

    await waitFor(() =>
      expect(defaults.result.current.get("env-team-1")).toEqual(
        ready(defaultsOf(8), 3),
      ),
    );
    await settled(queryClient);
    expect(kindsOf(itemReads(mark))).toEqual([SANDBOX_DEFAULTS_KIND]);
    expect(rowKinds(full.result.current.data)).toEqual([
      SANDBOX_DEFAULTS_KIND,
      STORAGE_POLICY_KIND,
    ]);
  });

  it("serves the full items when a defaults reader mounted first", async () => {
    const { wrapper, queryClient } = mountFreshClient();
    const defaults = renderHook(() => useSandboxDefaults(["env-team-1"]), {
      wrapper,
    });
    await waitFor(() =>
      expect(defaults.result.current.get("env-team-1")).toEqual(
        ready(defaultsOf(8), 3),
      ),
    );
    await settled(queryClient);
    expect(kindsOf(itemReads(0))).toEqual([SANDBOX_DEFAULTS_KIND]);
    const mark = requests.length;

    const full = renderHook(() => useFullItems("env-team-1"), { wrapper });

    await waitFor(() =>
      expect(rowKinds(full.result.current.data)).toEqual([
        SANDBOX_DEFAULTS_KIND,
        STORAGE_POLICY_KIND,
      ]),
    );
    expect(kindsOf(itemReads(mark))).toEqual(SANDBOX_DEFAULTS_FULL_KINDS);
  });
});

describe("rereads of the shared items method", () => {
  async function mountTwoEnvironments() {
    server.rows.set("env-1", [defaultsRow(2, 1)]);
    server.rows.set("env-2", [defaultsRow(4, 1)]);
    const { wrapper, queryClient } = mountClient();
    const view = renderHook(() => useSandboxDefaults(["env-1", "env-2"]), {
      wrapper,
    });
    await waitFor(() => {
      expect(view.result.current.get("env-1")).toEqual(ready(defaultsOf(2), 1));
      expect(view.result.current.get("env-2")).toEqual(ready(defaultsOf(4), 1));
    });
    await settled(queryClient);
    expect(itemReads(0)).toHaveLength(2);
    return { view, queryClient, mark: requests.length };
  }

  it("rereads only the invalidated environment's defaults item", async () => {
    const { view, queryClient, mark } = await mountTwoEnvironments();
    server.rows.set("env-1", [defaultsRow(8, 2)]);

    act(() => {
      invalidateConfigurationReads(queryClient, "env-1", [
        "environment.configuration.items",
      ]);
    });

    await waitFor(() =>
      expect(view.result.current.get("env-1")).toEqual(ready(defaultsOf(8), 2)),
    );
    await settled(queryClient);
    expect(
      itemReads(mark).map((read) => [read.environmentId, read.kind]),
    ).toEqual([["env-1", SANDBOX_DEFAULTS_KIND]]);
  });

  it("rereads only the moved environment's defaults item on a revision move", async () => {
    server.rows.set("env-1", [defaultsRow(2, 1)]);
    server.rows.set("env-2", [defaultsRow(4, 1)]);
    const { wrapper, queryClient } = mountClient();
    const view = renderHook(
      () => {
        useConfigurationRevision("env-1", "team");
        return useSandboxDefaults(["env-1", "env-2"]);
      },
      { wrapper },
    );
    await waitFor(() => {
      expect(view.result.current.get("env-1")).toEqual(ready(defaultsOf(2), 1));
      expect(view.result.current.get("env-2")).toEqual(ready(defaultsOf(4), 1));
    });
    await waitFor(() =>
      expect(
        requests.some((request) => request.url.endsWith("/env-1/revision")),
      ).toBe(true),
    );
    await settled(queryClient);
    const mark = requests.length;
    server.rows.set("env-1", [defaultsRow(16, 3)]);
    server.revisions.set("env-1", 2);

    await act(async () => {
      await invalidateEnvironmentReads(queryClient, [
        "environment.configuration.revision",
      ]);
    });

    await waitFor(() =>
      expect(view.result.current.get("env-1")).toEqual(
        ready(defaultsOf(16), 3),
      ),
    );
    await settled(queryClient);
    expect(
      itemReads(mark).map((read) => [read.environmentId, read.kind]),
    ).toEqual([["env-1", SANDBOX_DEFAULTS_KIND]]);
  });

  it("rereads every mounted environment's defaults item on an environment-wide invalidation", async () => {
    const { queryClient, mark } = await mountTwoEnvironments();

    await act(async () => {
      await invalidateEnvironmentReads(queryClient, [
        "environment.configuration.items",
      ]);
    });

    await settled(queryClient);
    const reads = itemReads(mark);
    expect(reads.map((read) => read.environmentId).sort()).toEqual([
      "env-1",
      "env-2",
    ]);
    expect(kindsOf(reads)).toEqual([
      SANDBOX_DEFAULTS_KIND,
      SANDBOX_DEFAULTS_KIND,
    ]);
  });
});

describe("a revision check beside a full items read", () => {
  /** A page that follows the environment's revision and reads its items. */
  function mountReader(environmentId: string) {
    const { wrapper, queryClient } = mountClient();
    const view = renderHook(
      (current: string) => {
        useConfigurationRevision(current, "personal");
        return {
          items: useFullItems(current).data,
          check: useConfigurationRevisionCheck(),
        };
      },
      { wrapper, initialProps: environmentId },
    );
    return { view, queryClient };
  }

  /** Until the page has had `environmentId`'s revision answered. */
  async function checked(queryClient: QueryClient, environmentId: string) {
    await waitFor(() =>
      expect(
        queryClient
          .getQueryCache()
          .getAll()
          .some(
            (query) =>
              query.state.data !== undefined &&
              query.queryKey.includes("environment.configuration.revision") &&
              JSON.stringify(query.queryKey).includes(`"${environmentId}"`),
          ),
      ).toBe(true),
    );
  }

  /** Holds the first read of each kind; a later one answers `later`. */
  function holdFirstReads(first: ServerRow, later: ServerRow) {
    const held = deferred<void>();
    const asked = new Set<string>();
    server.itemsOverride = (request) => {
      const kind = new URL(request.url).searchParams.get("kind") ?? "";
      const row = asked.has(kind) ? later : first;
      const answer = json(200, {
        items: row.kind === kind ? [authnRow(row)] : [],
      });
      if (asked.has(kind)) return answer;
      asked.add(kind);
      return held.promise.then(() => answer);
    };
    return held;
  }

  it("asks again, on the next check, a first read another computer's save overtook", async () => {
    server.revisions.set("env-1", 2);
    const held = holdFirstReads(storageRow(1), storageRow(2));
    const { view, queryClient } = mountReader("env-1");
    await checked(queryClient, "env-1");
    await act(async () => {
      held.resolve();
      await held.promise;
    });
    await settled(queryClient);
    expect(view.result.current.items?.map((row) => row.revision)).toEqual([1]);

    act(() => view.result.current.check("env-1"));

    await waitFor(() =>
      expect(view.result.current.items?.map((row) => row.revision)).toEqual([
        2,
      ]),
    );
  });

  it("reads each kind once when another account signs in on the open page", async () => {
    server.rows.set("env-1", [storageRow(1)]);
    server.revisions.set("env-2", 5);
    const { view, queryClient } = mountReader("env-1");
    await waitFor(() => expect(view.result.current.items).toBeDefined());
    await checked(queryClient, "env-1");
    await settled(queryClient);
    const mark = requests.length;
    const held = holdFirstReads(storageRow(1), storageRow(1));

    act(() => {
      signIn.switchTo("user-b");
      view.rerender("env-2");
    });
    await checked(queryClient, "env-2");
    await act(async () => {
      held.resolve();
      await held.promise;
    });
    await settled(queryClient);

    expect(
      itemReads(mark)
        .filter((read) => read.environmentId === "env-2")
        .map((read) => read.kind)
        .sort(),
    ).toEqual(SANDBOX_DEFAULTS_FULL_KINDS);
  });
});

describe("an account switch while a defaults read is in flight", () => {
  it("answers each account its own defaults and drops a stale answer, on A to B to A", async () => {
    const era0 = auth.environmentCloud();
    const held = deferred<EnvironmentTransportAnswer>();
    let heldTaken = false;
    server.itemsOverride = (request) => {
      if (request.headers.Authorization === "Bearer bearer-of-user-b")
        return json(200, { items: [authnRow(defaultsRow(16, 1))] });
      if (!heldTaken) {
        heldTaken = true;
        return held.promise;
      }
      return json(200, { items: [authnRow(defaultsRow(8, 2))] });
    };
    const { wrapper } = mountClient();
    const view = renderHook(() => useSandboxDefaults(["env-1"]), { wrapper });
    await waitFor(() => expect(itemReads(0).length).toBeGreaterThan(0));
    const stale = firstRequest(requests);
    expect(stale.headers.Authorization).toBe("Bearer bearer-of-user-a");

    act(() => signIn.switchTo("user-b"));
    await waitFor(() =>
      expect(view.result.current.get("env-1")).toEqual(
        ready(defaultsOf(16), 1),
      ),
    );
    expect(requests.at(-1)?.headers.Authorization).toBe(
      "Bearer bearer-of-user-b",
    );

    act(() => signIn.switchTo("user-a"));
    await waitFor(() =>
      expect(view.result.current.get("env-1")).toEqual(ready(defaultsOf(8), 2)),
    );
    held.resolve(json(200, { items: [authnRow(defaultsRow(2, 1))] }));

    expect(stale.signal.aborted).toBe(true);
    expect(view.result.current.get("env-1")).toEqual(ready(defaultsOf(8), 2));
    const before = requests.length;
    expect(era0.onOriginSignIn()).toBe(false);
    await expect(
      readConfigurationItems(era0, "env-1", [SANDBOX_DEFAULTS_KIND], []),
    ).rejects.toBeInstanceOf(EnvironmentCloudError);
    expect(requests).toHaveLength(before);
  });

  it("drops an in-flight answer whose sign-in ended on same-user re-entry", async () => {
    const held = deferred<EnvironmentTransportAnswer>();
    server.itemsOverride = () => held.promise;
    const { wrapper } = mountClient();
    const view = renderHook(() => useSandboxDefaults(["env-1"]), { wrapper });
    await waitFor(() => expect(itemReads(0).length).toBeGreaterThan(0));
    const request = firstRequest(requests);

    act(() => signIn.reenter());

    expect(request.signal.aborted).toBe(false);
    held.resolve(json(200, { items: [authnRow(defaultsRow(2, 1))] }));
    await waitFor(() =>
      expect(view.result.current.get("env-1")).toEqual({
        kind: "failed",
        retry: anyFunction,
      }),
    );
  });
});

describe("what a defaults read sends", () => {
  it("declares the managed profile capability and hands nothing over", async () => {
    server.rows.set("env-1", [defaultsRow(2, 1)]);
    const { wrapper, queryClient } = mountClient();
    const view = renderHook(() => useSandboxDefaults(["env-1"]), { wrapper });

    await waitFor(() =>
      expect(view.result.current.get("env-1")).toEqual(ready(defaultsOf(2), 1)),
    );
    await settled(queryClient);

    const reads = itemReads(0);
    expect(reads.length).toBeGreaterThan(0);
    for (const read of reads) {
      expect(read.request.headers[CAPABILITIES_HEADER]).toBe(
        MANAGED_PROFILE_IDENTITY_CAPABILITY,
      );
    }
    expect(scopedHostRequest).not.toHaveBeenCalled();
  });
});

describe("cancelling and retrying a defaults read", () => {
  it("aborts the request of a cancelled query", async () => {
    const held = deferred<EnvironmentTransportAnswer>();
    const seen: EnvironmentTransportRequest[] = [];
    server.itemsOverride = (request) => {
      seen.push(request);
      return held.promise;
    };
    const { wrapper, queryClient } = mountClient();
    renderHook(() => useSandboxDefaults(["env-1"]), { wrapper });
    await waitFor(() => expect(seen.length).toBeGreaterThan(0));
    const request = firstRequest(seen);
    expect(request.signal.aborted).toBe(false);

    await act(async () => {
      await queryClient.cancelQueries({
        queryKey: hostQueryKeys.method<
          HostRpcRegistry,
          "environment.configuration.items"
        >(ENVIRONMENT_CLOUD_QUERY_SCOPE, "environment.configuration.items", {
          environmentId: "env-1",
        }),
      });
    });

    expect(request.signal.aborted).toBe(true);
    held.resolve(json(200, { items: [] }));
  });

  it("answers a refusal as failed and reads again on retry", async () => {
    server.itemsOverride = () => json(503, {});
    const { wrapper, queryClient } = mountClient();
    const view = renderHook(() => useSandboxDefaults(["env-1"]), { wrapper });
    await waitFor(() =>
      expect(view.result.current.get("env-1")?.kind).toBe("failed"),
    );
    await settled(queryClient);
    server.itemsOverride = null;
    server.rows.set("env-1", [defaultsRow(8, 4)]);
    const mark = requests.length;
    const failed = view.result.current.get("env-1");
    if (failed?.kind !== "failed") throw new Error("expected a failed read");

    act(() => failed.retry());

    await waitFor(() =>
      expect(view.result.current.get("env-1")).toEqual(ready(defaultsOf(8), 4)),
    );
    expect(kindsOf(itemReads(mark))).toEqual([SANDBOX_DEFAULTS_KIND]);
  });
});

describe("the signed-in person's renewal period", () => {
  it("reads nothing until renewal is offered and stops using the period when it closes", async () => {
    const { wrapper, queryClient } = mountClient();
    const view = renderHook(
      (offered: boolean) => usePersonalRestingPeriod(offered),
      {
        wrapper,
        initialProps: false,
      },
    );
    await settled(queryClient);
    expect(listEnvironments).not.toHaveBeenCalled();
    expect(itemReads(0)).toHaveLength(0);
    expect(view.result.current).toBeUndefined();

    view.rerender(true);
    await waitFor(() => expect(view.result.current).toBe(10080));
    view.rerender(false);
    expect(view.result.current).toBeUndefined();
  });

  it("uses seven days without a Personal item, then picks up Never when the row mounts again", async () => {
    server.rows.set("env-team-1", [defaultsRow(2, 1)]);
    const { wrapper } = mountClient();
    const first = renderHook(() => usePersonalRestingPeriod(true), { wrapper });
    expect(first.result.current).toBeUndefined();
    await waitFor(() => expect(first.result.current).toBe(10080));
    first.unmount();
    server.rows.set("env-personal", [defaultsRow(2, 1)]);
    const next = renderHook(() => usePersonalRestingPeriod(true), { wrapper });
    await waitFor(() => expect(next.result.current).toBe(0));
  });

  it("accepts the largest storable Personal period and ignores one minute more", async () => {
    const { wrapper, queryClient } = mountClient();
    server.rows.set("env-personal", [
      {
        ...defaultsRow(2, 1),
        value: { ...defaultsOf(2), restingMinutes: 2_147_483_647 },
      },
    ]);
    const view = renderHook(() => usePersonalRestingPeriod(true), { wrapper });
    await waitFor(() => expect(view.result.current).toBe(2_147_483_647));

    server.rows.set("env-personal", [
      {
        ...defaultsRow(2, 2),
        value: { ...defaultsOf(2), restingMinutes: 2_147_483_648 },
      },
    ]);
    act(() => {
      invalidateConfigurationReads(queryClient, "env-personal", [
        "environment.configuration.items",
      ]);
    });
    await waitFor(() => expect(view.result.current).toBeUndefined());
  });

  it("reads the signed-in person's finite period", async () => {
    server.rows.set("env-personal", [
      {
        ...defaultsRow(2, 1),
        value: { ...defaultsOf(2), restingMinutes: 43200 },
      },
    ]);
    const view = renderHook(() => usePersonalRestingPeriod(true), {
      wrapper: mountClient().wrapper,
    });
    await waitFor(() => expect(view.result.current).toBe(43200));
  });
});

describe("what authn answers a defaults read", () => {
  it("reads an older authn's missing item route as no defaults", async () => {
    server.itemsOverride = () => json(400, { code: "kind_not_item_route" });
    const view = renderHook(() => useSandboxDefaults(["env-1"]), {
      wrapper: mountClient().wrapper,
    });

    await waitFor(() =>
      expect(view.result.current.get("env-1")).toEqual(ready(null, null)),
    );
  });

  it.each([
    { status: 400, body: { code: "invalid_request" } },
    { status: 401, body: {} },
    { status: 403, body: {} },
    { status: 404, body: { code: "environment_not_found" } },
    { status: 500, body: {} },
  ])("fails a $status answer", async ({ status, body }) => {
    server.itemsOverride = () => json(status, body);
    const view = renderHook(() => useSandboxDefaults(["env-1"]), {
      wrapper: mountClient().wrapper,
    });

    await waitFor(() =>
      expect(view.result.current.get("env-1")).toEqual({
        kind: "failed",
        retry: anyFunction,
      }),
    );
  });

  it.each([
    {
      shape: "a valid row",
      rows: [defaultsRow(8, 7)],
      expected: ready(defaultsOf(8), 7),
    },
    { shape: "no row", rows: [], expected: ready(null, null) },
    {
      shape: "a malformed value",
      rows: [
        {
          kind: SANDBOX_DEFAULTS_KIND,
          key: SANDBOX_DEFAULTS_KEY,
          value: { os: "invalid", cpus: -1 },
          revision: 9,
        },
      ],
      expected: ready(null, 9),
    },
  ])("reads $shape", async ({ rows, expected }) => {
    server.rows.set("env-1", rows);
    const view = renderHook(() => useSandboxDefaults(["env-1"]), {
      wrapper: mountClient().wrapper,
    });

    await waitFor(() =>
      expect(view.result.current.get("env-1")).toEqual(expected),
    );
  });
});

describe("a configuration's defaults after a save", () => {
  function putRequest(cpus: number, revision: number) {
    return {
      environmentId: "env-team-1",
      kind: SANDBOX_DEFAULTS_KIND,
      key: SANDBOX_DEFAULTS_KEY,
      os: null,
      value: { ...defaultsOf(cpus) },
      revision,
      from: null,
    };
  }

  async function mountConfiguration() {
    server.rows.set("env-team-1", [defaultsRow(8, 3)]);
    const { wrapper, queryClient } = mountClient();
    const view = renderHook(
      () => ({
        configuration: useConfigurationSandboxDefaults("team-1"),
        mutations: useConfigurationItemMutations(),
      }),
      { wrapper },
    );
    await waitFor(() =>
      expect(view.result.current.configuration.read).toEqual(
        ready(defaultsOf(8), 3),
      ),
    );
    await settled(queryClient);
    return { view, queryClient, mark: requests.length };
  }

  function expectOnlyDefaultsReread(mark: number): void {
    expect(
      itemReads(mark).map((read) => [read.environmentId, read.kind]),
    ).toEqual([["env-team-1", SANDBOX_DEFAULTS_KIND]]);
    expect(scopedHostRequest).toHaveBeenCalledExactlyOnceWith(
      "environment.readNow",
      { environmentId: "env-team-1" },
    );
  }

  it("rereads only the defaults item after a save", async () => {
    const { view, queryClient, mark } = await mountConfiguration();
    server.put = (environmentId) => {
      server.rows.set(environmentId, [defaultsRow(16, 4)]);
      return json(200, { item: null, replayed: false, revision: 4 });
    };
    let answer: unknown = null;

    await act(async () => {
      answer = await view.result.current.mutations.put.mutateAsync(
        putRequest(16, 3),
      );
    });

    expect(answer).toMatchObject({ outcome: "saved", revision: 4 });
    await waitFor(() =>
      expect(view.result.current.configuration.read).toEqual(
        ready(defaultsOf(16), 4),
      ),
    );
    await settled(queryClient);
    expectOnlyDefaultsReread(mark);
  });

  it("rereads only the defaults item after a conflict", async () => {
    const { view, queryClient, mark } = await mountConfiguration();
    server.put = (environmentId) => {
      server.rows.set(environmentId, [defaultsRow(2, 5)]);
      return json(409, {
        code: "revision_conflict",
        current: authnRow(defaultsRow(2, 5)),
      });
    };
    let answer: unknown = null;

    await act(async () => {
      answer = await view.result.current.mutations.put.mutateAsync(
        putRequest(16, 3),
      );
    });

    expect(answer).toMatchObject({ outcome: "conflict" });
    await waitFor(() =>
      expect(view.result.current.configuration.read).toEqual(
        ready(defaultsOf(2), 5),
      ),
    );
    await settled(queryClient);
    expectOnlyDefaultsReread(mark);
  });

  it("rereads the role and only the defaults item after a forbidden save", async () => {
    const { view, queryClient, mark } = await mountConfiguration();
    expect(view.result.current.configuration.environment?.role).toBe("admin");
    server.roles.set("env-team-1", "viewer");
    server.put = () => json(403, {});
    let answer: unknown = null;

    await act(async () => {
      answer = await view.result.current.mutations.put.mutateAsync(
        putRequest(16, 3),
      );
    });

    expect(answer).toMatchObject({ outcome: "forbidden" });
    await waitFor(() =>
      expect(view.result.current.configuration.environment?.role).toBe(
        "viewer",
      ),
    );
    await settled(queryClient);
    expectOnlyDefaultsReread(mark);
  });
});

describe("own-read preflight and source error boundary", () => {
  const POLICY_METHOD = "environment.configuration.a2aScreeningPolicy.get";

  it("refuses a refetch without a cloud verdict before taking a cloud client from source", async () => {
    const view = renderHook(
      () =>
        useEnvironmentCloudOwnRead({
          method: POLICY_METHOD,
          params: { environmentId: "env-team-1" },
          read: () => Promise.resolve("allowed"),
          enabled: true,
        }),
      { wrapper: mountClient().wrapper },
    );
    await waitFor(() => expect(view.result.current.data).toBe("allowed"));

    const failingSource = vi.fn<() => EnvironmentCloud>(() => {
      throw new Error("source called without cloud verdict");
    });
    act(() => {
      host.binding = bindingWith({
        listEnvironments: () => listEnvironments(),
        environmentCloud: failingSource,
      });
      useAuthStore.setState({ status: "signed-out" });
    });

    let refetchedError: HostRpcError | null = null;
    await act(async () => {
      const outcome = await view.result.current.refetch();
      refetchedError = outcome.error;
    });

    expect(failingSource).not.toHaveBeenCalled();
    expect(refetchedError).toBeInstanceOf(HostRpcError);
    expect(refetchedError).toMatchObject({
      code: "RPC_ERROR",
      requestId: "client-pre-flight",
      method: POLICY_METHOD,
    });
  });

  it("normalizes EnvironmentCloudError and control-flow cancellation thrown while taking source()", async () => {
    host.binding = bindingWith({
      listEnvironments: () => listEnvironments(),
      environmentCloud: () => {
        throw new EnvironmentCloudError("forbidden", "Needs permission.");
      },
    });
    const view = renderHook(
      () =>
        useEnvironmentCloudOwnRead({
          method: POLICY_METHOD,
          params: { environmentId: "env-team-1" },
          read: () => Promise.resolve("unreachable"),
          enabled: true,
        }),
      { wrapper: mountClient().wrapper },
    );
    await waitFor(() => expect(view.result.current.isError).toBe(true));

    expect(view.result.current.error).toBeInstanceOf(HostRpcError);
    expect(view.result.current.error).toMatchObject({
      code: "E_ROLE_FORBIDDEN",
      message: "Needs permission.",
      method: POLICY_METHOD,
    });

    const pending = beginEnvironmentCloudRead(
      () => {
        throw new HostRequestControlFlowError("authority-superseded");
      },
      POLICY_METHOD,
      () => Promise.resolve("unreachable"),
    );
    let rejected: unknown = null;
    try {
      await pending;
    } catch (error) {
      rejected = error;
    }

    expect(rejected).toBeInstanceOf(HostControlFlowCancelledError);
    expect(rejected).toMatchObject({ reason: "authority-superseded" });
  });
});
