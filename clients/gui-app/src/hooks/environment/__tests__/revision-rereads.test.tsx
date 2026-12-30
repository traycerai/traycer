import {
  act,
  cleanup,
  render,
  renderHook,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import {
  notifyManager,
  queryOptions,
  useQueries,
  type QueryKey,
} from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { MCP_SERVER_BODY } from "@traycer-clients/shared/environment/__tests__/environment-cloud-test-support";
import type {
  EnvironmentTransport,
  EnvironmentTransportAnswer,
  EnvironmentTransportRequest,
} from "@traycer-clients/shared/environment/environment-cloud";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { RequestOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { EnvironmentStatusResponseV14 } from "@traycer/protocol/host/environment-schemas";
import {
  configurationItem,
  mountTeamPage,
  personalPoolSource,
  resetTeamPageHarness,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { declaredServer } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import { useConfigurationProfileEnablement } from "@/components/settings/environment/use-configuration-profile-enablement";
import { useServerSwitch } from "@/components/settings/environment/use-server-writes";
import { useConfigurationItemMutations } from "@/hooks/environment/team/use-configuration-item-mutations";
import {
  useEnvironmentSecretAccessSaveMutation,
  useEnvironmentSecretReplaceMutation,
  useEnvironmentSecretValueCreateMutation,
} from "@/hooks/environment/team/use-environment-secret-access";
import { useConfigurationPolicyMutation } from "@/hooks/environment/team/use-policy-query";
import {
  useConfigurationRevision,
  useConfigurationRevisionCheck,
} from "@/hooks/environment/use-configuration-revision";
import {
  ENVIRONMENT_CLOUD_QUERY_SCOPE,
  environmentCloudQuery,
} from "@/hooks/environment/use-environment-cloud";
import { useEnvironmentStatusRead } from "@/hooks/environment/use-environment-reads";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { useCloudProviderKeyScope } from "@/hooks/providers/use-cloud-provider-api-key-query";
import {
  buildEnvironmentClient,
  environmentStatusFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import type { HostRpcRegistry } from "@/lib/host";
import { environmentMutationKeys, hostQueryKeys } from "@/lib/query-keys";
import { cloudProviderKeyKeys } from "@/lib/query-keys/cloud-provider-key-keys";
import { hostOverrideQueryKeys } from "@/lib/query-keys/host-override-keys";

// Personal's id is read from `environment.list` under the signed-in viewer.
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => "user-me",
}));

const VIEWER = "user-me";
/** The environment `personalPoolSource` shows, and a second one. */
const PERSONAL = "env-personal";
const OTHER = "env-other";
const HOST_A = "host-a";
const HOST_B = "host-b";

/*
 * Every list the app keeps of an environment or of a computer. Each is a query
 * under production's own key, answered by the service below with the revision
 * it was asked at, so what a list shows says which changes it has.
 */
const ENVIRONMENT_LISTS = [
  "items",
  "connectors",
  "members",
  "seats",
  "plans",
  "secrets",
  "versions",
  "rotation",
  "hosts",
  "records",
  "environments",
  "notices",
  "summaries",
] as const;
const COMPUTER_LISTS = ["providers", "hostVariables", "guide"] as const;
type ListName =
  | (typeof ENVIRONMENT_LISTS)[number]
  | (typeof COMPUTER_LISTS)[number];

interface Listed {
  readonly environmentRevision: string;
}

/** The secrets list also answers the keys a lost answer is looked for among. */
interface ListedSecrets extends Listed {
  readonly secrets: readonly [];
  readonly removed: readonly [];
}

/** The id the service gives a secret it creates. */
const SECRET_ID = "3f2b0c1e-6a55-4d0e-9a39-1c9d6f0b6a11";

function cloudKey<Method extends keyof HostRpcRegistry & string>(
  method: Method,
  params: RequestOfMethod<HostRpcRegistry, Method>,
): QueryKey {
  return environmentCloudQuery(method, params, VIEWER, []).queryKey;
}

function keyOf(
  environmentId: string,
  list: ListName,
  connectorViewer: string,
): QueryKey {
  const environment = { environmentId };
  const secret = { environmentId, secretId: "sec-1" };
  const keys: Record<ListName, QueryKey> = {
    items: cloudKey("environment.configuration.items", environment),
    connectors: environmentCloudQuery(
      "environment.configuration.mcpServers.list",
      environment,
      connectorViewer,
      [],
    ).queryKey,
    members: cloudKey("environment.members", { ...environment, cursor: null }),
    seats: cloudKey("environment.members.seats", environment),
    plans: cloudKey("environment.plans.list", environment),
    secrets: cloudKey("environment.secrets.list", environment),
    versions: cloudKey("environment.secrets.versions", secret),
    rotation: cloudKey("environment.secrets.rotation", secret),
    hosts: cloudKey("environment.host.list", environment),
    records: cloudProviderKeyKeys.records(VIEWER, 0, environmentId),
    environments: hostQueryKeys.methodScope("any-host", "environment.list"),
    notices: [
      ...hostQueryKeys.scope(ENVIRONMENT_CLOUD_QUERY_SCOPE),
      "environment.notices",
      environment,
      VIEWER,
    ],
    summaries: hostOverrideQueryKeys.summary(environmentId, VIEWER),
    guide: [
      ...hostQueryKeys.method<
        HostRpcRegistry,
        "environment.configuration.guide.get"
      >(HOST_A, "environment.configuration.guide.get", environment),
      VIEWER,
    ],
    providers: hostQueryKeys.methodScope(HOST_A, "providers.list"),
    hostVariables: hostQueryKeys.methodScope(HOST_A, "config.env.list"),
  };
  return keys[list];
}

function json(status: number, body: unknown): EnvironmentTransportAnswer {
  return { status, text: JSON.stringify(body) };
}

const addressBody = z.object({ key: z.string() });
const itemBody = addressBody.extend({ value: z.unknown() });
const policyBody = z.object({ body: z.string() });
const secretBody = z.object({ name: z.string() });

interface Row {
  readonly value: string;
  readonly revision: number;
}

/**
 * One account's environments, each at a revision that every committed change
 * moves by one. Reads answer from the state they were asked at, and any answer
 * can be held or failed.
 */
class Service {
  private readonly revisions = new Map<string, number>();
  private readonly rows = new Map<string, Row>();
  private readonly policies = new Map<string, { body: string; at: number }>();
  private readonly gates = new Map<string, Promise<void>[]>();
  private readonly asked: string[] = [];
  /** Answers every item write with a refusal. */
  refusesWrites = false;
  /** Answers every revision check with a server error. */
  failsChecks = false;
  /** Commits a secret create and then loses its answer. */
  losesSecretAnswers = false;
  private readonly secretNames = new Map<string, string>();
  /** The environment of each revision check, in the order asked. */
  readonly checked: string[] = [];

  revision(environmentId: string): number {
    return this.revisions.get(environmentId) ?? 10;
  }

  private commit(environmentId: string): number {
    const next = this.revision(environmentId) + 1;
    this.revisions.set(environmentId, next);
    return next;
  }

  /** Another computer, or another person, changes something. */
  changeElsewhere(environmentId: string): number {
    return this.commit(environmentId);
  }

  /** Another person saves the row `key` with `value`. */
  saveElsewhere(environmentId: string, key: string, value: string): number {
    const revision = this.commit(environmentId);
    this.rows.set(`${environmentId}/${key}`, {
      value: JSON.stringify({ value }),
      revision,
    });
    return revision;
  }

  /** The next answer for `name` waits for the returned gate. */
  hold(environmentId: string, name: ListName | "revision" | "write") {
    const gate = Promise.withResolvers<void>();
    // A gate failed before anything waits on it is not an unhandled rejection.
    gate.promise.catch(() => undefined);
    const key = `${environmentId}/${name}`;
    this.gates.set(key, [...(this.gates.get(key) ?? []), gate.promise]);
    return gate;
  }

  private async pass(key: string): Promise<void> {
    await this.gates.get(key)?.shift();
  }

  /** A `signal` cancels the read, as it does a request on its way. */
  async read(
    environmentId: string,
    list: ListName,
    signal: AbortSignal | null,
  ): Promise<Listed> {
    const environmentRevision = String(this.revision(environmentId));
    this.asked.push(`${environmentId}/${list}`);
    const passed = this.pass(`${environmentId}/${list}`);
    if (signal === null) {
      await passed;
    } else {
      const aborted = Promise.withResolvers<never>();
      signal.addEventListener("abort", () => aborted.reject(signal.reason));
      await Promise.race([passed, aborted.promise]);
    }
    if (list !== "secrets") return { environmentRevision };
    const listed: ListedSecrets = {
      environmentRevision,
      secrets: [],
      removed: [],
    };
    return listed;
  }

  mark(): number {
    return this.asked.length;
  }

  /** How often each list of `environmentId` was asked since `mark`. */
  since(mark: number, environmentId: string): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const entry of this.asked.slice(mark)) {
      const [asked, list] = entry.split("/");
      if (asked === environmentId) counts[list] = (counts[list] ?? 0) + 1;
    }
    return counts;
  }

  private authnRow(kind: string, key: string, row: Row) {
    const value: unknown = JSON.parse(row.value);
    return {
      kind,
      key,
      os: null,
      value,
      revision: row.revision,
      updatedAt: 1,
      writtenBy: { source: "live", hostId: null, hostName: null },
    };
  }

  private put(
    environmentId: string,
    kind: string,
    body: { key: string; value: unknown },
  ): EnvironmentTransportAnswer {
    const address = `${environmentId}/${body.key}`;
    const value = JSON.stringify(body.value);
    const held = this.rows.get(address);
    const unchanged = held?.value === value;
    const revision = unchanged
      ? this.revision(environmentId)
      : this.commit(environmentId);
    const row = unchanged ? held : { value, revision };
    this.rows.set(address, row);
    return json(200, {
      item: this.authnRow(kind, body.key, row),
      replayed: false,
      revision,
    });
  }

  private async write(
    request: EnvironmentTransportRequest,
    environmentId: string,
    resource: string,
    kind: string,
  ): Promise<EnvironmentTransportAnswer> {
    if (this.refusesWrites) return json(403, {});
    let answer: EnvironmentTransportAnswer;
    if (resource === "policy") {
      const body = policyBody.parse(request.body);
      const held = this.policies.get(environmentId);
      const at =
        held?.body === body.body ? held.at : this.commit(environmentId);
      this.policies.set(environmentId, { body: body.body, at });
      answer = json(200, { policyVersion: String(at) });
    } else if (request.method === "DELETE") {
      const body = addressBody.parse(request.body);
      this.rows.delete(`${environmentId}/${body.key}`);
      answer = json(200, {
        item: null,
        replayed: false,
        revision: this.commit(environmentId),
      });
    } else {
      answer = this.put(environmentId, kind, itemBody.parse(request.body));
    }
    await this.pass(`${environmentId}/write`);
    return answer;
  }

  private writeSecret(
    request: EnvironmentTransportRequest,
    environmentId: string,
  ): EnvironmentTransportAnswer {
    this.commit(environmentId);
    const delivery = { sandboxes: 0, failed: 0 };
    if (request.method === "PATCH") {
      return json(200, {
        rotation: { rotationId: "rot-1", versionId: "ver-2" },
      });
    }
    if (request.method === "PUT") return json(200, { delivery });
    this.secretNames.set(environmentId, secretBody.parse(request.body).name);
    if (this.losesSecretAnswers) {
      throw new Error("The transport did not answer.");
    }
    return json(201, { secretId: SECRET_ID, delivery });
  }

  private secretsList(environmentId: string): EnvironmentTransportAnswer {
    const name = this.secretNames.get(environmentId);
    const row = {
      id: SECRET_ID,
      name,
      kind: "api_key",
      protocol: "https",
      hosts: [],
      currentVersionId: "ver-1",
      updatedAt: 1,
    };
    return json(200, {
      secrets: name === undefined ? [] : [row],
      removed: [],
    });
  }

  /** Stores `body` as the environment's policy, as another person's save does. */
  storePolicyElsewhere(environmentId: string, body: string): number {
    const at = this.commit(environmentId);
    this.policies.set(environmentId, { body, at });
    return at;
  }

  readonly transport: EnvironmentTransport = async (request) => {
    const url = new URL(request.url);
    const [, , , , environmentId, resource, kind] = url.pathname.split("/");
    if (request.method !== "GET") {
      if (resource === "secrets") {
        return this.writeSecret(request, environmentId);
      }
      return this.write(request, environmentId, resource, kind);
    }
    if (resource === "revision") {
      this.checked.push(environmentId);
      const revision = String(this.revision(environmentId));
      await this.pass(`${environmentId}/revision`);
      return this.failsChecks ? json(500, {}) : json(200, { revision });
    }
    // What a create whose answer was lost is settled from.
    if (resource === "secrets") {
      return this.secretsList(environmentId);
    }
    // What the connector switch reads before it writes.
    if (resource === "items") return json(200, { items: [] });
    if (resource === "mcp-servers") {
      return json(200, { servers: [MCP_SERVER_BODY.server] });
    }
    return json(404, {});
  };
}

