import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  QueryClient,
  QueryClientProvider,
  type QueryKey,
} from "@tanstack/react-query";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import type {
  SimulatorHostInstance,
  SimulatorPackState,
  SimulatorPowerOffRequest,
  SimulatorPowerOffResponse,
  SimulatorStatusResponse,
} from "@traycer/protocol/host/simulator/schemas";
import { HostOverviewSimulatorsTab } from "@/components/settings/panels/host-overview-simulators-tab";
import {
  ConfigurationSourceContext,
  type ConfigurationRole,
} from "@/components/settings/environment/configuration-source";
import { teamConfigSource } from "@/components/settings/panels/__tests__/team-config-source-fixture";
import { HostOverviewSimulatorsCount } from "@/components/settings/panels/host-overview-simulator-instances";
import type { HostRpcRegistry } from "@/lib/host";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";

/**
 * The Host panel's Mobile simulators tab: one switch that gates the rest.
 * Off: the switch with the platform status folded into its description, and
 * the tools row only while the tools are still downloaded; on: Platforms and
 * the tools row. Never an agent row. Every host-facing hook is a fake, so
 * each case is one published state.
 */

const HOST = "host-1";

interface TabFakes {
  methodSupport: Record<string, boolean | null>;
  config: { enabled: boolean; idleMinutes?: number };
  negotiated: SchemaVersion | false | null;
  instances: SimulatorHostInstance[];
  powerOff: Mock<
    (request: SimulatorPowerOffRequest) => Promise<SimulatorPowerOffResponse>
  >;
  status: SimulatorStatusResponse;
  /** The host's side of `simulator.status`: answers `status` unless a case says otherwise. */
  readStatus: Mock<() => Promise<SimulatorStatusResponse>>;
  queryHooks: Mock<(name: string) => void>;
  write: Mock;
  remove: Mock;
  removePending: boolean;
  titles: Map<string, string>;
  openTask: Mock<(epicId: string) => void>;
  startSetup: Mock<
    (input: { hostName: string; status: SimulatorStatusResponse }) => boolean
  >;
  hostReachable: boolean;
}

const fakes = vi.hoisted((): TabFakes => ({
  methodSupport: {},
  config: { enabled: false },
  negotiated: null,
  instances: [],
  powerOff: vi.fn(),
  status: {
    platforms: [],
    packState: { kind: "off", reason: null, progress: null },
    packVersion: null,
    installed: null,
  },
  readStatus: vi.fn(),
  queryHooks: vi.fn(),
  write: vi.fn(),
  remove: vi.fn(),
  removePending: false,
  titles: new Map(),
  openTask: vi.fn(),
  startSetup: vi.fn(),
  hostReachable: true,
}));

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/lib/tab-navigation", () => ({
  openOrFocusEpicIntent: (intent: { readonly epicId: string }) => intent,
  navigateToTabIntent: (
    _navigate: unknown,
    intent: { readonly epicId: string },
  ) => fakes.openTask(intent.epicId),
}));
vi.mock("@/components/settings/panels/use-simulator-task-titles", () => ({
  useSimulatorTaskTitles: () => fakes.titles,
}));

