import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useContext, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetHostConnectionRegistryForTest } from "@traycer-clients/shared/host-client/host-connection-registry";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  FakeStreamClient,
  type FakeStreamSession,
} from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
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
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import type { ThisComputer } from "@/components/settings/move/this-computer";
import { useMoveAskHoldsAnnouncements } from "@/components/settings/move/use-move-ask-holds-announcements";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { useProvidersListForClient } from "@/hooks/providers/use-providers-list-query";
import { useSandboxDefaults } from "@/hooks/sandboxes/use-sandbox-defaults";
import {
  buildEnvironmentClient,
  environmentStatusFixture,
  environmentStatusPollLanes,
} from "@/lib/environment/__tests__/environment-test-support";
import type { HostRpcRegistry } from "@/lib/host";
import { StreamRuntimeContext } from "@/lib/host/stream-runtime-context";
import { hostQueryKeys } from "@/lib/query-keys";
import { ProvidersChangedStreamMount } from "@/providers/providers-changed-stream-mount";

const HOST_ID = "local-host";
const PERSONAL_ID = "env-personal";
const LONG_MS = 10 * 60_000;
/** Time for a few reads that wait for each other: far less than any poll. */
const READS_IN_A_ROW_MS = 50;

const NOT_MOVED = environmentStatusFixture({
  planes: { records: "local", broker: "local", room: "local" },
});
const MOVED = environmentStatusFixture({
  planes: { records: "moved", broker: "moved", room: "moved" },
});
const MOVING = environmentStatusFixture({
  planes: { records: "local", broker: "local", room: "local" },
  setup: { stage: "moving_settings", state: "running" },
});

let computer: ThisComputer = {
  hostId: null,
  hostName: "this computer",
  client: null,
};