let service = new Service();
let tick = 0;

beforeEach(() => {
  service = new Service();
  // Two checks answered in one millisecond would read as one.
  tick = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => (tick += 1));
  // An answer reaches the page's effects inside the `act` that delivered it,
  // so a page with nothing left to fetch has nothing left to start.
  notifyManager.setScheduler((notify) => notify());
});

afterEach(() => {
  cleanup();
  resetTeamPageHarness();
  resetNegotiatedManifests();
  vi.restoreAllMocks();
  notifyManager.setScheduler((notify) => setTimeout(notify, 0));
});

/** One window of the app, signed in and talking to {@link Service}. */
function openWindow(
  handlers: MockHandlerMap<HostRpcRegistry>,
): TeamPageHarness {
  const harness = mountTeamPage(personalPoolSource(), {
    "environment.list": () => ({
      environments: [
        {
          environmentId: PERSONAL,
          ownerKind: "user" as const,
          ownerId: VIEWER,
          roomId: "room-personal",
          label: "Personal",
          effectiveRole: "owner" as const,
          kind: "personal" as const,
          hostCount: 1,
          providerHandle: null,
        },
      ],
    }),
    ...handlers,
  });
  const cloud = harness.auth.environmentCloud();
  harness.auth.environmentCloud = () => ({
    ...cloud,
    transport: service.transport,
  });
  return harness;
}

