import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { runnerQueryKeys } from "@/lib/query-keys/runner-mutation-keys";
import { useRunnerForceRestartUnresponsiveHost } from "@/hooks/runner/use-runner-force-restart-unresponsive-host-mutation";
import { toast } from "sonner";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type {
  HostStartStatus,
  IHostManagement,
  LocalHostSnapshot,
} from "@traycer-clients/shared/platform/runner-host";
import { LocalHostRestartFlow } from "@/components/host/local-host-restart-flow";
import { HostUnresponsivePrompt } from "@/components/layout/bridges/host-unresponsive-prompt";
import { WindowHostModal } from "@/components/layout/dialogs/window-host-modal";
import { olderHostUpdateVariant } from "@/lib/host/window-narration";
import {
  buildOverviewManagement,
  NOT_INSTALLED_CONTROLLER_STATUS,
} from "@/components/settings/panels/__tests__/host-overview-test-support";
import { useHostStartFailure } from "@/stores/host/host-start-failure";
import { useRunnerConvergeReady } from "@/hooks/runner/use-runner-converge-ready-mutation";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";

const entry = {
  kind: "local",
  hostId: "this-mac",
  label: "Mac",
  version: "1.5.5",
  websocketUrl: null,
  transportDialability: "not-dialable",
} as const;

const localId = vi.fn((): string | null => entry.hostId);
const liveEntry = vi.fn((): typeof entry | null => entry);
const registryEntry = {
  kind: "remote",
  hostId: entry.hostId,
  label: entry.label,
  remoteStatus: { appVersion: entry.version, updateState: null },
  publicKey: "fixture",
};

vi.mock("@/lib/host", async (original) => ({
  ...(await original<typeof import("@/lib/host")>()),
  useHostBinding: () => ({
    hostId: "other-computer",
    directory: {
      getLocalEntry: liveEntry,
      getLocalHostId: localId,
      findById: (id: string) =>
        id === entry.hostId ? (liveEntry() ?? registryEntry) : null,
      onChange: () => ({ dispose: vi.fn() }),
    },
  }),
}));
vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({ data: [liveEntry() ?? registryEntry] }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/hooks/host/use-running-agents", () => ({
  useRunningAgents: () => [],
}));
vi.mock("@/hooks/auth/use-update-host-version-mutation", () => ({
  useUpdateHostVersionPolicy: () => ({ error: null, isPending: false }),
}));
vi.mock("@/hooks/auth/use-host-policy-write-route", () => ({
  useHostPolicyWriteRoute: () => ({ kind: "registry" }),
  hostPolicyWritable: () => true,
}));
vi.mock("@/lib/app-version", async (original) => ({
  ...(await original<typeof import("@/lib/app-version")>()),
  getClientAppVersion: () => "2.0.0",
}));

const stopped: HostStartStatus = {
  state: "stopped",
  installGeneration: "install-1",
  reason: null,
  fallbackDisabled: false,
  installedVersion: "2.0.0-rc.2",
  details: null,
};
const fallbackDisabled: HostStartStatus = {
  ...stopped,
  reason: "enabled-without-job",
  fallbackDisabled: true,
};

function launchFailure() {
  return Promise.resolve({
    ...NOT_INSTALLED_CONTROLLER_STATUS,
    lastEnsureFailure: {
      code: "E_HOST_FALLBACK_DISABLED",
      message: "Cannot start",
    },
  });
}

function Controls({ update }: { readonly update: boolean }) {
  const [requested, setRequested] = useState(false);
  const convergeReady = useRunnerConvergeReady();
  return (
    <>
      <HostUnresponsivePrompt />
      <button type="button" onClick={() => setRequested(true)}>
        Restart
      </button>
      <button
        type="button"
        onClick={() => convergeReady.mutate({ force: false })}
      >
        Retry provisioning
      </button>
      <LocalHostRestartFlow
        requested={requested}
        firstLeg="cooperative"
        onClose={() => setRequested(false)}
      />
      {update ? (
        <WindowHostModal
          cause="no-usable-host"
          variant={olderHostUpdateVariant(entry.hostId, true, entry.version)}
          failureBody={null}
          onRetry={null}
          retryPending={false}
          onOpenSettings={vi.fn()}
          offersSignInAgain={false}
          showReportIssue={false}
          settingsEmphasis="button"
        />
      ) : null}
    </>
  );
}

