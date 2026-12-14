import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import type { AuthEra } from "@traycer-clients/shared/auth/request-context-provider";
import type { HostListResponse } from "@traycer/protocol/host/host-status";
import type { ChatServing } from "@traycer/protocol/host/chat-serving/index";
import type { SandboxListFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  createFakeSandboxBinding,
  type FakeSandboxBinding,
} from "./sandbox-binding-fixture";
import { sandboxSummaryFixture } from "./sandbox-fixtures";

const HOST = "sandbox-host";
const VIEWER = "viewer";
const sources = vi.hoisted<{
  binding: FakeSandboxBinding | null;
  serving: ChatServing | null;
}>(() => ({ binding: null, serving: null }));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => sources.binding,
}));
vi.mock("@/lib/chats/chat-serving-witness", () => ({
  useChatServing: () => sources.serving,
}));
vi.mock("@/hooks/chats/use-chat-stream-sync-state", () => ({
  useChatStreamSyncState: () => ({ status: "open", hasContent: true }),
}));
vi.mock("@/hooks/epic/use-task-sandbox-end", () => ({
  useTaskSandboxHost: () => ({ kind: "other" }),
}));
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: () => null,
}));
vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({ data: [], isError: false, isLoading: false }),
}));
const PERSONAL_ENVIRONMENT_ID = vi.hoisted(() => "env-personal");

vi.mock(
  "@/hooks/sandboxes/use-sandbox-configurations",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/sandboxes/use-sandbox-configurations")
    >()),
    useSandboxConfigurations: () => ({
      configurations: [{ kind: "personal" }],
      teamEnvironmentIds: new Set<string>(),
      complete: true,
      personalEnvironmentId: PERSONAL_ENVIRONMENT_ID,
    }),
  }),
);