interface PageProps {
  readonly environmentId: string;
  readonly lists: readonly ListName[];
  /** Whether the page follows the environment's revision. */
  readonly follows: boolean;
}

/** What a mounted page hands its test. */
interface Mounted {
  readonly connectorViewer: string;
  readonly lists: ReadonlyArray<{ readonly data: Listed | undefined }>;
  readonly putItem: (
    request: RequestOfMethod<
      HostRpcRegistry,
      "environment.configuration.items.put"
    >,
  ) => Promise<unknown>;
  readonly removeItem: (
    request: RequestOfMethod<
      HostRpcRegistry,
      "environment.configuration.items.delete"
    >,
  ) => Promise<unknown>;
  readonly putPolicy: (
    request: RequestOfMethod<
      HostRpcRegistry,
      "environment.configuration.policy.put"
    >,
  ) => Promise<unknown>;
  readonly check: (environmentId: string) => void;
}

const ALL_LISTS: readonly ListName[] = [...ENVIRONMENT_LISTS];

function page(environmentId: string, lists: readonly ListName[]): PageProps {
  return { environmentId, lists, follows: true };
}

function mountPage(harness: TeamPageHarness, props: PageProps): Page {
  const view = renderHook(
    (current: PageProps) => {
      const { environmentId } = current;
      useConfigurationRevision(
        current.follows ? environmentId : null,
        "personal",
      );
      const connectorViewer = useCloudProviderKeyScope().viewerId;
      const lists = useQueries({
        queries: current.lists.map((list) =>
          queryOptions({
            queryKey: keyOf(environmentId, list, connectorViewer),
            // Of these the app cancels only the secrets list's request, and
            // TanStack counts a read as cancellable once `signal` is touched.
            queryFn: (context) =>
              service.read(
                environmentId,
                list,
                list === "secrets" ? context.signal : null,
              ),
            staleTime: Infinity,
            gcTime: Infinity,
          }),
        ),
      });
      const items = useConfigurationItemMutations();
      const policy = useConfigurationPolicyMutation(
        environmentMutationKeys.configurationPolicyPut(),
      );
      return {
        connectorViewer,
        lists,
        putItem: items.put.mutateAsync,
        removeItem: items.remove.mutateAsync,
        putPolicy: policy.mutateAsync,
        check: useConfigurationRevisionCheck(),
      };
    },
    { wrapper: harness.Wrapper, initialProps: props },
  );
  let shown = props;
  const queries = harness.queryClient;
  const settled = () => waitFor(() => expect(queries.isFetching()).toBe(0));
  const current = () => view.result.current;
  const key = (list: ListName) =>
    keyOf(shown.environmentId, list, current().connectorViewer);
  /** Shows `next`, without waiting for what it reads. */
  const change = (next: PageProps) => {
    shown = next;
    view.rerender(next);
  };
  /** The next poll of the revision, without waiting for what it starts. */
  const poll = () =>
    queries.invalidateQueries({
      queryKey: hostQueryKeys.methodScope(
        ENVIRONMENT_CLOUD_QUERY_SCOPE,
        "environment.configuration.revision",
      ),
    });
  return {
    queries,
    settled,
    current,
    key,
    change,
    poll,
    show: async (next: PageProps) => {
      act(() => change(next));
      await settled();
    },
    /** The revision each list on screen was answered at. */
    shows: (list: ListName): string | undefined => {
      const at = shown.lists.indexOf(list);
      return current().lists[at]?.data?.environmentRevision;
    },
    /** The next poll of the revision, and everything it starts. */
    nextCheck: async () => {
      await act(poll);
      await settled();
    },
  };
}

interface Page {
  readonly queries: TeamPageHarness["queryClient"];
  readonly settled: () => Promise<void>;
  readonly current: () => Mounted;
  readonly key: (list: ListName) => QueryKey;
  readonly change: (next: PageProps) => void;
  readonly poll: () => Promise<void>;
  readonly show: (next: PageProps) => Promise<void>;
  readonly shows: (list: ListName) => string | undefined;
  readonly nextCheck: () => Promise<void>;
}

/** Mounts a page and waits for its lists and first revision check. */
async function openIn(
  harness: TeamPageHarness,
  props: PageProps,
): Promise<Page> {
  const opened = mountPage(harness, props);
  await waitFor(() => {
    expect(opened.queries.isFetching()).toBe(0);
    expect(
      opened.queries.getQueryData(
        cloudKey("environment.configuration.revision", {
          environmentId: props.environmentId,
        }),
      ),
    ).toBeDefined();
  });
  await opened.settled();
  return opened;
}

/** {@link openIn} a window of its own. */
function openPage(props: PageProps): Promise<Page> {
  return openIn(openWindow({}), props);
}

/** Saves the row `key` through the page's own save. */
function put(
  opened: Page,
  key: string,
  value: string,
  revision: number | null,
): Promise<unknown> {
  return opened.current().putItem({
    environmentId: PERSONAL,
    kind: "variable",
    key,
    os: null,
    value: { value },
    revision,
    from: null,
  });
}

/** {@link put}, and every read it starts. */
async function save(
  opened: Page,
  value: string,
  revision: number | null,
): Promise<void> {
  await act(() => put(opened, "NODE_ENV", value, revision));
  await opened.settled();
}