function mount(overrides: Partial<IHostManagement>) {
  const listeners = new Set<(snapshot: LocalHostSnapshot | null) => void>();
  const reconnect = () => {
    for (const notify of listeners)
      notify({
        hostId: entry.hostId,
        websocketUrl: "ws://127.0.0.1:4321",
        version: "2.0.0-rc.2",
        pid: 1234,
        systemHostName: "Mac",
        displayName: "Mac",
        availability: "available",
      });
  };
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 60_000 } },
  });
  const startStoppedHost = vi.fn(() =>
    Promise.resolve({ kind: "restarted" as const }),
  );
  const requestHostRespawn = vi.fn(() =>
    Promise.resolve({ kind: "restarted" as const }),
  );
  const hostManagement = buildOverviewManagement({
    startStoppedHost,
    getHostStartStatus: () => Promise.resolve(stopped),
    ...overrides,
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider
        runnerHost={createFakeRunnerHost({
          hostManagement,
          requestHostRespawn,
          onLocalHostChange: (handler) => {
            listeners.add(handler);
            handler(null);
            return {
              dispose: () => {
                listeners.delete(handler);
              },
            };
          },
        })}
      >
        <Controls update={overrides.applyStaged !== undefined} />
      </RunnerHostProvider>
    </QueryClientProvider>,
  );
  return {
    startStoppedHost,
    requestHostRespawn,
    queryClient,
    hostManagement,
    reconnect,
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  liveEntry.mockReset();
  localId.mockReset();
  useHostStartFailure.setState(null, true);
});