import { useLiveChatSandboxState } from "@/hooks/sandboxes/use-live-chat-sandbox-state";
import { useSandboxDestroy } from "@/hooks/sandboxes/use-sandbox-destroy-mutation";
import { useSandboxDestroyBatch } from "@/hooks/sandboxes/use-sandbox-destroy-batch-mutation";
import { useSandboxVerb } from "@/hooks/sandboxes/use-sandbox-verb-mutation";
import { useHostOptions } from "@/components/settings/host-scope/use-host-options";
import { HostSwitcher } from "@/components/settings/host-scope/host-switcher";
import { NO_HOST_OPTION_REFUSALS } from "@/components/settings/host-scope/host-option-model";
import { ChatSandboxFooter } from "@/components/chat/chat-sandbox-footer";
import { resolveChatSandbox } from "@/lib/sandboxes/chat-sandbox-state";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEndedSandboxHostsStore } from "@/stores/sandboxes/ended-sandbox-hosts-store";
import { authQueryKeys, sandboxQueryKeys } from "@/lib/query-keys";
import type {
  SandboxLifecycleVerb,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import type { SandboxListResponse } from "@traycer/protocol/host/sandbox-control";
import type {
  SandboxLifecycleVerbFetchResult,
  SandboxVerbFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-control";

function registry(state: "awake" | "stopped"): HostListResponse {
  return {
    hosts: [
      {
        hostId: HOST,
        displayName: "test-box",
        kind: "sandbox",
        platform: "linux",
        publicKey: "test-key",
        createdAt: "2026-10-28T00:00:00Z",
        updatePolicy: "manual",
        sandboxState: state,
        sandboxFrozen: false,
        status: {
          connectivity: "connectable",
          viewerReachability: "unknown",
          clientCloud: "ok",
          updateState: "current",
          appVersion: "1.0.0",
          lastSeenAt: "2026-10-28T00:00:00Z",
        },
      },
    ],
  };
}

function listedRows(
  state: "awake" | "stopped",
): SandboxListResponse["sandboxes"] {
  return [
    sandboxSummaryFixture({
      hostId: HOST,
      displayName: "test-box",
      environmentId: PERSONAL_ENVIRONMENT_ID,
      state,
    }),
  ];
}

function listed(state: "awake" | "stopped"): SandboxListFetchResult {
  return { kind: "ok", response: { sandboxes: listedRows(state) } };
}

/** Real registry/list queries, host options, picker chip, and chat footer. */
function ChatHostStatus(): ReactNode {
  const live = useLiveChatSandboxState("epic", "chat", HOST, true);
  const view = resolveChatSandbox(live.state, {
    reachable: live.reachable,
    ownedByViewer: true,
    environmentOwned: false,
  });
  const options = useHostOptions();
  return (
    <>
      <HostSwitcher
        hosts={options.hosts}
        selected={options.hosts.find((host) => host.hostId === HOST) ?? null}
        activeHostId={HOST}
        onSelect={() => undefined}
        action={null}
        surface="inline"
        intent="pin"
        consequence={null}
        refusalByHostId={NO_HOST_OPTION_REFUSALS}
        inertExceptHostId={null}
        disabled={false}
        isLoading={options.isLoading}
        listsFailed={options.listsFailed}
        accountHasHost={false}
        onRetryLists={options.retryLists}
        updateViewForHost={null}
        composer={null}
        environmentLabelForHost={null}
      />
      <ChatSandboxFooter line={view.line} />
      {/* The slot line takes the composer's place in the chat tile. */}
      {view.line?.place === "slot" ? <p>{view.line.text}</p> : null}
    </>
  );
}

/** Settings' row actions for the listed sandbox, pressed by the test. */
const presses = vi.hoisted<{
  destroy: (() => void) | null;
  verb: ((verb: SandboxLifecycleVerb) => void) | null;
  destroyIdle: (() => void) | null;
}>(() => ({ destroy: null, verb: null, destroyIdle: null }));

function SettingsRowPresses(props: {
  readonly summary: SandboxSummary;
}): ReactNode {
  const destroy = useSandboxDestroy(props.summary);
  const verb = useSandboxVerb(props.summary.id);
  const batch = useSandboxDestroyBatch();
  const { id, hostId, displayName } = props.summary;
  useEffect(() => {
    presses.destroy = () => destroy.mutate();
    presses.verb = (name) => verb.mutate(name);
    presses.destroyIdle = () =>
      batch.mutate({
        targets: [{ sandboxId: id, hostId, name: displayName }],
        startedBy: VIEWER,
      });
  }, [destroy, verb, batch, id, hostId, displayName]);
  return null;
}

function setup() {
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: VIEWER, username: "Viewer" },
  });
  sources.serving = { ownerHostId: HOST, state: "live", catchingUp: null };
  const fake = createFakeSandboxBinding();
  const fetchRegisteredHosts =
    vi.fn<(era: AuthEra) => Promise<HostListResponse | null>>();
  const binding = {
    ...fake,
    auth: {
      ...fake.auth,
      currentAuthEra: (): AuthEra => ({
        identity: VIEWER,
        credentialGeneration: 1,
      }),
      fetchRegisteredHosts,
    },
    directory: { ...fake.directory, getLocalEntry: () => null },
  };
  sources.binding = binding;
  binding.auth.listSandboxes.mockResolvedValue(listed("awake"));
  const runner = new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "https://auth.traycer.invalid",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: false,
    traycerCli: null,
    hostManagement: null,
  });
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { staleTime: Infinity, retry: false, gcTime: 0 },
    },
  });
  const row = sandboxSummaryFixture({
    hostId: HOST,
    displayName: "test-box",
    environmentId: PERSONAL_ENVIRONMENT_ID,
  });
  const tree = () => (
    <QueryClientProvider client={queryClient}>
      <RunnerHostContext value={runner}>
        <ChatHostStatus />
        <SettingsRowPresses summary={row} />
      </RunnerHostContext>
    </QueryClientProvider>
  );
  return { binding, fetchRegisteredHosts, queryClient, tree };
}

afterEach(() => {
  cleanup();
  sources.binding = null;
  sources.serving = null;
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useEndedSandboxHostsStore.setState({ byHostId: {} });
  presses.destroy = null;
  presses.verb = null;
  presses.destroyIdle = null;
});

/** A server answer the test releases once the card and chip are checked. */
function heldAnswer<T>(): {
  readonly promise: Promise<T>;
  readonly answer: (value: T) => void;
} {
  let answer: (value: T) => void = () => {
    throw new Error("the request has not been sent");
  };
  const promise = new Promise<T>((resolve) => {
    answer = resolve;
  });
  return { promise, answer };
}

/**
 * Holds the next sandbox list and registry reads, the re-read a press's answer
 * starts, until the test answers them.
 */