async function remove(opened: Page, revision: number | null): Promise<void> {
  await act(() =>
    opened.current().removeItem({
      environmentId: PERSONAL,
      kind: "variable",
      key: "NODE_ENV",
      os: null,
      revision,
    }),
  );
  await opened.settled();
}

describe("a list never counts as up to date by mistake", () => {
  it("asks again a read that another computer's save overtook", async () => {
    const opened = await openPage(page(PERSONAL, ["items"]));
    const held = service.hold(PERSONAL, "items");
    act(() => {
      void opened.queries.invalidateQueries({ queryKey: opened.key("items") });
    });
    service.changeElsewhere(PERSONAL);
    const mark = service.mark();

    await opened.nextCheck();
    held.resolve();

    expect(service.since(mark, PERSONAL)).toEqual({ items: 1 });
    expect(opened.shows("items")).toBe("11");
  });

  it("leaves alone a read that began once the revision was already known", async () => {
    const opened = await openPage(page(PERSONAL, ["items"]));
    const held = service.hold(PERSONAL, "items");
    const mark = service.mark();
    // The save's own read of the items stays out while the check answers.
    await act(() => put(opened, "NODE_ENV", "new", null));

    await act(opened.poll);
    await act(async () => {
      held.resolve();
      await held.promise;
    });
    await opened.settled();

    expect(service.since(mark, PERSONAL)).toEqual({ items: 1 });
    expect(opened.shows("items")).toBe("11");
  });

  it.each([
    {
      how: "failed",
      lose: async (opened: Page) => {
        const held = service.hold(PERSONAL, "items");
        await act(opened.poll);
        await act(async () => {
          held.reject(new Error("unavailable"));
          await held.promise.catch(() => undefined);
        });
      },
    },
    {
      how: "cancelled",
      lose: async (opened: Page) => {
        const held = service.hold(PERSONAL, "items");
        await act(opened.poll);
        await act(() =>
          opened.queries.cancelQueries({ queryKey: opened.key("items") }),
        );
        held.resolve();
      },
    },
  ])(
    "asks again once, on the next check, a read that $how for the new revision",
    async ({ lose }) => {
      const opened = await openPage(page(PERSONAL, ["items"]));
      service.changeElsewhere(PERSONAL);
      await lose(opened);
      await opened.settled();
      expect(opened.shows("items")).toBe("10");
      const mark = service.mark();

      // The retry fails too: the check after it must not send a third.
      const again = service.hold(PERSONAL, "items");
      again.reject(new Error("unavailable"));
      await opened.nextCheck();
      expect(service.since(mark, PERSONAL)).toEqual({ items: 1 });

      await opened.nextCheck();
      expect(service.since(mark, PERSONAL)).toEqual({ items: 1 });
    },
  );

  it("does not take data written into the cache for a read", async () => {
    const opened = await openPage(page(PERSONAL, ["items"]));
    service.changeElsewhere(PERSONAL);
    service.hold(PERSONAL, "items").reject(new Error("unavailable"));
    await opened.nextCheck();
    act(() => {
      opened.queries.setQueryData(opened.key("items"), {
        environmentRevision: "written by hand",
      });
    });
    const mark = service.mark();

    await opened.nextCheck();

    expect(service.since(mark, PERSONAL)).toEqual({ items: 1 });
    expect(opened.shows("items")).toBe("11");
  });

  it("keeps the newer answer when two saves are answered in reverse order", async () => {
    const opened = await openPage(page(PERSONAL, ["items", "rotation"]));
    const first = service.hold(PERSONAL, "write");
    const mark = service.mark();
    let answered: Promise<unknown> = Promise.resolve();
    act(() => {
      answered = put(opened, "FIRST", "a", null);
    });
    await save(opened, "b", null);
    await act(async () => {
      first.resolve();
      await answered;
    });
    await opened.settled();

    await opened.nextCheck();

    // The answer that skipped a revision proves no range, and the older one
    // takes nothing back: the items are read per save, the rotation once.
    expect(service.since(mark, PERSONAL)).toEqual({ items: 2, rotation: 1 });
  });

  it("is not set back by a check sent before a later save and answered after it", async () => {
    const opened = await openPage(page(PERSONAL, ["items", "rotation"]));
    const mark = service.mark();
    await save(opened, "a", null);
    const slow = service.hold(PERSONAL, "revision");
    act(() => {
      void opened.poll();
    });
    // Not `save`, which would wait for the check this test is holding.
    await act(() => put(opened, "NODE_ENV", "b", 11));
    await act(async () => {
      slow.resolve();
      await slow.promise;
    });
    await opened.settled();

    await opened.nextCheck();

    expect(service.since(mark, PERSONAL)).toEqual({ items: 2 });
  });

  it("proves nothing about one environment with another's saves", async () => {
    const harness = openWindow({});
    // The list of environments is the account's one, shared by both pages.
    const ofEnvironment = ALL_LISTS.filter((list) => list !== "environments");
    const other = await openIn(harness, page(OTHER, ofEnvironment));
    const personal = await openIn(harness, page(PERSONAL, ["items"]));
    await other.nextCheck();
    await save(personal, "a", null);
    // A role changes in the other environment, which now stands at 11 too.
    service.changeElsewhere(OTHER);
    const mark = service.mark();

    await other.nextCheck();

    expect(service.since(mark, OTHER)).toEqual(
      Object.fromEntries(ofEnvironment.map((list) => [list, 1])),
    );
    expect(other.shows("members")).toBe("11");
  });

  it("starts afresh on an environment it goes back to", async () => {
    const opened = await openPage(page(OTHER, ALL_LISTS));
    await opened.show(page(PERSONAL, ["items"]));
    await opened.nextCheck();
    await save(opened, "a", null);
    // A role changes in the other environment, which now stands at 11 too.
    service.changeElsewhere(OTHER);
    const mark = service.mark();

    await opened.show(page(OTHER, ALL_LISTS));
    await opened.nextCheck();

    // The page starts afresh on it, which leaves the two lists of who is where.
    expect(service.since(mark, OTHER)).toEqual(
      Object.fromEntries(
        ALL_LISTS.filter(
          (list) => list !== "hosts" && list !== "environments",
        ).map((list) => [list, 1]),
      ),
    );
    expect(opened.shows("members")).toBe("11");
  });

  it("shows a save in a second window after that window's own check", async () => {
    const first = await openPage(page(PERSONAL, ["items"]));
    const second = await openPage(page(PERSONAL, ["items"]));
    await save(first, "a", null);
    await first.nextCheck();
    expect(second.shows("items")).toBe("10");

    await second.nextCheck();

    expect(second.shows("items")).toBe("11");
  });

  it("asks again a first read that began before a save and landed after it", async () => {
    const opened = await openPage(page(PERSONAL, []));
    const held = service.hold(PERSONAL, "items");
    act(() => opened.change(page(PERSONAL, ["items"])));
    await act(() => put(opened, "NODE_ENV", "a", null));
    await act(async () => {
      held.resolve();
      await held.promise;
    });
    await opened.settled();
    expect(opened.shows("items")).toBe("10");

    await opened.nextCheck();

    expect(opened.shows("items")).toBe("11");
  });

  it.each([
    { label: "nobody else's change", before: false, revision: 10, items: 1 },
    { label: "somebody else's change", before: true, revision: 10, items: 2 },
    {
      label: "no revision of the row",
      before: false,
      revision: null,
      items: 2,
    },
  ])(
    "reads the items $items times for a delete with $label",
    async ({ before, revision, items }) => {
      const opened = await openPage(page(PERSONAL, ["items"]));
      if (before) service.changeElsewhere(PERSONAL);
      const mark = service.mark();

      await remove(opened, revision);
      await opened.nextCheck();

      expect(service.since(mark, PERSONAL)).toEqual({ items });
    },
  );

  it("asks the secrets again after a delete and then a put", async () => {
    const opened = await openPage(page(PERSONAL, ["items", "rotation"]));
    const mark = service.mark();

    await remove(opened, 10);
    await save(opened, "a", null);
    await opened.nextCheck();

    expect(service.since(mark, PERSONAL)).toEqual({ items: 2, rotation: 1 });
  });

  it("asks the secrets again after a put that changed nothing over an older row", async () => {
    service.saveElsewhere(PERSONAL, "NODE_ENV", "a");
    const opened = await openPage(
      page(PERSONAL, ["secrets", "versions", "rotation"]),
    );
    // Somebody else changes a secret; our row stays where it was.
    service.changeElsewhere(PERSONAL);
    const mark = service.mark();

    await save(opened, "a", 11);
    await opened.nextCheck();

    expect(service.since(mark, PERSONAL)).toEqual({
      secrets: 1,
      versions: 1,
      rotation: 1,
    });
  });

  it("asks the secrets again after a put that changed nothing on the row another save moved", async () => {
    const opened = await openPage(
      page(PERSONAL, ["secrets", "versions", "rotation"]),
    );
    // The row now stands one past what is known, and the put names it there.
    service.saveElsewhere(PERSONAL, "NODE_ENV", "a");
    const mark = service.mark();

    await save(opened, "a", 11);
    await opened.nextCheck();

    expect(service.since(mark, PERSONAL)).toEqual({
      secrets: 1,
      versions: 1,
      rotation: 1,
    });
  });
});