vi.mock("@/hooks/host/use-reactive-local-host-id", () => ({
  useReactiveLocalHostId: () => computer.hostId,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-client-for-host-id")
  >()),
  useHostClientForHostId: () => computer.client,
  useHostDirectoryEntryForHostId: () => null,
}));
vi.mock("@/hooks/auth/use-registered-hosts-query", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/auth/use-registered-hosts-query")
  >()),
  useRegisteredHosts: () => ({ data: { hosts: [] } }),
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => "user-me",
}));
vi.mock("@/hooks/host/use-surface-host-stream-binding", () => ({
  useSurfaceHostStreamBinding: () => useContext(StreamRuntimeContext),
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  resetTeamPageHarness();
  resetNegotiatedManifests();
  resetHostConnectionRegistryForTest();
  computer = { hostId: null, hostName: "this computer", client: null };
});

function serveThisComputer(handlers: MockHandlerMap<HostRpcRegistry>): void {
  recordNegotiatedHostManifest(HOST_ID, {
    "environment.status": { major: 1, minor: 1 },
  });
  const { client } = buildEnvironmentClient({ hostId: HOST_ID, handlers });
  computer = { hostId: HOST_ID, hostName: "This computer", client };
}

/** One of the two announcement toasts, which are mounted as long as the window is. */
function Toast(props: { readonly name: string }): ReactNode {
  const held = useMoveAskHoldsAnnouncements(true);
  return <p data-testid={props.name}>{held ? "held" : "released"}</p>;
}

function WindowOver(props: {
  readonly stream: FakeStreamClient;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <StreamRuntimeContext
      value={{ wsStreamClient: props.stream, hostId: HOST_ID, retain: null }}
    >
      <ProvidersChangedStreamMount />
      <Toast name="first" />
      <Toast name="second" />
      {props.children}
    </StreamRuntimeContext>
  );
}

function session(stream: FakeStreamClient): FakeStreamSession {
  const latest = stream.sessions.at(-1);
  if (latest === undefined) throw new Error("no providers.changed stream");
  return latest;
}

function statusChanged(stream: FakeStreamClient): void {
  act(() => {
    session(stream).emit(
      { kind: "environmentStatusChanged", hasBinaryPayload: false },
      null,
    );
  });
}

/** A screen that shows this computer's providers and shared variables. */
function ProvidersAndVariables(): ReactNode {
  const { client } = computer;
  useProvidersListForClient(client, { enabled: true, subscribed: true });
  const variables = useHostQuery<HostRpcRegistry, "config.env.list">({
    cacheKeyIdentity: undefined,
    client,
    method: "config.env.list",
    params: {},
    options: {},
  });
  return (
    <p data-testid="variable">{variables.data?.entries.at(0)?.value ?? ""}</p>
  );
}

/** What a host that announces its status does with a new subscription. */
function subscribed(stream: FakeStreamClient): void {
  act(() => session(stream).emitStatus("open"));
  statusChanged(stream);
}

function pass(ms: number): Promise<unknown> {
  return act(() => vi.advanceTimersByTimeAsync(ms));
}

describe("this computer's settings status, as the announcement toasts read it", () => {
  const { steady, moveRunning } = environmentStatusPollLanes();
  const read = vi.fn<() => Promise<EnvironmentStatusResponseV14>>();
  let queryClient: QueryClient;

  beforeEach(() => {
    vi.useFakeTimers();
    read.mockReset().mockResolvedValue(NOT_MOVED);
    serveThisComputer({ "environment.status": read });
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: 60_000 } },
    });
  });

  function windowOver(stream: FakeStreamClient): ReactNode {
    return (
      <QueryClientProvider client={queryClient}>
        <WindowOver stream={stream}>{null}</WindowOver>
      </QueryClientProvider>
    );
  }

  /** The reads the host answered to `cause` and while `ms` passed after it. */
  async function readsAfter(cause: () => void, ms: number): Promise<number> {
    const before = read.mock.calls.length;
    cause();
    await pass(ms);
    return read.mock.calls.length - before;
  }

  function readsWithin(ms: number): Promise<number> {
    return readsAfter(() => undefined, ms);
  }

  it("is not asked for again while the host announces its changes and none comes", async () => {
    const stream = new FakeStreamClient(false);
    render(windowOver(stream));
    await pass(0);
    subscribed(stream);
    await pass(0);
    expect(read).toHaveBeenCalledTimes(2);

    expect(await readsWithin(LONG_MS)).toBe(0);
  });

  it.each([
    ["before the stream has opened", () => undefined],
    [
      "from a host that announces provider changes only",
      (stream: FakeStreamClient) => {
        act(() => {
          session(stream).emitStatus("open");
          session(stream).emit(
            {
              kind: "changed",
              providerId: "codex",
              hasBinaryPayload: false,
            },
            null,
          );
        });
      },
    ],
  ])("is asked for every 5 seconds %s", async (_when, connect) => {
    const stream = new FakeStreamClient(false);
    render(windowOver(stream));
    await pass(0);
    connect(stream);
    await pass(0);

    expect(steady.initialDelayMs).toBe(5_000);
    expect(await readsWithin(6 * 5_000)).toBe(6);
  });

  it("is asked for every 5 seconds while the stream is broken, until the host is heard again", async () => {
    const stream = new FakeStreamClient(false);
    render(windowOver(stream));
    await pass(0);
    subscribed(stream);
    await pass(0);

    act(() => session(stream).emitStatus("reconnecting"));
    expect(await readsWithin(3 * 5_000)).toBe(3);
    act(() => session(stream).emitStatus("open"));
    expect(await readsWithin(3 * 5_000)).toBe(3);

    expect(await readsAfter(() => statusChanged(stream), 0)).toBe(1);
    expect(await readsWithin(LONG_MS)).toBe(0);
  });

  it("is asked for every 5 seconds over a new connection that has announced nothing yet", async () => {
    const stream = new FakeStreamClient(false);
    const view = render(windowOver(stream));
    await pass(0);
    subscribed(stream);
    await pass(0);

    view.rerender(windowOver(new FakeStreamClient(false)));

    expect(await readsWithin(3 * 5_000)).toBe(3);
  });

  it("is asked for again after a failed read, until one succeeds", async () => {
    const stream = new FakeStreamClient(false);
    render(windowOver(stream));
    await pass(0);
    subscribed(stream);
    await pass(0);

    read.mockRejectedValueOnce(new Error("The status read failed."));
    expect(await readsAfter(() => statusChanged(stream), 0)).toBe(1);

    expect(await readsWithin(5_000)).toBe(1);
    expect(await readsWithin(LONG_MS)).toBe(0);
  });

  it("follows a running move on the move's own clock, to its end", async () => {
    const stream = new FakeStreamClient(false);
    read.mockResolvedValue(MOVING);
    render(windowOver(stream));
    await pass(0);
    subscribed(stream);
    await pass(0);

    expect(moveRunning.maxDelayMs).toBeLessThan(steady.initialDelayMs);
    expect(await readsWithin(moveRunning.maxDelayMs)).toBeGreaterThan(0);

    read.mockResolvedValue(MOVED);
    expect(await readsWithin(moveRunning.maxDelayMs)).toBe(1);
    expect(await readsWithin(LONG_MS)).toBe(0);
  });

  it.each([
    ["with the window in front", () => undefined],
    [
      "after a return by keyboard that the window is not told of, the focus being inside a browser tile",
      () => {
        act(() => {
          window.dispatchEvent(new Event("blur"));
        });
      },
    ],
  ])(
    "shows settings moved on another computer at once %s",
    async (_when, leaveTheWindow) => {
      const stream = new FakeStreamClient(false);
      render(windowOver(stream));
      await pass(0);
      subscribed(stream);
      await pass(0);
      leaveTheWindow();
      expect(screen.getByTestId("first").textContent).toBe("held");

      read.mockResolvedValue(MOVED);
      statusChanged(stream);
      await pass(0);

      expect(screen.getByTestId("first").textContent).toBe("released");
      expect(screen.getByTestId("second").textContent).toBe("released");
    },
  );

  it("reads the providers and shared variables again at once when they changed on another computer", async () => {
    const stream = new FakeStreamClient(false);
    const providers = vi.fn(() => ({ providers: [], native: null }));
    let value = "before";
    serveThisComputer({
      "environment.status": read,
      "providers.list": providers,
      "config.env.list": () => ({ entries: [{ key: "REGION", value }] }),
    });
    render(
      <QueryClientProvider client={queryClient}>
        <WindowOver stream={stream}>
          <ProvidersAndVariables />
        </WindowOver>
      </QueryClientProvider>,
    );
    await pass(0);
    subscribed(stream);
    await pass(0);
    expect(screen.getByTestId("variable").textContent).toBe("before");
    const providerReads = providers.mock.calls.length;

    value = "after";
    read.mockResolvedValue({
      ...NOT_MOVED,
      receivedRevision: 2,
      appliedRevision: 2,
    });
    statusChanged(stream);
    // The status first, then what it says has moved.
    await pass(READS_IN_A_ROW_MS);

    expect(screen.getByTestId("variable").textContent).toBe("after");
    expect(providers.mock.calls.length).toBeGreaterThan(providerReads);
  });

  /** The host answers the next reads one by one, when told to. */
  function holdReads(): Array<(status: EnvironmentStatusResponseV14) => void> {
    const answers: Array<(status: EnvironmentStatusResponseV14) => void> = [];
    read.mockReset().mockImplementation(
      () =>
        new Promise((resolve) => {
          answers.push(resolve);
        }),
    );
    return answers;
  }

  /** A long run of changes during the held read: its answer shows, then one more read follows. */
  async function expectOneReadMore(
    stream: FakeStreamClient,
    answers: ReadonlyArray<(status: EnvironmentStatusResponseV14) => void>,
  ): Promise<void> {
    for (let change = 0; change < 40; change += 1) {
      statusChanged(stream);
      await pass(100);
    }
    expect(answers).toHaveLength(1);

    answers[0](MOVED);
    await pass(0);
    expect(screen.getByTestId("first").textContent).toBe("released");
    expect(answers).toHaveLength(2);

    answers[1](NOT_MOVED);
    await pass(0);
    expect(screen.getByTestId("first").textContent).toBe("held");
    expect(await readsWithin(LONG_MS)).toBe(0);
  }

  it("shows its first answer during a burst of changes, and asks once more", async () => {
    const stream = new FakeStreamClient(false);
    const answers = holdReads();
    render(windowOver(stream));
    await pass(0);

    act(() => session(stream).emitStatus("open"));
    await expectOneReadMore(stream, answers);
  });

  it("lets a read that a Settings page began finish during a burst, and asks once more", async () => {
    const stream = new FakeStreamClient(false);
    render(windowOver(stream));
    await pass(0);
    subscribed(stream);
    await pass(0);
    const answers = holdReads();
    void queryClient.refetchQueries({
      queryKey: hostQueryKeys.methodScope(HOST_ID, "environment.status"),
    });
    await pass(0);

    await expectOneReadMore(stream, answers);
  });
});