function heldLists(
  binding: FakeSandboxBinding,
  fetchRegisteredHosts: Mock<
    (era: AuthEra) => Promise<HostListResponse | null>
  >,
): {
  readonly sent: () => boolean;
  readonly answer: (
    sandboxes: SandboxListResponse["sandboxes"],
    hosts: HostListResponse["hosts"],
  ) => Promise<void>;
} {
  const list = heldAnswer<SandboxListFetchResult>();
  const hosts = heldAnswer<HostListResponse | null>();
  binding.auth.listSandboxes.mockReturnValueOnce(list.promise);
  fetchRegisteredHosts.mockReturnValueOnce(hosts.promise);
  const listCalls = binding.auth.listSandboxes.mock.calls.length;
  return {
    sent: () => binding.auth.listSandboxes.mock.calls.length > listCalls,
    answer: async (sandboxes, registryHosts) => {
      await act(async () => {
        list.answer({ kind: "ok", response: { sandboxes } });
        hosts.answer({ hosts: registryHosts });
        await Promise.all([list.promise, hosts.promise]);
      });
    },
  };
}

function chipWord(): string | null {
  return screen.getByTestId("settings-host-switcher-status").textContent;
}

describe("a sandbox verb pressed in Settings while the chat is open", () => {
  it("moves the chip and the card to Destroying while the destroy is unanswered, without another read", async () => {
    const { binding, fetchRegisteredHosts, tree } = setup();
    fetchRegisteredHosts.mockResolvedValue(registry("awake"));
    render(tree());
    await waitFor(() => expect(chipWord()).toBe("Awake"));
    const reads = binding.auth.listSandboxes.mock.calls.length;
    const destroy = heldAnswer<SandboxVerbFetchResult>();
    binding.auth.destroySandbox.mockReturnValueOnce(destroy.promise);

    act(() => presses.destroy?.());

    await waitFor(() => {
      expect(binding.auth.destroySandbox).toHaveBeenCalledTimes(1);
      expect(chipWord()).toBe("Destroying");
      expect(screen.getByText("Destroying test-box · pending")).toBeTruthy();
    });
    expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(reads);

    const reread = heldLists(binding, fetchRegisteredHosts);
    await act(async () => {
      destroy.answer({ kind: "ok", settled: true });
      await destroy.promise;
    });
    // Answered, its lists not yet read again: still the press, never the
    // Awake read before it.
    await waitFor(() =>
      expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(reads + 1),
    );
    expect(chipWord()).toBe("Destroying");
    expect(screen.getByText("Destroying test-box · pending")).toBeTruthy();

    // The re-read is the server's word from here on.
    await reread.answer([], []);
    await waitFor(() =>
      expect(screen.queryByText("Destroying test-box · pending")).toBeNull(),
    );
  });

  it("keeps a row an idle batch destroyed at Destroying until the batch reads the lists again", async () => {
    const { binding, fetchRegisteredHosts, tree } = setup();
    fetchRegisteredHosts.mockResolvedValue(registry("stopped"));
    binding.auth.listSandboxes.mockResolvedValue(listed("stopped"));
    sources.serving = { ownerHostId: HOST, state: "at-rest", catchingUp: null };
    render(tree());
    await waitFor(() => expect(chipWord()).toBe("Stopped"));
    const reads = binding.auth.listSandboxes.mock.calls.length;
    // The batch rechecks the row is idle, destroys it, then reads the lists.
    binding.auth.listSandboxes.mockResolvedValueOnce(listed("stopped"));
    const reread = heldLists(binding, fetchRegisteredHosts);

    act(() => presses.destroyIdle?.());

    await waitFor(() => {
      expect(binding.auth.destroySandbox).toHaveBeenCalledTimes(1);
      expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(reads + 2);
    });
    expect(chipWord()).toBe("Destroying");
    expect(screen.getByText("Destroying test-box · pending")).toBeTruthy();

    await reread.answer([], []);
    await waitFor(() =>
      expect(screen.queryByText("Destroying test-box · pending")).toBeNull(),
    );
  });

  it.each([
    { verb: "suspend", from: "awake", word: "Suspending" },
    { verb: "stop", from: "awake", word: "Stopping" },
    { verb: "resume", from: "stopped", word: "Resuming" },
    { verb: "start", from: "stopped", word: "Starting" },
  ] as const)(
    "moves the chip and the card on $verb while it is unanswered",
    async ({ verb, from, word }) => {
      const { binding, fetchRegisteredHosts, tree } = setup();
      fetchRegisteredHosts.mockResolvedValue(registry(from));
      binding.auth.listSandboxes.mockResolvedValue(listed(from));
      if (from === "stopped") {
        sources.serving = {
          ownerHostId: HOST,
          state: "at-rest",
          catchingUp: null,
        };
      }
      render(tree());
      await waitFor(() =>
        expect(chipWord()).toBe(from === "awake" ? "Awake" : "Stopped"),
      );
      const answer = heldAnswer<SandboxLifecycleVerbFetchResult>();
      binding.auth.runSandboxVerb.mockReturnValueOnce(answer.promise);

      act(() => presses.verb?.(verb));

      await waitFor(() => {
        expect(chipWord()).toBe(word);
        expect(screen.getByText(`${word} test-box · pending`)).toBeTruthy();
      });
      const reread = heldLists(binding, fetchRegisteredHosts);
      await act(async () => {
        answer.answer({ kind: "ok", settled: true, state: null });
        await answer.promise;
      });
      // Answered, its lists not yet read again: still the press.
      await waitFor(() => expect(reread.sent()).toBe(true));
      expect(chipWord()).toBe(word);
      expect(screen.getByText(`${word} test-box · pending`)).toBeTruthy();
      await reread.answer(listedRows(from), registry(from).hosts);
    },
  );
});