/**
 * What an account's save and the check after it read. The account-wide list of
 * environments and the notices are asked on every revision.
 */
const ACCOUNT_SWITCH_READS = {
  items: 1,
  hosts: 1,
  records: 1,
  environments: 1,
  notices: 1,
  summaries: 1,
};

const ACCOUNT_KEY = "claude:work";
const ACCOUNT_ROWS = [
  {
    item: configurationItem({
      kind: "managed_profile",
      key: ACCOUNT_KEY,
      value: {
        name: "Work",
        color: null,
        harnessId: "claude",
        accountIdentity: null,
        needsLink: false,
        enabled: true,
      },
      revision: 10,
    }),
    profileIds: [],
    recordProfileId: null,
  },
];

describe("one read per list after the app's own save", () => {
  it("reads the lists an account switch can show in once, and no others", async () => {
    const opened = await openPage(page(PERSONAL, ALL_LISTS));
    const mark = service.mark();

    await act(() =>
      opened.current().putItem({
        environmentId: PERSONAL,
        kind: "managed_profile",
        key: "claude:work",
        os: null,
        value: { enabled: false },
        revision: null,
        from: null,
      }),
    );
    await opened.settled();
    await opened.nextCheck();

    expect(service.since(mark, PERSONAL)).toEqual(ACCOUNT_SWITCH_READS);
  });

  it("reads each of those lists once for the switch an account row presses", async () => {
    const harness = openWindow({});
    const opened = await openIn(harness, page(PERSONAL, ALL_LISTS));
    const onOutcome = vi.fn();
    const account = renderHook(
      () => useConfigurationProfileEnablement(ACCOUNT_ROWS, onOutcome),
      { wrapper: harness.Wrapper },
    );
    const mark = service.mark();

    act(() => account.result.current.setEnabled(ACCOUNT_KEY, false));
    await waitFor(() => {
      expect(onOutcome).toHaveBeenCalledWith(
        expect.objectContaining({ outcome: "saved" }),
      );
      expect(account.result.current.saving(ACCOUNT_KEY)).toBe(false);
    });
    await opened.settled();
    await opened.nextCheck();

    expect(service.since(mark, PERSONAL)).toEqual(ACCOUNT_SWITCH_READS);
  });

  it("reads the rotation once for another person's change before two quick saves", async () => {
    const opened = await openPage(page(PERSONAL, ["items", "rotation"]));
    service.changeElsewhere(PERSONAL);
    const mark = service.mark();

    await save(opened, "a", null);
    await save(opened, "b", 12);
    await opened.nextCheck();

    expect(service.since(mark, PERSONAL)).toEqual({ items: 2, rotation: 1 });

    await save(opened, "c", 13);
    await opened.nextCheck();

    expect(service.since(mark, PERSONAL)).toEqual({ items: 3, rotation: 1 });
  });

  it.each([
    { answer: "refused", refuses: true, environments: 1 },
    { answer: "stored", refuses: false, environments: undefined },
  ])(
    "reads the account's environments after a $answer put: $environments",
    async ({ refuses, environments }) => {
      const opened = await openPage(page(PERSONAL, ["environments"]));
      service.refusesWrites = refuses;
      const mark = service.mark();

      await save(opened, "a", null);

      expect(service.since(mark, PERSONAL).environments).toBe(environments);
    },
  );

  it("reads the connectors' list once for its switch, and once when the computer reports", async () => {
    const harness = openWindow({});
    const opened = mountPage(harness, page(PERSONAL, ["connectors"]));
    await opened.settled();
    const here = computer(HOST_A);
    await mountReaders(harness, opened, here, ["on"]);
    const server = declaredServer({
      serverId: MCP_SERVER_BODY.server.id,
      name: MCP_SERVER_BODY.server.name,
      item: null,
    });
    const onIssue = vi.fn();
    const connector = renderHook(
      () =>
        useServerSwitch({
          server,
          displayName: server.name,
          fence: null,
          onIssue,
        }),
      {
        wrapper: harness.Wrapper,
      },
    );
    const mark = service.mark();

    act(() => {
      connector.result.current.setServerEnabled(true);
    });
    await waitFor(() => {
      expect(onIssue).toHaveBeenCalledWith(null);
      expect(connector.result.current.switching).toBe(false);
    });
    await opened.settled();
    await opened.nextCheck();
    expect(service.since(mark, PERSONAL)).toEqual({ connectors: 1 });

    await here.reports(opened.queries, { received: 11, applied: 11 });
    await opened.settled();

    expect(service.since(mark, PERSONAL)).toEqual({ connectors: 2 });
  });

  it.each([
    { named: "the revision of the save", behind: false, records: 1 },
    { named: "an older revision", behind: true, records: 2 },
  ])(
    "reads the accounts' list $records times when its answer names $named",
    async ({ behind, records }) => {
      const opened = await openPage(page(PERSONAL, ["records"]));
      const mark = service.mark();
      if (!behind) service.changeElsewhere(PERSONAL);
      // A name or colour is saved, and its save reads the list again.
      await act(() =>
        opened.queries.invalidateQueries({ queryKey: opened.key("records") }),
      );
      if (behind) service.changeElsewhere(PERSONAL);

      await opened.nextCheck();

      expect(service.since(mark, PERSONAL)).toEqual({ records });
    },
  );

  it.each([
    {
      save: "a new text",
      stored: null,
      read: { items: 1 },
    },
    {
      save: "the text already stored",
      stored: "allow nothing",
      read: { items: 2, members: 1, secrets: 1, rotation: 1 },
    },
  ])(
    "reads only what an approval policy save of $save can show in",
    async ({ stored, read }) => {
      const opened = await openPage(
        page(PERSONAL, ["items", "members", "secrets", "rotation"]),
      );
      // Saved by somebody else, at a revision this window has not seen.
      const at =
        stored === null ? null : service.storePolicyElsewhere(PERSONAL, stored);
      const mark = service.mark();

      await act(() =>
        opened.current().putPolicy({
          environmentId: PERSONAL,
          body: "allow nothing",
          policyVersion: at === null ? null : String(at),
        }),
      );
      await opened.settled();
      await opened.nextCheck();

      expect(service.since(mark, PERSONAL)).toEqual(read);
    },
  );

  it("reads the rotation on the first check after slow first reads, and not after the next save", async () => {
    const held = service.hold(PERSONAL, "rotation");
    const opened = mountPage(
      openWindow({}),
      page(PERSONAL, ["items", "rotation"]),
    );
    await waitFor(() => expect(opened.shows("items")).toBe("10"));
    await act(async () => {
      held.resolve();
      await held.promise;
    });
    await opened.settled();
    const first = service.mark();

    await save(opened, "a", null);
    await opened.nextCheck();
    expect(service.since(first, PERSONAL)).toEqual({ items: 1, rotation: 1 });
    const mark = service.mark();

    await save(opened, "b", 11);
    await opened.nextCheck();

    expect(service.since(mark, PERSONAL)).toEqual({ items: 1 });
  });
});