/** The size a New row creates a sandbox with. */
function NewRow(): ReactNode {
  const read = useSandboxDefaults([PERSONAL_ID]).get(PERSONAL_ID);
  return (
    <p data-testid="cpus">
      {read?.kind === "ready" ? read.value.defaults?.cpus : null}
    </p>
  );
}

function defaultSize(cpus: number) {
  return {
    items: [
      configurationItem({
        kind: "sandbox_defaults",
        key: "sandbox",
        value: {
          os: "linux",
          cpus,
          memoryMb: 16_384,
          diskMb: 102_400,
          idleMinutes: 30,
          restingMinutes: null,
        },
      }),
    ],
  };
}

describe("the default sandbox size, with a New row on screen", () => {
  it("shows a size changed on another computer at once, with no return to the window", async () => {
    let revision = 1;
    let cpus = 2;
    const handlers: MockHandlerMap<HostRpcRegistry> = {
      "environment.status": () =>
        environmentStatusFixture({
          receivedRevision: revision,
          appliedRevision: revision,
        }),
      "environment.list": () => ({
        environments: [
          {
            environmentId: PERSONAL_ID,
            ownerKind: "user" as const,
            ownerId: "user-me",
            roomId: "room-personal",
            label: "Personal",
            effectiveRole: "owner" as const,
            kind: "personal" as const,
            hostCount: 1,
            providerHandle: null,
          },
        ],
      }),
      "environment.configuration.items": () => defaultSize(cpus),
    };
    serveThisComputer(handlers);
    const page = mountTeamPage(personalPoolSource(), handlers);
    const stream = new FakeStreamClient(false);
    render(
      <page.Wrapper>
        <WindowOver stream={stream}>
          <NewRow />
        </WindowOver>
      </page.Wrapper>,
    );
    await waitFor(() =>
      expect(screen.getByTestId("cpus").textContent).toBe("2"),
    );
    subscribed(stream);
    await waitFor(() => {
      expect(page.paramsOf("environment.list")).not.toHaveLength(0);
      expect(page.queryClient.isFetching()).toBe(0);
    });

    revision = 2;
    cpus = 8;
    statusChanged(stream);

    await waitFor(() =>
      expect(screen.getByTestId("cpus").textContent).toBe("8"),
    );
  });
});