it("offers a non-destructive start for a stopped local host and never forces it", async () => {
  liveEntry.mockReturnValue(null);
  const { startStoppedHost, requestHostRespawn } = mount({});
  fireEvent.click(screen.getByRole("button", { name: "Restart" }));
  await screen.findByRole("heading", { name: "Traycer Host is stopped" });
  expect(screen.queryByText("Host is busy")).toBeNull();
  expect(screen.getByRole("dialog").textContent).toContain(
    "Last reported version: 1.5.5",
  );
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(startStoppedHost).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Restart" }));
  fireEvent.click(await screen.findByRole("button", { name: "Start host" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(startStoppedHost).toHaveBeenCalledWith({
    expectedHostId: entry.hostId,
    expectedInstallGeneration: "install-1",
    enableFallback: false,
  });
  expect(requestHostRespawn).not.toHaveBeenCalled();
});

it("keeps the interruption warning and rechecks an indeterminate host without calling it busy", async () => {
  const { startStoppedHost, requestHostRespawn } = mount({
    getHostStartStatus: vi
      .fn<() => Promise<HostStartStatus>>()
      .mockResolvedValueOnce({
        ...stopped,
        state: "indeterminate",
        fallbackDisabled: true,
      })
      .mockResolvedValue(stopped),
  });
  fireEvent.click(screen.getByRole("button", { name: "Restart" }));
  const dialog = await screen.findByRole("dialog");
  expect(dialog.textContent).toContain("isn’t responding");
  expect(dialog.textContent).toContain("interrupt");
  expect(screen.queryByRole("button", { name: /start host/i })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByRole("button", { name: "Start host" });
  expect(startStoppedHost).not.toHaveBeenCalled();
  expect(requestHostRespawn).not.toHaveBeenCalled();
});

it("distinguishes installed from last reported after Update and requires explicit consent to enable", async () => {
  const read = vi.fn(() =>
    Promise.resolve({
      ...stopped,
      reason: "enabled-without-job" as const,
      fallbackDisabled: true,
    }),
  );
  const { startStoppedHost } = mount({
    applyStaged: () =>
      Promise.resolve({
        kind: "installed-not-converged",
        message: "Activation failed",
      }),
    getHostStartStatus: read,
  });
  fireEvent.click(screen.getByRole("button", { name: "Update now" }));
  await screen.findByRole("heading", { name: "Traycer Host couldn’t start" });
  const dialog = screen.getByRole("dialog");
  const narrator = screen.getByTestId("window-host-modal");
  // jsdom has no paint order. Check the portal layers as well as Radix's
  // actual focus and pointer handoff between these two open dialogs.
  const layer = (node: Element | null) =>
    Number(node?.className.match(/\bz-(\d+)\b/)?.[1]);
  const backdrop = dialog.previousElementSibling;
  expect(layer(backdrop)).toBeGreaterThan(layer(narrator));
  expect(layer(dialog)).toBeGreaterThan(layer(backdrop));
  expect(narrator.getAttribute("aria-hidden")).toBe("true");
  expect(dialog.contains(document.activeElement)).toBe(true);
  expect(dialog.style.pointerEvents).toBe("auto");
  expect(narrator.style.pointerEvents).toBe("none");
  expect(dialog.textContent).toContain("Version 2.0.0-rc.2 is installed.");
  expect(dialog.textContent).toContain("Last reported version: 1.5.5");
  expect(dialog.textContent).toContain("now and when you log in");
  fireEvent.click(screen.getByRole("button", { name: "Not now" }));
  await waitFor(() => expect(screen.getByRole("dialog")).toBe(narrator));
  expect(narrator.textContent).toContain("Traycer Host is stopped");
  expect(narrator.textContent).toContain("Version 2.0.0-rc.2 is installed.");
  expect(narrator.textContent).toContain("Last reported version: 1.5.5");
  const startHost = screen.getByRole("button", { name: "Start host" });
  expect(startStoppedHost).not.toHaveBeenCalled();
  fireEvent.click(startHost);
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  const enable = await screen.findByRole("button", {
    name: "Enable and start host",
  });
  act(() => {
    enable.click();
    enable.click();
  });
  await waitFor(() => expect(screen.getByRole("dialog")).toBe(narrator));
  expect(startStoppedHost.mock.calls).toEqual([
    [
      {
        expectedHostId: entry.hostId,
        expectedInstallGeneration: "install-1",
        enableFallback: true,
      },
    ],
  ]);
});

it("opens Login Items only for real approval and retries without enabling a fallback", async () => {
  const openHostLoginItems = vi.fn(() => Promise.resolve());
  const read = vi
    .fn<() => Promise<HostStartStatus>>()
    .mockResolvedValueOnce({
      ...stopped,
      reason: "requires-approval",
      fallbackDisabled: true,
    })
    .mockResolvedValue(stopped);
  const { startStoppedHost } = mount({
    applyStaged: () =>
      Promise.resolve({
        kind: "failed",
        message: "Could not start",
        errorCode: null,
      }),
    getHostStartStatus: read,
    openHostLoginItems,
  });
  fireEvent.click(screen.getByRole("button", { name: "Update now" }));
  await screen.findByRole("heading", {
    name: "Allow Traycer to run in the background",
  });
  expect(
    screen.queryByRole("button", { name: "Enable and start host" }),
  ).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Open Login Items" }));
  await waitFor(() => expect(openHostLoginItems).toHaveBeenCalledOnce());
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() =>
    expect(startStoppedHost).toHaveBeenCalledWith({
      expectedHostId: entry.hostId,
      expectedInstallGeneration: "install-1",
      enableFallback: false,
    }),
  );
  expect(read).toHaveBeenCalledTimes(2);
});

it("reports a generic start failure using only safe details and never assumes a login item problem", async () => {
  const start = vi
    .fn<NonNullable<IHostManagement["startStoppedHost"]>>()
    .mockRejectedValueOnce(new Error("sudo launchctl"))
    .mockResolvedValue({ kind: "restarted" });
  mount({
    startStoppedHost: start,
    getHostStartStatus: () =>
      Promise.resolve({ ...stopped, details: "The host exited." }),
  });
  fireEvent.click(screen.getByRole("button", { name: "Restart" }));
  fireEvent.click(await screen.findByRole("button", { name: "Start host" }));
  await screen.findByRole("heading", { name: "Traycer Host couldn’t start" });
  expect(screen.getByRole("dialog").textContent).not.toMatch(
    /sudo|login item|alternative background/i,
  );
  fireEvent.click(screen.getByText("Details"));
  expect(screen.getByText("The host exited.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(start).toHaveBeenCalledTimes(2));
});

it("leaves a download failure on the update card even when the host is down", async () => {
  const { startStoppedHost } = mount({
    applyStaged: () =>
      Promise.resolve({
        kind: "failed",
        message: "Download failed",
        errorCode: "E_DOWNLOAD_FAILED",
      }),
  });
  fireEvent.click(screen.getByRole("button", { name: "Update now" }));
  expect(await screen.findByText("Download failed")).toBeTruthy();
  expect(screen.getByRole("dialog")).toBe(
    screen.getByTestId("window-host-modal"),
  );
  expect(startStoppedHost).not.toHaveBeenCalled();
});

it("shows the recovery UI for an offline Retry convergence failure", async () => {
  const convergeReady = vi.fn(() =>
    Promise.resolve({
      kind: "failed" as const,
      errorCode: "E_HOST_FALLBACK_DISABLED",
      message: "Cannot start",
    }),
  );
  mount({
    convergeReady,
    getHostStartStatus: () => Promise.resolve(fallbackDisabled),
  });

  fireEvent.click(screen.getByRole("button", { name: "Retry provisioning" }));
  await screen.findByRole("heading", { name: "Traycer Host couldn’t start" });
  expect(convergeReady).toHaveBeenCalledWith(false);
  expect(
    screen.getByRole("button", { name: "Enable and start host" }),
  ).toBeTruthy();
  expect(screen.getByRole("button", { name: "Not now" })).toBeTruthy();
});

it("shows and clears the same recovery UI for an offline launch failure", async () => {
  const { startStoppedHost, reconnect } = mount({
    getHostStartStatus: () => Promise.resolve(fallbackDisabled),
    getHostControllerStatus: launchFailure,
  });

  await screen.findByRole("heading", { name: "Traycer Host couldn’t start" });
  expect(
    screen.getByRole("button", { name: "Enable and start host" }),
  ).toBeTruthy();
  expect(screen.getByRole("button", { name: "Not now" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Not now" }));
  await waitFor(() => expect(useHostStartFailure.getState()).not.toBeNull());
  act(reconnect);
  await waitFor(() => expect(useHostStartFailure.getState()).toBeNull());
  expect(startStoppedHost).not.toHaveBeenCalled();
});

it.each([
  { installedVersion: "1.5.5", installedCopy: "Version 1.5.5 is installed." },
  { installedVersion: null, installedCopy: "Installed version unknown." },
  {
    installedVersion: "unknown-version",
    installedCopy: "Installed version unknown.",
  },
])(
  "keeps Update available after dismissing launch recovery when installed version is $installedVersion",
  async ({ installedVersion, installedCopy }) => {
    const applyStaged = vi.fn(() =>
      Promise.resolve({
        kind: "failed" as const,
        message: "Update did not converge",
        errorCode: "E_DOWNLOAD_FAILED",
      }),
    );
    mount({
      applyStaged,
      getHostStartStatus: () =>
        Promise.resolve({ ...fallbackDisabled, installedVersion }),
      getHostControllerStatus: launchFailure,
    });

    await screen.findByRole("heading", { name: "Traycer Host couldn’t start" });
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    const narrator = screen.getByTestId("window-host-modal");
    await waitFor(() => expect(screen.getByRole("dialog")).toBe(narrator));
    expect(narrator.textContent).toContain("Traycer Host is stopped");
    expect(narrator.textContent).toContain("Last reported version: 1.5.5");
    expect(narrator.textContent).toContain(installedCopy);
    expect(screen.queryByRole("button", { name: "Start host" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Update now" }));
    await screen.findByText("Update did not converge");
    expect(applyStaged).toHaveBeenCalledWith("manual", false);
  },
);

it("drops the enable offer and refreshes the diagnosis when Desktop declines a stale repair", async () => {
  const read = vi
    .fn<() => Promise<HostStartStatus>>()
    .mockResolvedValueOnce({
      ...stopped,
      reason: "registration-failed",
      fallbackDisabled: true,
    })
    .mockResolvedValue({ ...stopped, reason: "requires-approval" });
  mount({
    getHostStartStatus: read,
    startStoppedHost: () =>
      Promise.resolve({ kind: "declined", message: "The login item changed." }),
    openHostLoginItems: () => Promise.resolve(),
  });
  fireEvent.click(screen.getByRole("button", { name: "Restart" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Enable and start host" }),
  );
  await screen.findByRole("button", { name: "Open Login Items" });
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  expect(
    screen.queryByRole("button", { name: "Enable and start host" }),
  ).toBeNull();
});

it("re-probes after approval and uses the new install generation only after another Start host click", async () => {
  const read = vi
    .fn<() => Promise<HostStartStatus>>()
    .mockResolvedValueOnce({
      ...stopped,
      installGeneration: "install-1",
      reason: "requires-approval",
      fallbackDisabled: true,
    })
    .mockResolvedValue({
      ...stopped,
      installGeneration: "install-2",
      reason: null,
      fallbackDisabled: false,
    });
  const { startStoppedHost } = mount({
    getHostStartStatus: read,
    openHostLoginItems: () => Promise.resolve(),
  });

  fireEvent.click(screen.getByRole("button", { name: "Restart" }));
  await screen.findByRole("button", { name: "Open Login Items" });
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByRole("button", { name: "Start host" });
  expect(read).toHaveBeenCalledTimes(2);
  expect(startStoppedHost).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "Start host" }));
  await waitFor(() =>
    expect(startStoppedHost).toHaveBeenCalledWith({
      expectedHostId: entry.hostId,
      expectedInstallGeneration: "install-2",
      enableFallback: false,
    }),
  );
});

it("keeps the normal restart confirmation available when the process cannot be verified", async () => {
  const { startStoppedHost, requestHostRespawn } = mount({
    getHostStartStatus: () =>
      Promise.resolve({ ...stopped, state: "indeterminate" }),
  });
  fireEvent.click(screen.getByRole("button", { name: "Restart" }));
  fireEvent.click(await screen.findByRole("button", { name: "Restart…" }));
  await screen.findByRole("heading", { name: "Restart host?" });
  expect(requestHostRespawn).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Restart host" }));
  await waitFor(() => expect(requestHostRespawn).toHaveBeenCalledOnce());
  expect(startStoppedHost).not.toHaveBeenCalled();
});

it.each([null, "running", "indeterminate"] as const)(
  "preserves an activation error when the local probe reports %s",
  async (state) => {
    const { startStoppedHost } = mount({
      applyStaged: () =>
        Promise.resolve({
          kind: "installed-not-converged",
          message: "Activation unconfirmed",
        }),
      getHostStartStatus: () =>
        Promise.resolve(state === null ? null : { ...stopped, state }),
    });
    fireEvent.click(screen.getByRole("button", { name: "Update now" }));
    expect(await screen.findByText("Activation unconfirmed")).toBeTruthy();
    expect(screen.getByRole("dialog")).toBe(
      screen.getByTestId("window-host-modal"),
    );
    expect(startStoppedHost).not.toHaveBeenCalled();
  },
);

it("keeps approval visible until the running host is allowed and never starts it again", async () => {
  const read = vi.fn<() => Promise<HostStartStatus>>().mockResolvedValue({
    ...stopped,
    state: "running",
    reason: "requires-approval",
  });
  const { startStoppedHost } = mount({
    applyStaged: () =>
      Promise.resolve({
        kind: "failed",
        errorCode: "E_HOST_LOGIN_ITEM_APPROVAL_REQUIRED",
        message: "Permission required",
      }),
    getHostStartStatus: read,
    openHostLoginItems: () => Promise.resolve(),
  });
  fireEvent.click(screen.getByRole("button", { name: "Update now" }));
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  await waitFor(() => {
    expect(read).toHaveBeenCalledTimes(2);
    expect(
      screen
        .getByRole("button", { name: "Open Login Items" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });
  read.mockResolvedValue({ ...stopped, state: "running" });
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() =>
    expect(screen.getByRole("dialog")).toBe(
      screen.getByTestId("window-host-modal"),
    ),
  );
  expect(startStoppedHost).not.toHaveBeenCalled();
});

it("keeps the local identity from before a failed force restart", async () => {
  function ForceRestart() {
    const restart = useRunnerForceRestartUnresponsiveHost();
    return (
      <button
        type="button"
        onClick={() => restart.mutate({ pid: 42, offerId: 1 })}
      >
        Force restart
      </button>
    );
  }
  const hostManagement = buildOverviewManagement({
    getHostStartStatus: () => Promise.resolve(stopped),
    startStoppedHost: vi.fn(),
  });
  const runnerHost = createFakeRunnerHost({
    hostManagement,
    forceRestartUnresponsiveHost: () => {
      localId.mockReturnValue(null);
      liveEntry.mockReturnValue(null);
      return Promise.reject(new Error("Restart failed"));
    },
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <ForceRestart />
      </RunnerHostProvider>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Force restart" }));
  await waitFor(() =>
    expect(useHostStartFailure.getState()).toMatchObject({
      hostId: entry.hostId,
      lastVersion: entry.version,
    }),
  );
});

it("clears a running approval when removal follows reachability", async () => {
  const client = new QueryClient();
  const hostManagement = buildOverviewManagement({
    getHostStartStatus: () =>
      Promise.resolve<HostStartStatus>({
        ...stopped,
        state: "running",
        reason: "requires-approval",
      }),
    startStoppedHost: vi.fn(),
    openHostLoginItems: () => Promise.resolve(),
  });
  const key = runnerQueryKeys.hostControllerStatus(hostManagement);
  const running = { ...NOT_INSTALLED_CONTROLLER_STATUS, reachable: true };
  client.setQueryData(key, running);
  useHostStartFailure.setState(
    {
      id: 1,
      mode: "offer",
      hostId: entry.hostId,
      lastVersion: entry.version,
      status: { ...stopped, state: "running", reason: "requires-approval" },
    },
    true,
  );
  render(
    <QueryClientProvider client={client}>
      <RunnerHostProvider runnerHost={createFakeRunnerHost({ hostManagement })}>
        <HostUnresponsivePrompt />
      </RunnerHostProvider>
    </QueryClientProvider>,
  );
  await screen.findByRole("button", { name: "Open Login Items" });
  act(() => {
    client.setQueryData(key, {
      ...running,
      removedByUser: true,
      reachable: false,
    });
  });
  await waitFor(() => expect(useHostStartFailure.getState()).toBeNull());
});

it("updates the open restart offer after installation and closes it on local reconnect", async () => {
  const notice = vi.spyOn(toast, "info");
  const controller = {
    ...(await launchFailure()),
    installedVersion: "2.0.0-rc.1",
  };
  let status: HostStartStatus = {
    ...fallbackDisabled,
    installedVersion: controller.installedVersion,
    installGeneration: "old-install",
  };
  const {
    startStoppedHost,
    requestHostRespawn,
    queryClient,
    hostManagement,
    reconnect,
  } = mount({
    getHostStartStatus: () => Promise.resolve(status),
    getHostControllerStatus: () => Promise.resolve(controller),
  });
  fireEvent.click(await screen.findByRole("button", { name: "Not now" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "Restart" }));
  await screen.findByRole("button", { name: "Enable and start host" });
  expect(screen.getByRole("dialog").textContent).toContain(
    "Version 2.0.0-rc.1 is installed.",
  );

  status = fallbackDisabled;
  act(() => {
    queryClient.setQueryData(
      runnerQueryKeys.hostControllerStatus(hostManagement),
      {
        ...controller,
        installedVersion: status.installedVersion,
      },
    );
  });
  await waitFor(() =>
    expect(screen.getByRole("dialog").textContent).toContain(
      "Version 2.0.0-rc.2 is installed.",
    ),
  );
  status = { ...stopped, state: "running" };
  act(reconnect);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(startStoppedHost).not.toHaveBeenCalled();
  expect(requestHostRespawn).not.toHaveBeenCalled();
  expect(notice).not.toHaveBeenCalled();
});

it("closes the restart offer when the controller confirms recovery without a socket event", async () => {
  let status: HostStartStatus = fallbackDisabled;
  const { queryClient, hostManagement, startStoppedHost, requestHostRespawn } =
    mount({
      getHostStartStatus: () => Promise.resolve(status),
    });
  fireEvent.click(screen.getByRole("button", { name: "Restart" }));
  await screen.findByRole("button", { name: "Enable and start host" });
  status = { ...stopped, state: "running" };
  act(() => {
    queryClient.setQueryData(
      runnerQueryKeys.hostControllerStatus(hostManagement),
      {
        ...NOT_INSTALLED_CONTROLLER_STATUS,
        reachable: true,
      },
    );
  });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(startStoppedHost).not.toHaveBeenCalled();
  expect(requestHostRespawn).not.toHaveBeenCalled();
});

it("closes fallback recovery silently when the primary starts during a declined request", async () => {
  const notice = vi.spyOn(toast, "info");
  const response = Promise.withResolvers<{
    kind: "declined";
    message: string;
  }>();
  const startStoppedHost = vi.fn(() => response.promise);
  let status: HostStartStatus = fallbackDisabled;
  const { requestHostRespawn, reconnect } = mount({
    getHostStartStatus: () => Promise.resolve(status),
    startStoppedHost,
  });
  fireEvent.click(screen.getByRole("button", { name: "Restart" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Enable and start host" }),
  );
  await waitFor(() => expect(startStoppedHost).toHaveBeenCalledOnce());
  status = { ...stopped, state: "running" };
  act(reconnect);
  await act(async () => {
    response.resolve({
      kind: "declined",
      message: "The host or its background settings changed. Check again.",
    });
    await response.promise;
  });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(notice).not.toHaveBeenCalled();
  expect(startStoppedHost).toHaveBeenCalledExactlyOnceWith({
    expectedHostId: entry.hostId,
    expectedInstallGeneration: "install-1",
    enableFallback: true,
  });
  expect(requestHostRespawn).not.toHaveBeenCalled();
});

it("keeps login item approval on reconnect until a fresh check clears it", async () => {
  let status: HostStartStatus = { ...stopped, reason: "requires-approval" };
  const read = vi.fn(() => Promise.resolve(status));
  const { reconnect, requestHostRespawn, startStoppedHost } = mount({
    getHostStartStatus: read,
    openHostLoginItems: () => Promise.resolve(),
  });
  fireEvent.click(screen.getByRole("button", { name: "Restart" }));
  await screen.findByRole("button", { name: "Open Login Items" });

  status = { ...status, state: "running" };
  act(reconnect);
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  expect(screen.getByRole("button", { name: "Open Login Items" })).toBeTruthy();
  status = { ...status, reason: null };
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(startStoppedHost).not.toHaveBeenCalled();
  expect(requestHostRespawn).not.toHaveBeenCalled();
});

it("keeps the normal restart confirmation for an initially healthy host", async () => {
  const { requestHostRespawn, startStoppedHost } = mount({
    getHostStartStatus: () => Promise.resolve({ ...stopped, state: "running" }),
  });
  fireEvent.click(screen.getByRole("button", { name: "Restart" }));
  await screen.findByRole("heading", { name: "Restart host?" });
  expect(requestHostRespawn).not.toHaveBeenCalled();
  expect(startStoppedHost).not.toHaveBeenCalled();
});