interface Status {
  readonly received: number | null;
  readonly applied: number | null;
}

interface Computer {
  readonly hostId: string;
  readonly client: HostClient<HostRpcRegistry>;
  /** The computer's next status poll reports `status`. */
  readonly reports: (queries: Page["queries"], status: Status) => Promise<void>;
}

function computer(hostId: string): Computer {
  let status: EnvironmentStatusResponseV14 = statusOf({
    received: 10,
    applied: 10,
  });
  const { client } = buildEnvironmentClient({
    hostId,
    handlers: { "environment.status": () => status },
  });
  recordNegotiatedHostManifest(hostId, {
    "environment.status": { major: 1, minor: 1 },
  });
  return {
    hostId,
    client,
    reports: async (queries, next) => {
      status = statusOf(next);
      await act(() =>
        queries.invalidateQueries({
          queryKey: hostQueryKeys.methodScope(hostId, "environment.status"),
        }),
      );
    },
  };
}

function statusOf(status: Status): EnvironmentStatusResponseV14 {
  return environmentStatusFixture({
    principal: { kind: "personal" },
    receivedRevision: status.received,
    appliedRevision: status.applied,
  });
}

/**
 * What reads a computer's status: the status hook, switched on or off, or
 * another query of the same answer that does nothing with it.
 */
type ReaderKind = "on" | "off" | "another query";

function StatusReader(props: {
  readonly computer: Computer;
  readonly enabled: boolean;
}): ReactNode {
  useEnvironmentStatusRead(
    props.computer.client,
    props.computer.hostId,
    props.enabled,
  );
  return null;
}

function StatusQuery(props: { readonly computer: Computer }): ReactNode {
  useHostQuery<HostRpcRegistry, "environment.status">({
    cacheKeyIdentity: undefined,
    client: props.computer.client,
    method: "environment.status",
    params: {},
    options: {},
  });
  return null;
}

async function mountReaders(
  harness: TeamPageHarness,
  opened: Page,
  of: Computer,
  readers: readonly ReaderKind[],
) {
  const mounted = readers.map((reader, position) => ({
    reader,
    name: `${reader} ${String(position)}`,
  }));
  const view = render(
    <>
      {mounted.map(({ reader, name }) =>
        reader === "another query" ? (
          <StatusQuery key={name} computer={of} />
        ) : (
          <StatusReader key={name} computer={of} enabled={reader === "on"} />
        ),
      )}
    </>,
    { wrapper: harness.Wrapper },
  );
  await opened.settled();
  return view;
}

const COMPUTER_PAGE: readonly ListName[] = [
  "items",
  "connectors",
  "secrets",
  "versions",
  "providers",
  "hostVariables",
  "guide",
];

/** What a computer's report alone can have moved. */
const COMPUTER_REPORT = {
  providers: 1,
  hostVariables: 1,
  secrets: 1,
  versions: 1,
};

/** The environment's lists a reader of the status asks again. */
const REPORTED_BY_COMPUTERS = { connectors: 1, guide: 1 };

async function openComputerPage(props: PageProps) {
  const harness = openWindow({});
  const opened = mountPage(harness, props);
  await opened.settled();
  return { harness, opened };
}