describe("a live chat's host chip after another client stops its sandbox", () => {
  it("refreshes the cached awake registry so the real chip agrees with the stopped footer", async () => {
    const { binding, fetchRegisteredHosts, tree } = setup();
    fetchRegisteredHosts.mockResolvedValue(registry("awake"));
    const chat = render(tree());
    await waitFor(() =>
      expect(
        screen.getByTestId("settings-host-switcher-status").textContent,
      ).toBe("Awake"),
    );
    expect(fetchRegisteredHosts).toHaveBeenCalledTimes(1);

    fetchRegisteredHosts.mockResolvedValueOnce(registry("stopped"));
    binding.auth.listSandboxes.mockResolvedValueOnce(listed("stopped"));
    sources.serving = { ownerHostId: HOST, state: "at-rest", catchingUp: null };
    act(() => chat.rerender(tree()));

    await waitFor(() => {
      expect(
        screen.getByText(/test-box is stopped · your next message starts it/),
      ).toBeTruthy();
      expect(
        screen.getByTestId("settings-host-switcher-status").textContent,
      ).toBe("Stopped");
    });
    expect(fetchRegisteredHosts).toHaveBeenCalledTimes(2);
    expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(2);
  });

  it("discards an initial in-flight awake registry answer after the lifecycle edge", async () => {
    const { binding, fetchRegisteredHosts, queryClient, tree } = setup();
    let finishInitial: (answer: HostListResponse) => void = () => {
      throw new Error("initial registry read has not started");
    };
    const initialAnswer = new Promise<HostListResponse>((resolve) => {
      finishInitial = resolve;
    });
    fetchRegisteredHosts
      .mockReturnValueOnce(initialAnswer)
      .mockResolvedValue(registry("stopped"));
    const chat = render(tree());
    await waitFor(() => {
      expect(fetchRegisteredHosts).toHaveBeenCalledTimes(1);
      expect(
        queryClient.getQueryData<SandboxListResponse>(
          sandboxQueryKeys.list(binding.auth, VIEWER),
        )?.sandboxes[0].state,
      ).toBe("awake");
    });
    const registryKey = authQueryKeys.registeredHosts(binding.auth, VIEWER);
    const initialRead = queryClient.getQueryCache().find({
      queryKey: registryKey,
      exact: true,
    })?.promise;
    if (initialRead === undefined) throw new Error("expected initial read");
    // A canceled query rejects; the transport's old answer can still arrive.
    const initialSettled = initialRead.catch(() => undefined);

    binding.auth.listSandboxes.mockResolvedValueOnce(listed("stopped"));
    sources.serving = { ownerHostId: HOST, state: "at-rest", catchingUp: null };
    act(() => chat.rerender(tree()));
    await screen.findByText(
      /test-box is stopped · your next message starts it/,
    );
    await act(async () => {
      finishInitial(registry("awake"));
      await initialAnswer;
      await initialSettled;
    });

    await waitFor(() => {
      expect(
        screen.getByTestId("settings-host-switcher-status").textContent,
      ).toBe("Stopped");
      // Do not pass on a chip whose registry notification is still queued.
      expect(queryClient.getQueryData(registryKey)).toEqual(
        registry("stopped"),
      );
    });
    expect(fetchRegisteredHosts).toHaveBeenCalledTimes(2);
    expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(2);
  });
});