vi.mock("@/hooks/simulator/use-start-simulator-setup-agent", () => ({
  useStartSimulatorSetupAgent: () => ({
    hostReachable: fakes.hostReachable,
    start: fakes.startSetup,
  }),
}));
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostMethodSupport: (_hostId: string | null, method: string) =>
    fakes.methodSupport[method] ?? null,
}));
vi.mock("@/hooks/host/use-host-negotiated-method-version", () => ({
  useHostNegotiatedMethodVersion: () => fakes.negotiated,
}));
vi.mock("@/hooks/simulator/use-simulator-mutations", async (importOriginal) => {
  const { useMutation, useQuery } = await import("@tanstack/react-query");
  const { hostQueryKeys } = await import("@/lib/query-keys/host-query-keys");
  // The sweep lists are the real ones: Check again is asserted through what
  // it actually invalidates.
  const { INSTANCE_INVALIDATIONS } =
    await importOriginal<
      typeof import("@/hooks/simulator/use-simulator-mutations")
    >();
  return {
    INSTANCE_INVALIDATIONS,
    useSimulatorInstancesQuery: () => {
      fakes.queryHooks("instances");
      return { data: { instances: fakes.instances }, isError: false };
    },
    useSimulatorPowerOffMutation: () => ({
      mutation: useMutation({
        mutationFn: (request: SimulatorPowerOffRequest) =>
          fakes.powerOff(request),
      }),
      supported: true,
    }),
    useSimulatorSetKeepRunningMutation: () => ({
      mutation: { mutate: vi.fn(), isPending: false },
      supported: true,
    }),
    useSimulatorConfigQuery: () => {
      fakes.queryHooks("config");
      return { data: fakes.config, isPending: false, isError: false };
    },
    // A real query under the real key, so what the tab's Check again
    // invalidates is what this read answers again from `fakes.readStatus`.
    useSimulatorStatusQuery: (_client: unknown, hostId: string | null) => {
      fakes.queryHooks("status");
      return useQuery({
        queryKey: hostQueryKeys.method<HostRpcRegistry, "simulator.status">(
          hostId,
          "simulator.status",
          {},
        ),
        queryFn: () => fakes.readStatus(),
        staleTime: Number.POSITIVE_INFINITY,
        retry: false,
        // Check again mounts a second observer: it must not re-read a failure.
        retryOnMount: false,
      });
    },
    useSimulatorConfigSetMutation: () => ({
      mutation: { mutate: fakes.write, isPending: false },
      supported: true,
    }),
    useSimulatorRemoveToolsMutation: (
      _client: unknown,
      _hostId: string | null,
    ) => ({
      mutation: { mutate: fakes.remove, isPending: fakes.removePending },
      supported: fakes.methodSupport["simulator.removeTools"] === true,
    }),
  };
});

const OFF: SimulatorPackState = { kind: "off", reason: null, progress: null };

function withPack(
  packState: SimulatorPackState,
  packVersion: string | null,
): SimulatorStatusResponse {
  return { ...fakes.status, packState, packVersion };
}