describe("a computer's status moves", () => {
  it.each([
    { moved: "both numbers", to: { received: 11, applied: 11 } },
    { moved: "the applied number alone", to: { received: 10, applied: 11 } },
  ])(
    "reads its lists once each for any number of readers when it moves $moved",
    async ({ to }) => {
      const { harness, opened } = await openComputerPage(
        page(PERSONAL, COMPUTER_PAGE),
      );
      const here = computer(HOST_A);
      await mountReaders(harness, opened, here, ["on", "on", "on", "off"]);
      const mark = service.mark();

      await here.reports(opened.queries, to);
      await opened.settled();

      expect(service.since(mark, PERSONAL)).toEqual({
        ...COMPUTER_REPORT,
        ...REPORTED_BY_COMPUTERS,
      });
    },
  );

  it.each([
    {
      readers: ["off", "another query"] as const,
      read: COMPUTER_REPORT,
    },
    {
      readers: ["off", "on", "another query"] as const,
      read: { ...COMPUTER_REPORT, ...REPORTED_BY_COMPUTERS },
    },
  ])(
    "acts on a status another query brings in, with readers $readers",
    async ({ readers, read }) => {
      const { harness, opened } = await openComputerPage(
        page(PERSONAL, COMPUTER_PAGE),
      );
      const here = computer(HOST_A);
      await mountReaders(harness, opened, here, readers);
      const mark = service.mark();

      await here.reports(opened.queries, { received: 10, applied: 11 });
      await opened.settled();

      expect(service.since(mark, PERSONAL)).toEqual(read);
    },
  );

  it.each([
    { failed: "the items read", checkFails: false },
    { failed: "the revision check and the items read", checkFails: true },
  ])(
    "asks again at applied, on a page without the poll, when $failed failed at received",
    async ({ checkFails }) => {
      const { harness, opened } = await openComputerPage({
        environmentId: PERSONAL,
        lists: ["items"],
        follows: false,
      });
      const here = computer(HOST_A);
      await mountReaders(harness, opened, here, ["on"]);
      service.changeElsewhere(PERSONAL);
      service.failsChecks = checkFails;
      service.hold(PERSONAL, "items").reject(new Error("unavailable"));
      await here.reports(opened.queries, { received: 11, applied: 10 });
      await waitFor(() =>
        expect(opened.queries.getQueryState(opened.key("items"))?.status).toBe(
          "error",
        ),
      );
      await opened.settled();
      service.failsChecks = false;
      const mark = service.mark();

      await here.reports(opened.queries, { received: 11, applied: 11 });
      await waitFor(() => expect(opened.shows("items")).toBe("11"));
      await opened.settled();

      expect(service.since(mark, PERSONAL)).toEqual({ items: 1 });
    },
  );

  it("asks the revision once at applied, and no list again, when nothing failed", async () => {
    const { harness, opened } = await openComputerPage({
      environmentId: PERSONAL,
      lists: COMPUTER_PAGE,
      follows: false,
    });
    const here = computer(HOST_A);
    await mountReaders(harness, opened, here, ["on"]);
    service.changeElsewhere(PERSONAL);
    await here.reports(opened.queries, { received: 11, applied: 10 });
    await opened.settled();
    const mark = service.mark();
    const checks = service.checked.length;

    await here.reports(opened.queries, { received: 11, applied: 11 });
    await opened.settled();

    expect(service.checked.slice(checks)).toEqual([PERSONAL]);
    expect(service.since(mark, PERSONAL)).toEqual({
      ...COMPUTER_REPORT,
      ...REPORTED_BY_COMPUTERS,
    });
  });

  it("checks no environment that is off screen, and leaves its secret reads to be read again", async () => {
    const { harness, opened } = await openComputerPage({
      environmentId: OTHER,
      lists: ["secrets", "versions", "rotation"],
      follows: false,
    });
    await opened.show({
      environmentId: PERSONAL,
      lists: ["items"],
      follows: false,
    });
    const here = computer(HOST_A);
    await mountReaders(harness, opened, here, ["on"]);
    const mark = service.mark();
    const checks = service.checked.length;

    await here.reports(opened.queries, { received: 11, applied: 11 });
    await opened.settled();

    expect(service.checked.slice(checks)).toEqual([PERSONAL]);
    expect(service.since(mark, OTHER)).toEqual({});

    await opened.show({
      environmentId: OTHER,
      lists: ["secrets", "versions", "rotation"],
      follows: false,
    });

    expect(service.since(mark, OTHER)).toEqual({
      secrets: 1,
      versions: 1,
      rotation: 1,
    });
  });

  it("leaves the work to the later of two checks", async () => {
    const { harness, opened } = await openComputerPage({
      environmentId: PERSONAL,
      lists: ["items"],
      follows: false,
    });
    const here = computer(HOST_A);
    const there = computer(HOST_B);
    await mountReaders(harness, opened, here, ["on"]);
    await mountReaders(harness, opened, there, ["on"]);
    const first = service.hold(PERSONAL, "revision");
    const mark = service.mark();

    await here.reports(opened.queries, { received: 11, applied: 10 });
    await there.reports(opened.queries, { received: 11, applied: 10 });
    await act(async () => {
      first.resolve();
      await first.promise;
    });
    await opened.settled();

    expect(service.since(mark, PERSONAL)).toEqual({ items: 1 });
  });

  it("acts on a second stop of a computer that shared again while nobody looked", async () => {
    const { harness, opened } = await openComputerPage(
      page(PERSONAL, ["providers"]),
    );
    const here = computer(HOST_A);
    const stopped = { received: null, applied: null };
    const first = await mountReaders(harness, opened, here, ["on"]);
    await here.reports(opened.queries, stopped);
    await opened.settled();
    first.unmount();
    // It shares again, and by the next look the old answer is long gone.
    opened.queries.removeQueries({
      queryKey: hostQueryKeys.methodScope(HOST_A, "environment.status"),
    });
    await here.reports(opened.queries, { received: 10, applied: 10 });
    await mountReaders(harness, opened, here, ["on"]);
    const mark = service.mark();

    await here.reports(opened.queries, stopped);
    await opened.settled();

    expect(service.since(mark, PERSONAL)).toEqual({ providers: 1 });
  });
});

describe("a caller waiting on the secrets list while it is asked again", () => {
  /** What `secret-details-status.ts` does: awaits the list itself. */
  function fetchSecrets(opened: Page): Promise<Listed> {
    return opened.queries.fetchQuery({
      queryKey: opened.key("secrets"),
      queryFn: () => service.read(PERSONAL, "secrets", null),
      staleTime: 0,
      gcTime: Infinity,
    });
  }

  it("gets the new list when the list is on screen", async () => {
    const opened = await openPage(page(PERSONAL, ["secrets"]));
    const held = service.hold(PERSONAL, "secrets");
    const waiting = fetchSecrets(opened);
    service.changeElsewhere(PERSONAL);

    await opened.nextCheck();
    held.resolve();

    await expect(waiting).resolves.toMatchObject({
      environmentRevision: "11",
    });
  });

  it("gets that read's own answer off screen, and the list stays marked", async () => {
    const opened = await openPage(page(PERSONAL, ["secrets"]));
    await opened.show(page(PERSONAL, []));
    service.changeElsewhere(PERSONAL);
    const held = service.hold(PERSONAL, "secrets");
    const waiting = fetchSecrets(opened);
    service.changeElsewhere(PERSONAL);

    await act(opened.poll);
    await act(async () => {
      held.resolve();
      await waiting;
    });
    await opened.settled();

    await expect(waiting).resolves.toMatchObject({
      environmentRevision: "11",
    });
    expect(opened.queries.getQueryState(opened.key("secrets"))).toMatchObject({
      isInvalidated: true,
    });
  });

  it("leaves the list old and marked when the page closes on its new read", async () => {
    const opened = await openPage(page(PERSONAL, ["secrets"]));
    service.changeElsewhere(PERSONAL);
    service.hold(PERSONAL, "secrets");
    await act(opened.poll);
    const key = opened.key("secrets");
    expect(opened.queries.getQueryState(key)?.fetchStatus).toBe("fetching");

    await opened.show(page(PERSONAL, []));

    expect(opened.queries.getQueryData(key)).toMatchObject({
      environmentRevision: "10",
    });
    expect(opened.queries.getQueryState(key)).toMatchObject({
      isInvalidated: true,
    });
    const mark = service.mark();
    await opened.show(page(PERSONAL, ["secrets"]));
    expect(service.since(mark, PERSONAL)).toEqual({ secrets: 1 });
    expect(opened.shows("secrets")).toBe("11");
  });

  it("gets a first read's own answer, and the list is asked again after it", async () => {
    const opened = await openPage(page(PERSONAL, []));
    const held = service.hold(PERSONAL, "secrets");
    act(() => opened.change(page(PERSONAL, ["secrets"])));
    const waiting = fetchSecrets(opened);
    service.changeElsewhere(PERSONAL);

    await act(opened.poll);
    await act(async () => {
      held.resolve();
      await waiting;
    });
    await opened.settled();

    await expect(waiting).resolves.toMatchObject({
      environmentRevision: "10",
    });
    expect(opened.shows("secrets")).toBe("11");
  });
});

describe("a revision check that fails", () => {
  it("asks every list it stands for", async () => {
    const opened = mountPage(openWindow({}), {
      environmentId: PERSONAL,
      lists: ALL_LISTS,
      follows: false,
    });
    await opened.settled();
    service.failsChecks = true;
    const mark = service.mark();

    act(() => opened.current().check(PERSONAL));

    await waitFor(() => {
      expect(service.since(mark, PERSONAL)).toEqual(
        Object.fromEntries(ALL_LISTS.map((list) => [list, 1])),
      );
    });
  });
});

/** The Secrets page's saves, through the hooks its forms press. */
interface SecretWrites {
  readonly add: () => Promise<unknown>;
  readonly replace: () => Promise<unknown>;
  readonly saveLimits: () => Promise<unknown>;
}

async function openSecretsPage() {
  const harness = openWindow({});
  const opened = await openIn(
    harness,
    page(PERSONAL, ["secrets", "versions", "rotation"]),
  );
  const writes = renderHook(
    (): SecretWrites => {
      const create = useEnvironmentSecretValueCreateMutation(
        PERSONAL,
        () => "value",
      );
      const replace = useEnvironmentSecretReplaceMutation(
        PERSONAL,
        () => "value",
      );
      const limits = useEnvironmentSecretAccessSaveMutation(PERSONAL);
      return {
        add: () =>
          create.mutateAsync({
            name: "API_KEY",
            valueId: Symbol("draft"),
            destinationPatterns: ["api.stripe.com"],
          }),
        replace: () =>
          replace.mutateAsync({
            secretId: SECRET_ID,
            expectedVersionId: "ver-1",
          }),
        saveLimits: () =>
          limits.mutateAsync({
            secretId: SECRET_ID,
            accessRevision: 1,
            destinationPatterns: ["api.stripe.com"],
          }),
      };
    },
    { wrapper: harness.Wrapper },
  );
  return { opened, writes: () => writes.result.current };
}

const EACH_SECRET_READ_ONCE = { secrets: 1, versions: 1, rotation: 1 };
const EACH_SECRET_READ_TWICE = { secrets: 2, versions: 2, rotation: 2 };

describe("the secrets lists after a secret is saved", () => {
  it.each([
    {
      save: "adding a secret",
      press: (writes: SecretWrites) => writes.add(),
      answered: { kind: "created" },
    },
    {
      save: "replacing its value",
      press: (writes: SecretWrites) => writes.replace(),
      answered: { outcome: "accepted" },
    },
  ])(
    "reads each once for $save, the next check included",
    async ({ press, answered }) => {
      const { opened, writes } = await openSecretsPage();
      const mark = service.mark();

      const outcome = await act(() => press(writes()));
      await opened.settled();
      await opened.nextCheck();

      expect(outcome).toMatchObject(answered);
      expect(service.since(mark, PERSONAL)).toEqual(EACH_SECRET_READ_ONCE);
    },
  );

  it("reads them again at a check that finds somebody else's change after the save", async () => {
    const { opened, writes } = await openSecretsPage();
    const mark = service.mark();

    await act(() => writes().add());
    await opened.settled();
    service.changeElsewhere(PERSONAL);
    await opened.nextCheck();

    expect(service.since(mark, PERSONAL)).toEqual(EACH_SECRET_READ_TWICE);
  });

  it("reads them at the check after a create whose answer was lost", async () => {
    const { opened, writes } = await openSecretsPage();
    service.losesSecretAnswers = true;
    const mark = service.mark();

    const outcome = await act(() => writes().add());
    await opened.settled();

    // The list it was asked about says it went through.
    expect(outcome).toEqual({
      kind: "created",
      secretId: SECRET_ID,
      delivery: null,
    });
    expect(service.since(mark, PERSONAL)).toEqual({});

    await opened.nextCheck();

    expect(service.since(mark, PERSONAL)).toEqual(EACH_SECRET_READ_ONCE);
  });

  it("reads them again at the check after a limits save, whose answer proves no revision", async () => {
    const { opened, writes } = await openSecretsPage();
    const mark = service.mark();

    await act(() => writes().saveLimits());
    await opened.settled();
    await opened.nextCheck();

    expect(service.since(mark, PERSONAL)).toEqual(EACH_SECRET_READ_TWICE);
  });
});