beforeEach(() => {
  fakes.methodSupport = {
    "config.simulator.get": true,
    "config.simulator.set": true,
    "simulator.status": true,
    "simulator.removeTools": true,
  };
  fakes.config = { enabled: true };
  fakes.negotiated = null;
  fakes.instances = [];
  fakes.powerOff.mockReset();
  fakes.removePending = false;
  fakes.titles = new Map();
  fakes.openTask.mockReset();
  fakes.startSetup.mockReset();
  fakes.startSetup.mockReturnValue(true);
  fakes.hostReachable = true;
  fakes.readStatus.mockReset();
  fakes.queryHooks.mockClear();
  fakes.readStatus.mockImplementation(() => Promise.resolve(fakes.status));
  fakes.status = {
    platforms: [
      { platform: "ios", available: true, reason: null },
      { platform: "android", available: false, reason: "No Android SDK." },
    ],
    packState: { kind: "ready", reason: null, progress: null },
    packVersion: "0.15.3-0.21.25.22.23.3",
    installed: {
      version: "0.15.3-0.21.25.22.23.3",
      sizeBytes: 216 * 1024 ** 2,
    },
  };
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function statusKey(): QueryKey {
  return hostQueryKeys.method<HostRpcRegistry, "simulator.status">(
    HOST,
    "simulator.status",
    {},
  );
}

/** The tab over a cache already holding the host's last status answer. */
function renderTabWithUsability(usable: boolean): QueryClient {
  const queryClient = new QueryClient();
  queryClient.setQueryData(statusKey(), fakes.status);
  render(
    <QueryClientProvider client={queryClient}>
      <HostOverviewSimulatorsTab
        usable={usable}
        client={null}
        hostId={HOST}
        hostName="Studio Mac"
      />
    </QueryClientProvider>,
  );
  return queryClient;
}

function renderTab(): QueryClient {
  return renderTabWithUsability(true);
}

/** The tab with no cached status: the read is whatever `fakes.readStatus` does. */
function renderTabUncached(): void {
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <HostOverviewSimulatorsTab
        usable
        client={null}
        hostId={HOST}
        hostName="Studio Mac"
      />
    </QueryClientProvider>,
  );
}

const RUNNING: SimulatorHostInstance = {
  instanceKey: "udid-1",
  name: "iPhone 16",
  booted: true,
  cloneOf: null,
  drivenByAgent: true,
  keepRunning: false,
  idleUntil: null,
  simulatorId: "udid-1",
  platform: "ios",
  version: "18.0",
  cloneOfName: null,
  bootedByTraycer: true,
  tasks: [{ epicId: "epic-1" }],
  otherTaskCount: 1,
};

function switchRow(): HTMLElement {
  return screen.getByTestId("settings-simulators-enabled");
}

describe("HostOverviewSimulatorsTab", () => {
  it("offers no simulator controls and starts no reads for an unusable host with retained capabilities and status", () => {
    fakes.config = { enabled: true, idleMinutes: 15 };
    fakes.instances = [RUNNING];
    const queryClient = renderTabWithUsability(false);

    expect(queryClient.getQueryData(statusKey())).toEqual(fakes.status);
    expect(fakes.methodSupport["config.simulator.get"]).toBe(true);
    expect(fakes.methodSupport["config.simulator.set"]).toBe(true);
    expect(fakes.methodSupport["simulator.status"]).toBe(true);
    expect(fakes.methodSupport["simulator.removeTools"]).toBe(true);
    expect(screen.queryByTestId("settings-simulators-enabled")).toBeNull();
    expect(screen.queryByTestId("settings-simulators-remove-tools")).toBeNull();
    expect(screen.queryByTestId("settings-simulators-idle-minutes")).toBeNull();
    expect(screen.queryByRole("button", { name: "Check again" })).toBeNull();
    expect(fakes.queryHooks).not.toHaveBeenCalled();
    expect(fakes.readStatus).not.toHaveBeenCalled();
  });

  it("replaces the switch with one sentence while the host's methods are unknown or missing, and never draws an agent row", () => {
    fakes.methodSupport["config.simulator.set"] = null;
    renderTab();
    const card = screen.getByTestId("host-overview-mobile-simulators");
    expect(card.textContent).toContain("Asking Studio Mac");
    expect(screen.queryByTestId("settings-simulators-enabled")).toBeNull();
    cleanup();

    fakes.methodSupport["config.simulator.set"] = false;
    renderTab();
    expect(
      screen.getByTestId("host-overview-mobile-simulators").textContent,
    ).toContain("Studio Mac needs an update");
    expect(screen.queryByTestId("settings-simulators-enabled")).toBeNull();
    expect(screen.queryByTestId("settings-simulators-agent-access")).toBeNull();
  });

  it("off: shows the switch with the platform status folded in, no Platforms row, and no tools row when nothing is downloaded", () => {
    fakes.config = { enabled: false };
    fakes.status = { ...withPack(OFF, null), installed: null };
    renderTab();
    const card = screen.getByTestId("host-overview-mobile-simulators");
    expect(card.textContent).toContain("Use mobile simulators");
    expect(card.textContent).toContain("let agents drive them");
    expect(card.textContent).toContain(
      "iOS available. Android: No Android SDK.",
    );
    expect(screen.queryByTestId("settings-simulator-platform-ios")).toBeNull();
    expect(screen.queryByTestId("settings-simulator-tools-off")).toBeNull();
    expect(screen.queryByTestId("settings-simulators-agent-access")).toBeNull();
    fireEvent.click(switchRow());
    expect(fakes.write).toHaveBeenCalledWith({ enabled: true });
  });

  it("off with downloaded tools: keeps the tools row so Remove stays reachable, and sends it only after confirm", () => {
    fakes.config = { enabled: false };
    fakes.status = withPack(OFF, null);
    renderTab();
    expect(screen.queryByTestId("settings-simulator-platform-ios")).toBeNull();
    expect(
      screen.getByTestId("settings-simulator-tools-downloaded").textContent,
    ).toBe("Downloaded, 216 MB. Mobile simulators are off.");
    fireEvent.click(screen.getByTestId("settings-simulators-remove-tools"));
    expect(fakes.remove).not.toHaveBeenCalled();
    expect(
      screen.getByTestId("confirm-destructive-dialog").textContent,
    ).toContain("Remove the simulator tools from Studio Mac?");
    fireEvent.click(screen.getByTestId("confirm-action"));
    expect(fakes.remove).toHaveBeenCalledTimes(1);
    expect(fakes.remove).toHaveBeenCalledWith({});
  });

  it("closes an open Remove tools prompt on editor demotion and stays closed when edit access returns", () => {
    fakes.config = { enabled: false };
    fakes.status = withPack(OFF, null);
    const queryClient = new QueryClient();
    queryClient.setQueryData(statusKey(), fakes.status);
    const tree = (role: ConfigurationRole) => (
      <QueryClientProvider client={queryClient}>
        <ConfigurationSourceContext.Provider value={teamConfigSource(role)}>
          <HostOverviewSimulatorsTab
            usable
            client={null}
            hostId={HOST}
            hostName="Studio Mac"
          />
        </ConfigurationSourceContext.Provider>
      </QueryClientProvider>
    );
    const view = render(tree("editor"));

    fireEvent.click(screen.getByTestId("settings-simulators-remove-tools"));
    expect(screen.getByTestId("confirm-destructive-dialog")).toBeTruthy();
    view.rerender(tree("viewer"));
    expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
    expect(fakes.remove).not.toHaveBeenCalled();

    view.rerender(tree("editor"));
    expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
    fireEvent.click(screen.getByTestId("settings-simulators-remove-tools"));
    expect(screen.getByTestId("confirm-destructive-dialog")).toBeTruthy();
    expect(fakes.remove).not.toHaveBeenCalled();
  });

  it("off with downloaded tools: holds the switch while the tools are being removed", () => {
    fakes.config = { enabled: false };
    fakes.status = withPack(OFF, null);
    fakes.removePending = true;
    renderTab();
    expect(switchRow()).toHaveProperty("disabled", true);
    fireEvent.click(switchRow());
    expect(fakes.write).not.toHaveBeenCalled();
  });

  it("on: shows Platforms with each reason and the tools row, and never Remove", () => {
    renderTab();
    expect(
      screen.getByTestId("settings-simulator-platform-ios").textContent,
    ).toContain("Available");
    expect(
      screen.getByTestId("settings-simulator-platform-android").textContent,
    ).toContain("No Android SDK.");
    const ready = screen.getByTestId("settings-simulator-tools-ready");
    expect(ready.textContent).toContain("Installed.");
    expect(ready.textContent).toContain("0.15.3-0.21.25.22.23.3");
    expect(screen.queryByTestId("settings-simulators-remove-tools")).toBeNull();
    // The switch's description carries no platform status while on: the
    // Platforms row says it.
    expect(
      screen.getByTestId("host-overview-mobile-simulators").textContent,
    ).not.toContain("iOS available.");
    fireEvent.click(switchRow());
    expect(fakes.write).toHaveBeenCalledWith({ enabled: false });
  });

  it("shows download progress while installing, and Try again re-asserts the switch after a failure", () => {
    fakes.status = withPack(
      { kind: "installing", reason: null, progress: 0.42 },
      null,
    );
    renderTab();
    expect(
      screen.getByTestId("settings-simulator-tools-installing").textContent,
    ).toContain("42% done");
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe(
      "42",
    );
    cleanup();

    fakes.status = withPack(
      {
        kind: "failed",
        reason: "The download was interrupted.",
        progress: null,
      },
      null,
    );
    renderTab();
    expect(
      screen.getByTestId("settings-simulator-tools-failed").textContent,
    ).toContain("The download was interrupted.");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(fakes.write).toHaveBeenCalledWith({ enabled: true });
  });

  it("keeps the switch off-limits on a host that can run neither platform", () => {
    fakes.config = { enabled: false };
    fakes.status = {
      ...withPack({ kind: "unsupported", reason: null, progress: null }, null),
      installed: null,
      platforms: [
        { platform: "ios", available: false, reason: "No Xcode." },
        { platform: "android", available: false, reason: "No Android SDK." },
      ],
    };
    renderTab();
    expect(switchRow().hasAttribute("disabled")).toBe(true);
    expect(
      screen.getByTestId("host-overview-mobile-simulators").textContent,
    ).toContain("iOS: No Xcode. Android: No Android SDK.");
  });

  describe("setting up with an agent", () => {
    const UNSUPPORTED: SimulatorPackState = {
      kind: "unsupported",
      reason: "No platform can run here.",
      progress: null,
    };

    it("off with a platform that can be set up: holds the switch, hints at setup and starts the agent from the offer", () => {
      fakes.config = { enabled: false };
      fakes.status = {
        ...withPack(UNSUPPORTED, null),
        installed: null,
        platforms: [
          {
            platform: "ios",
            available: false,
            reason: "No Xcode.",
            setupSupported: true,
          },
          {
            platform: "android",
            available: false,
            reason: "No Android SDK.",
            setupSupported: true,
          },
        ],
      };
      renderTab();
      expect(switchRow().hasAttribute("disabled")).toBe(true);
      expect(
        screen.getByTestId("settings-simulators-setup-needed").textContent,
      ).toContain("Set up a platform on Studio Mac to turn this on.");
      expect(
        screen.queryByTestId("settings-simulators-unsupported"),
      ).toBeNull();
      fireEvent.click(screen.getByTestId("settings-simulators-setup-agent"));
      expect(fakes.startSetup).toHaveBeenCalledWith({
        hostName: "Studio Mac",
        status: fakes.status,
      });
      expect(fakes.write).not.toHaveBeenCalled();
    });

    it("on with one platform missing: offers setup beside the Platforms row", () => {
      fakes.status = {
        ...fakes.status,
        platforms: [
          {
            platform: "ios",
            available: true,
            reason: null,
            setupSupported: true,
          },
          {
            platform: "android",
            available: false,
            reason: "No Android SDK.",
            setupSupported: true,
          },
        ],
      };
      renderTab();
      expect(
        screen.getByTestId("settings-simulators-setup-agent"),
      ).toBeTruthy();
      fireEvent.click(screen.getByTestId("settings-simulators-setup-agent"));
      expect(fakes.startSetup).toHaveBeenCalledTimes(1);
    });

    it("offers nothing and says the host cannot run simulators when no platform can be set up here", () => {
      fakes.config = { enabled: false };
      fakes.status = {
        ...withPack(UNSUPPORTED, null),
        installed: null,
        platforms: [
          {
            platform: "ios",
            available: false,
            reason: "iOS needs macOS.",
            setupSupported: false,
          },
          {
            platform: "android",
            available: false,
            reason: "Unsupported processor.",
            setupSupported: false,
          },
        ],
      };
      renderTab();
      expect(
        screen.queryByTestId("settings-simulators-setup-agent"),
      ).toBeNull();
      expect(
        screen.getByTestId("settings-simulators-unsupported").textContent,
      ).toContain("Studio Mac can't run mobile simulators.");
      expect(switchRow().hasAttribute("disabled")).toBe(true);
    });

    it("never offers setup to an older host that does not say whether it can be set up", () => {
      fakes.config = { enabled: false };
      fakes.status = {
        ...withPack(UNSUPPORTED, null),
        installed: null,
        platforms: [
          { platform: "ios", available: false, reason: "No Xcode." },
          { platform: "android", available: false, reason: "No SDK." },
        ],
      };
      renderTab();
      expect(
        screen.queryByTestId("settings-simulators-setup-agent"),
      ).toBeNull();
    });

    it("does not offer setup for an unsupported verdict while a platform is available, and shows the host's reason", () => {
      fakes.config = { enabled: false };
      fakes.status = {
        ...withPack(
          {
            kind: "unsupported",
            reason: "No tools for this processor.",
            progress: null,
          },
          null,
        ),
        installed: null,
        platforms: [
          {
            platform: "ios",
            available: true,
            reason: null,
            setupSupported: true,
          },
          {
            platform: "android",
            available: false,
            reason: "No Android SDK.",
            setupSupported: true,
          },
        ],
      };
      renderTab();
      expect(
        screen.queryByTestId("settings-simulators-setup-agent"),
      ).toBeNull();
      expect(
        screen.getByTestId("host-overview-mobile-simulators").textContent,
      ).toContain("No tools for this processor.");
    });

    it.each([false, true])(
      "disables the offer and explains the unreachable computer (network %s)",
      (blocked) => {
        if (blocked) {
          const authority = mountTestSelectionAuthority({
            hosts: [
              {
                hostId: HOST,
                kind: "remote",
                route: "relay",
                teamOwned: false,
              },
            ],
            pool: "disabled",
          });
          for (let i = 0; i < 3; i++) authority.failUpgrade(HOST);
        }
        fakes.hostReachable = false;
        fakes.config = { enabled: false };
        fakes.status = {
          ...withPack(UNSUPPORTED, null),
          installed: null,
          platforms: [
            {
              platform: "android",
              available: false,
              reason: "No SDK.",
              setupSupported: true,
            },
          ],
        };
        renderTab();
        const button = screen.getByTestId("settings-simulators-setup-agent");
        expect(button.hasAttribute("disabled")).toBe(true);
        expect(
          screen.getByTestId("settings-simulators-setup-agent-offline")
            .textContent,
        ).toContain(
          blocked
            ? "Can't reach Studio Mac from this network. Connect to set up with an agent."
            : "Studio Mac is offline. Reconnect it to set up with an agent.",
        );
        fireEvent.click(button);
        expect(fakes.startSetup).not.toHaveBeenCalled();
      },
    );
  });

  describe("the switch while the host's capability is unknown", () => {
    it("holds the switch off while the status read is pending", () => {
      fakes.config = { enabled: false };
      fakes.readStatus.mockImplementation(() => new Promise(() => {}));
      renderTabUncached();
      expect(switchRow().hasAttribute("disabled")).toBe(true);
      expect(
        screen.getByTestId("host-overview-mobile-simulators").textContent,
      ).toContain("Checking what Studio Mac can run.");
      fireEvent.click(switchRow());
      expect(fakes.write).not.toHaveBeenCalled();
    });

    it("holds the switch off when the read fails and offers Check again", async () => {
      fakes.config = { enabled: false };
      fakes.readStatus.mockImplementation(() =>
        Promise.reject(new Error("offline")),
      );
      renderTabUncached();
      await waitFor(() =>
        expect(
          screen.getByTestId("host-overview-mobile-simulators").textContent,
        ).toContain("Couldn't check what Studio Mac can run."),
      );
      expect(switchRow().hasAttribute("disabled")).toBe(true);
      expect(
        screen.getByTestId("settings-simulators-check-again"),
      ).toBeTruthy();
    });

    it("never holds the switch from turning off", () => {
      fakes.config = { enabled: true };
      fakes.readStatus.mockImplementation(() => new Promise(() => {}));
      renderTabUncached();
      expect(switchRow().hasAttribute("disabled")).toBe(false);
      fireEvent.click(switchRow());
      expect(fakes.write).toHaveBeenCalledWith({ enabled: false });
    });
  });

  describe("Check again", () => {
    const NEITHER: SimulatorStatusResponse = {
      platforms: [
        { platform: "ios", available: false, reason: "No Xcode." },
        { platform: "android", available: false, reason: "No Android SDK." },
      ],
      packState: { kind: "unsupported", reason: null, progress: null },
      packVersion: null,
      installed: null,
    };
    const BOTH: SimulatorStatusResponse = {
      ...NEITHER,
      platforms: [
        { platform: "ios", available: true, reason: null },
        { platform: "android", available: true, reason: null },
      ],
      packState: OFF,
    };
    const LIST_KEY = hostQueryKeys.method<HostRpcRegistry, "simulator.list">(
      HOST,
      "simulator.list",
      { epicId: "epic-1" },
    );
    /** The palette's inventory: its own `simulator.list`, under the instances scope. */
    const INVENTORY_KEY = hostQueryKeys.simulatorInventory(
      HOST,
      "epic-1",
      true,
    );
    const OTHER_HOST_STATUS_KEY = hostQueryKeys.method<
      HostRpcRegistry,
      "simulator.status"
    >("host-2", "simulator.status", {});

    function checkAgain(): HTMLElement {
      return screen.getByRole("button", { name: "Check again" });
    }

    /** The settings row whose label reads `label`. */
    function rowLabelled(label: string): HTMLElement {
      const row = screen.getByText(label, { exact: true }).parentElement
        ?.parentElement;
      if (row === null || row === undefined) throw new Error(`no ${label} row`);
      return row;
    }

    /** The host's next `simulator.status` answer, held until the case releases it. */
    function holdNextStatus(): (answer: SimulatorStatusResponse) => void {
      let release: (answer: SimulatorStatusResponse) => void = () => undefined;
      fakes.readStatus.mockImplementationOnce(
        () =>
          new Promise<SimulatorStatusResponse>((resolve) => {
            release = resolve;
          }),
      );
      return (answer) => {
        release(answer);
      };
    }

    it("off: sits beside the disabled switch, re-reads this host's status, list and inventory, spins while the read is out, and the new answer enables the switch", async () => {
      fakes.config = { enabled: false };
      fakes.status = NEITHER;
      const queryClient = renderTab();
      queryClient.setQueryData(LIST_KEY, { simulators: [] });
      queryClient.setQueryData(INVENTORY_KEY, []);
      queryClient.setQueryData(OTHER_HOST_STATUS_KEY, NEITHER);
      expect(switchRow().hasAttribute("disabled")).toBe(true);
      expect(rowLabelled("Use mobile simulators").contains(checkAgain())).toBe(
        true,
      );
      const answer = holdNextStatus();

      fireEvent.click(checkAgain());

      await waitFor(() => {
        expect(checkAgain()).toHaveProperty("disabled", true);
      });
      expect(
        screen.queryByTestId("settings-simulators-check-again-spinner"),
      ).not.toBeNull();
      expect(fakes.readStatus).toHaveBeenCalledTimes(1);
      expect(queryClient.getQueryState(LIST_KEY)?.isInvalidated).toBe(true);
      expect(queryClient.getQueryState(INVENTORY_KEY)?.isInvalidated).toBe(
        true,
      );
      expect(
        queryClient.getQueryState(OTHER_HOST_STATUS_KEY)?.isInvalidated,
      ).toBe(false);

      answer(BOTH);

      await waitFor(() => {
        expect(switchRow().hasAttribute("disabled")).toBe(false);
      });
      expect(
        screen.getByTestId("host-overview-mobile-simulators").textContent,
      ).toContain("iOS available. Android available.");
      // Nothing is unavailable any more, so there is nothing to check.
      expect(screen.queryByRole("button", { name: "Check again" })).toBeNull();
    });

    it("on: sits on the Platforms row, and the platform the host now finds reads Available", async () => {
      const queryClient = renderTab();
      queryClient.setQueryData(LIST_KEY, { simulators: [] });
      const platforms = rowLabelled("Platforms");
      expect(platforms.contains(checkAgain())).toBe(true);
      expect(rowLabelled("Use mobile simulators").contains(checkAgain())).toBe(
        false,
      );
      const answer = holdNextStatus();

      fireEvent.click(checkAgain());

      await waitFor(() => {
        expect(checkAgain()).toHaveProperty("disabled", true);
      });
      expect(queryClient.getQueryState(LIST_KEY)?.isInvalidated).toBe(true);

      answer({ ...fakes.status, platforms: BOTH.platforms });

      await waitFor(() => {
        expect(
          screen.getByTestId("settings-simulator-platform-android").textContent,
        ).toContain("Available");
      });
      expect(screen.queryByRole("button", { name: "Check again" })).toBeNull();
    });

    it("is not drawn while every platform is available, on or off", () => {
      fakes.status = { ...fakes.status, platforms: BOTH.platforms };
      renderTab();
      expect(screen.queryByRole("button", { name: "Check again" })).toBeNull();
      cleanup();

      fakes.config = { enabled: false };
      renderTab();
      expect(screen.queryByRole("button", { name: "Check again" })).toBeNull();
    });
  });

  describe("on a @1.1 host", () => {
    beforeEach(() => {
      fakes.negotiated = { major: 1, minor: 1 };
      fakes.methodSupport["simulator.instances"] = true;
      fakes.config = { enabled: true, idleMinutes: 15 };
      fakes.instances = [RUNNING];
    });

    it("lists what runs now with the Agent badge and the tasks holding it", () => {
      renderTab();
      const row = screen.getByTestId("host-overview-simulator-udid-1");
      expect(within(row).getByText("Agent")).toBeTruthy();
      expect(row.textContent).toContain("iOS 18.0");
      expect(
        screen.getByTestId("host-overview-simulator-tasks-udid-1").textContent,
      ).toBe("Open inepic-1+1 other");
    });

    it("links each task it can see by title, falling back to the short id", () => {
      fakes.instances = [
        {
          ...RUNNING,
          tasks: [{ epicId: "epic-1" }, { epicId: "01JABCDEFGHJKMNP" }],
          otherTaskCount: 0,
        },
      ];
      fakes.titles = new Map([["epic-1", "Checkout flow"]]);
      renderTab();
      const tasks = screen.getByTestId("host-overview-simulator-tasks-udid-1");
      expect(tasks.textContent).not.toContain("other");
      fireEvent.click(
        within(tasks).getByRole("button", { name: "Open task Checkout flow" }),
      );
      expect(fakes.openTask).toHaveBeenCalledWith("epic-1");
      fireEvent.click(
        within(tasks).getByRole("button", { name: "Open task 01JABCDE" }),
      );
      expect(fakes.openTask).toHaveBeenLastCalledWith("01JABCDEFGHJKMNP");
    });

    it("powers off with confirm false first and closes nothing more when the host just does it", async () => {
      fakes.powerOff.mockResolvedValueOnce({
        kind: "powered-off",
        instanceKey: "udid-1",
      });
      renderTab();

      fireEvent.click(
        screen.getByTestId("host-overview-simulator-power-off-udid-1"),
      );

      await waitFor(() => {
        expect(fakes.powerOff).toHaveBeenCalledTimes(1);
      });
      expect(fakes.powerOff).toHaveBeenCalledWith({
        instanceKey: "udid-1",
        confirm: false,
      });
      expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
    });

    it("asks when the host answers confirm-required, and its confirm sends confirm: true", async () => {
      fakes.powerOff
        .mockResolvedValueOnce({
          kind: "confirm-required",
          instanceKey: "udid-1",
        })
        .mockResolvedValueOnce({ kind: "powered-off", instanceKey: "udid-1" });
      renderTab();

      fireEvent.click(
        screen.getByTestId("host-overview-simulator-power-off-udid-1"),
      );

      const dialog = await screen.findByTestId("confirm-destructive-dialog");
      expect(dialog.textContent).toContain("Power off iPhone 16?");
      expect(fakes.powerOff).toHaveBeenCalledTimes(1);

      fireEvent.click(screen.getByTestId("confirm-action"));

      await waitFor(() => {
        expect(fakes.powerOff).toHaveBeenCalledTimes(2);
      });
      expect(fakes.powerOff).toHaveBeenNthCalledWith(2, {
        instanceKey: "udid-1",
        confirm: true,
      });
    });

    it("writes the idle window as { enabled: null, idleMinutes } so it never touches the switch", () => {
      renderTab();
      const input = screen.getByTestId("settings-simulators-idle-minutes");
      expect(input).toHaveProperty("value", "15");

      fireEvent.change(input, { target: { value: "45" } });
      fireEvent.blur(input);

      expect(fakes.write).toHaveBeenCalledTimes(1);
      expect(fakes.write).toHaveBeenCalledWith({
        enabled: null,
        idleMinutes: 45,
      });
    });

    it("writes nothing for an out-of-range idle window or a blur with no typed draft", () => {
      renderTab();
      const input = screen.getByTestId("settings-simulators-idle-minutes");

      fireEvent.blur(input);
      fireEvent.change(input, { target: { value: "0" } });
      fireEvent.blur(input);
      fireEvent.change(input, { target: { value: "99999" } });
      fireEvent.blur(input);

      expect(fakes.write).not.toHaveBeenCalled();
    });

    it("writes a typed value that equals the stale prop, since the prop may lag the host's actual value", () => {
      renderTab();
      const input = screen.getByTestId("settings-simulators-idle-minutes");

      fireEvent.change(input, { target: { value: "" } });
      fireEvent.change(input, { target: { value: "15" } });
      fireEvent.blur(input);

      expect(fakes.write).toHaveBeenCalledTimes(1);
      expect(fakes.write).toHaveBeenCalledWith({
        enabled: null,
        idleMinutes: 15,
      });
    });

    it("counts the running instances on the tab trigger", () => {
      fakes.instances = [RUNNING, { ...RUNNING, instanceKey: "udid-2" }];
      render(<HostOverviewSimulatorsCount client={null} hostId={HOST} />);
      expect(
        screen
          .getByTestId("host-overview-simulators-count")
          .getAttribute("data-count"),
      ).toBe("2");
    });
  });

  it("draws neither Running now nor the idle window on a host that is not @1.1", () => {
    fakes.config = { enabled: true, idleMinutes: 15 };
    fakes.instances = [RUNNING];
    fakes.negotiated = { major: 1, minor: 0 };
    renderTab();
    expect(screen.queryByTestId("host-overview-simulator-udid-1")).toBeNull();
    expect(screen.queryByTestId("settings-simulators-idle-minutes")).toBeNull();
  });
});
