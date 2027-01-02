import {
  describe,
  expect,
  it,
  vi,
  afterEach,
  beforeEach,
  type Mock,
} from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import type {
  HostListItem,
  HostOwnerPrincipal,
  HostSandboxState,
} from "@traycer/protocol/host/host-status";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import {
  buildAutomationHostScopeOptionFixture,
  hostScopeFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import { LocalRecoveryDangerZone } from "@/components/settings/host-scope/host-danger-zone";
import { HostRemovalHarness } from "@/components/settings/host-scope/__tests__/host-removal-harness";
import {
  ConfigurationSourceContext,
  type ConfigurationRole,
} from "@/components/settings/environment/configuration-source";
import { teamConfigSource } from "@/components/settings/panels/__tests__/team-config-source-fixture";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";

vi.mock(import("@/lib/keybindings/platform"), async (importOriginal) => ({
  ...(await importOriginal()),
  isMac: () => false,
  isWindows: () => true,
}));

const destroySandbox = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/sandboxes/use-sandbox-destroy-mutation", () => ({
  useSandboxDestroy: () => ({ mutate: destroySandbox }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-operation", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/sandboxes/use-sandbox-operation")
  >()),
  useSandboxOperation: () => null,
}));
vi.mock("@/hooks/sandboxes/use-sandbox-session-report", () => ({
  useSandboxSessionReport: () => ({ report: { kind: "unknown" } }),
}));

vi.mock("@/components/host/host-restart-sessions", () => ({
  KnownHostSessionsList: () => null,
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useRouter: () => null,
  useNavigate: () => vi.fn(),
}));

import { isConcealed } from "@/components/settings/host-scope/concealment-test-helpers";

/**
 * What takes a host away: removing this computer's install locally, removing a
 * remote host from the account, or destroying a sandbox. Each is the last item
 * of the host's menu; only the empty-account recovery has a Danger zone.
 * File edit snapshots live on Data and their host-bound clear behavior is
 * covered by `host-overview-data-tab.test.tsx`.
 */

// `vi.hoisted` makes these bindings available to the hoisted `vi.mock` below.
const {
  removeFromAccountSpy,
  removeFromAccountHostIds,
  removeForGoodSpy,
  removeForGoodHostIds,
}: {
  readonly removeFromAccountSpy: Mock;
  /** Which host id the account-removal hook was BOUND to, per render. */
  readonly removeFromAccountHostIds: string[];
  readonly removeForGoodSpy: Mock;
  readonly removeForGoodHostIds: string[];
} = vi.hoisted(() => ({
  removeFromAccountSpy: vi.fn(),
  removeFromAccountHostIds: [],
  removeForGoodSpy: vi.fn(),
  removeForGoodHostIds: [],
}));

// "Remove from account" and "Remove for good" are ACCOUNT writes, not host RPC
// and not the local bridge — they go out through `AuthService` over the host
// binding. Mocked at the hook the way this suite already mocks the uninstall hook, so the row's
// gating and copy can be tested without standing up an auth boundary.
vi.mock("@/hooks/auth/use-deregister-host-mutation", () => ({
  useDeregisterHostFromAccount: (hostId: string) => {
    removeFromAccountHostIds.push(hostId);
    return { mutate: removeFromAccountSpy, isPending: false };
  },
  useRemoveHostForGood: (hostId: string) => {
    removeForGoodHostIds.push(hostId);
    return { mutate: removeForGoodSpy, isPending: false };
  },
}));

// Mutable so a test can put this shell on the desktop branch. `RemoveTraycerRow`
// returns null without the bridge, so with a fixed `null` here the local
// half of this component could never render and its gating went unexercised.
const runnerHostMock: { hostManagement: object | null } = vi.hoisted(() => ({
  hostManagement: null,
}));

const uninstallMock = vi.hoisted(() => ({
  data: null as {
    // The completed arm of `TraycerUninstallResult`; the row switches on it.
    readonly kind: "removed";
    readonly removedHost: boolean;
    readonly serviceRegistrationRetained: boolean | null;
    readonly serviceWarning: string | null;
  } | null,
  mutate: vi.fn(),
}));

vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({
    hostManagement: runnerHostMock.hostManagement,
    traycerCli: null,
  }),
}));

// No host started in a terminal in any row here: this suite renders without a
// QueryClient, and `host-removal-foreground.test.tsx` covers the real hook.
vi.mock("@/hooks/host/use-local-host-foreground-run", () => ({
  useLocalHostForegroundRun: () => false,
}));

vi.mock("@/hooks/runner/use-runner-uninstall-traycer-mutation", () => ({
  useRunnerUninstallTraycer: () => ({
    mutate: uninstallMock.mutate,
    isPending: false,
  }),
}));

vi.mock("@/hooks/runner/use-runner-traycer-removed", () => ({
  useRunnerTraycerRemoved: () => uninstallMock.data,
}));

vi.mock("@/hooks/runner/use-runner-host-removal-state-query", () => ({
  useRunnerHostRemovalStateQuery: () => ({
    data: { removedByUser: false, removalIncomplete: false },
  }),
}));

// A real client over a mock messenger, not a chained assertion — the repo's
// lint forbids `as unknown as` in tests too, and rightly: a cast here would
// also hide the day this component starts calling something the stub lacks.
const SOME_CLIENT: HostClient<HostRpcRegistry> =
  new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => undefined },
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "req-danger-zone-test",
      handlers: {},
    }),
  });

const TEAM_OWNER: HostOwnerPrincipal = {
  kind: "team",
  id: "team-a",
  name: "Alpha",
};
const PERSON_OWNER: HostOwnerPrincipal = { kind: "user", id: "user-me" };

function registeredRemoteHost(
  hostId: string,
  owner: HostOwnerPrincipal,
): HostScopeOption {
  const kind = "personal";
  const item: HostListItem = {
    hostId,
    displayName: hostId,
    platform: "linux-x64",
    kind,
    publicKey: "pk",
    createdAt: new Date(0).toISOString(),
    updatePolicy: "manual",
    status: {
      connectivity: "connectable",
      viewerReachability: "unknown",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "1.4.2",
      lastSeenAt: null,
    },
    owner,
  };
  return hostScopeOptionFixture({
    hostId,
    name: hostId,
    isLocalMachine: false,
    isActive: false,
    connectable: true,
    kind,
    item,
    sandbox: null,
  });
}

function renderAsEditor(host: HostScopeOption) {
  const scope = hostScopeFixture({ host, status: "unreachable" });
  const queryClient = new QueryClient();
  const tree = (role: ConfigurationRole) => (
    <QueryClientProvider client={queryClient}>
      <ConfigurationSourceContext.Provider value={teamConfigSource(role)}>
        <HostRemovalHarness scope={scope} />
      </ConfigurationSourceContext.Provider>
    </QueryClientProvider>
  );
  const view = render(tree("editor"));
  return (role: ConfigurationRole) => view.rerender(tree(role));
}

beforeEach(() => {
  destroySandbox.mockClear();
  removeFromAccountSpy.mockClear();
  removeFromAccountHostIds.length = 0;
  removeForGoodSpy.mockClear();
  removeForGoodHostIds.length = 0;
  runnerHostMock.hostManagement = null;
  uninstallMock.data = null;
  uninstallMock.mutate.mockClear();
});

// Explicit so a previous test's dialog cannot leave its portal mounted while
// the next test asks about a removal action.
afterEach(cleanup);

describe("removing a host", () => {
  it("renders nothing when the scope resolved to no host", () => {
    // A destructive zone with no subject is the shape that let a wipe be aimed
    // at whatever the ambient client happened to be.
    const { container } = render(
      <HostRemovalHarness
        scope={hostScopeFixture({
          host: null,
          status: "vanished",
          vanishedHostId: "gone",
        })}
      />,
    );
    expect(container.firstChild).toBeNull();
  });

  it("offers no removal for an unregistered remote host", () => {
    render(
      <HostRemovalHarness
        scope={hostScopeFixture({
          host: hostScopeOptionFixture({
            hostId: "host-b",
            name: "host-b",
            isLocalMachine: false,
            registered: false,
          }),
          status: "unreachable",
          client: null,
        })}
      />,
    );
    expect(screen.queryByRole("menuitem")).toBeNull();
  });

  it("offers no removal for this computer without its uninstall bridge", () => {
    render(
      <HostRemovalHarness
        scope={hostScopeFixture({
          host: hostScopeOptionFixture({
            hostId: "host-local",
            name: "This Mac",
            isLocalMachine: true,
          }),
          status: "ready",
          client: SOME_CLIENT,
        })}
      />,
    );
    expect(screen.queryByRole("menuitem")).toBeNull();
  });

  it("keeps Remove Traycer reachable while this computer's host is down", () => {
    // The regression, and the one that mattered most: `RemoveTraycerRow` calls
    // `hostManagement.uninstallTraycer()` over the LOCAL CLI bridge, not host
    // RPC. Gating the whole zone on a dialable route took the only way to
    // remove a broken install out of the app precisely when the host is
    // stopped or wedged — the sole state anyone reaches for it in.
    runnerHostMock.hostManagement = { uninstallTraycer: vi.fn() };
    render(
      <HostRemovalHarness
        scope={hostScopeFixture({
          host: hostScopeOptionFixture({
            hostId: "host-local",
            name: "This Mac",
            isLocalMachine: true,
            connectable: false,
          }),
          status: "unreachable",
          client: null,
        })}
      />,
    );

    const removeRow = screen.getByTestId("settings-remove-traycer");
    expect(isConcealed(removeRow)).toBe(false);
    expect(
      screen.queryByTestId("settings-clear-file-edit-snapshots"),
    ).toBeNull();
  });

  it("offers a retry that asks again when the service is positively retained", () => {
    runnerHostMock.hostManagement = { uninstallTraycer: vi.fn() };
    uninstallMock.data = {
      kind: "removed",
      removedHost: true,
      serviceRegistrationRetained: true,
      serviceWarning: null,
    };

    render(
      <QueryClientProvider client={new QueryClient()}>
        <LocalRecoveryDangerZone />
      </QueryClientProvider>,
    );

    expect(screen.getByText("Traycer removal incomplete")).not.toBeNull();
    expect(
      screen.getByText("The background service is still registered", {
        exact: false,
      }),
    ).not.toBeNull();
    expect(screen.queryByText("Traycer removed")).toBeNull();
    expect(screen.queryByTestId("settings-quit-after-uninstall")).toBeNull();
    fireEvent.click(screen.getByTestId("settings-retry-uninstall"));
    screen.getByRole("dialog", { name: "Remove Traycer from this computer?" });
    expect(uninstallMock.mutate).not.toHaveBeenCalled();
  });

  it("reports unknown service teardown without offering a pointless retry", () => {
    runnerHostMock.hostManagement = { uninstallTraycer: vi.fn() };
    uninstallMock.data = {
      kind: "removed",
      removedHost: true,
      serviceRegistrationRetained: null,
      serviceWarning: null,
    };

    render(<LocalRecoveryDangerZone />);

    expect(screen.getByText("Traycer removal unverified")).not.toBeNull();
    expect(
      screen.getByText("traycer host service status", { exact: false }),
    ).not.toBeNull();
    expect(screen.queryByText("Traycer removed")).toBeNull();
    expect(screen.queryByTestId("settings-quit-after-uninstall")).toBeNull();
    expect(screen.queryByTestId("settings-retry-uninstall")).toBeNull();
  });

  // The host's Scheduled Task is another Windows user's: the removal left it
  // alone on purpose and removed everything of this account's, so the row is
  // the finished one with the warning - not "incomplete", no retry.
  it("a removal that left another Windows user's task shows the removed row with the warning, Quit, and no retry", () => {
    runnerHostMock.hostManagement = { uninstallTraycer: vi.fn() };
    const warning =
      "The Traycer Host task on this PC is owned by another Windows user, so it was left in place; everything of yours was removed.";
    uninstallMock.data = {
      kind: "removed",
      removedHost: true,
      serviceRegistrationRetained: true,
      serviceWarning: warning,
    };

    render(<LocalRecoveryDangerZone />);

    expect(
      screen.getByTestId("settings-remove-traycer-service-warning").textContent,
    ).toBe(warning);
    expect(screen.getByText(/Settings › Apps › Installed apps/)).toBeTruthy();
    expect(screen.getByTestId("settings-quit-after-uninstall")).not.toBeNull();
    expect(screen.queryByTestId("settings-retry-uninstall")).toBeNull();
    expect(screen.queryByText("Traycer removal incomplete")).toBeNull();
    expect(screen.queryByText("Traycer removal unverified")).toBeNull();
  });

  it("keeps remote account removal available while the host is unreachable", () => {
    render(
      <HostRemovalHarness
        scope={hostScopeFixture({
          host: registeredRemoteHost("host-b", PERSON_OWNER),
          status: "unreachable",
          client: null,
        })}
      />,
    );
    expect(
      screen.getByTestId("settings-remove-host-from-account"),
    ).not.toBeNull();
    expect(screen.queryByTestId("settings-remove-traycer")).toBeNull();
    expect(
      screen.queryByTestId("settings-clear-file-edit-snapshots"),
    ).toBeNull();
  });

  it("keeps uninstall reachable in the empty-account recovery state", () => {
    // "No host row" is an enrollment fact, not an installation fact: an
    // install that completed while sign-in did not leaves components on this
    // machine with nothing in the account — and this page is the only
    // uninstall surface. The recovery variant renders the local-bridge row
    // without any host in hand.
    runnerHostMock.hostManagement = { uninstallTraycer: vi.fn() };
    render(<LocalRecoveryDangerZone />);
    expect(screen.getByTestId("host-danger-zone")).not.toBeNull();
    expect(screen.getByTestId("settings-remove-traycer")).not.toBeNull();
    // Recovery contains only the local uninstall row; snapshots now live on
    // the Data tab for a host that can answer their RPCs.
  });

  it("renders no recovery zone at all without the local bridge", () => {
    // Web / remote shells have no uninstall verb; an empty danger group
    // would be a heading with nothing under it.
    runnerHostMock.hostManagement = null;
    const { container } = render(<LocalRecoveryDangerZone />);
    expect(container.firstChild).toBeNull();
  });

  it("offers Remove Traycer only for this computer's host", () => {
    // The bridge must be present: without it the row is withheld for a reason
    // unrelated to locality, and this absence assertion would pass vacuously.
    runnerHostMock.hostManagement = { uninstallTraycer: vi.fn() };
    render(
      <HostRemovalHarness
        scope={hostScopeFixture({
          host: registeredRemoteHost("host-b", PERSON_OWNER),
          status: "ready",
          client: SOME_CLIENT,
        })}
      />,
    );
    expect(screen.queryByText(/Remove Traycer/)).toBeNull();
  });

  it("keeps the uninstall retry visible but blocked for a viewer, then enables it when access returns", () => {
    runnerHostMock.hostManagement = { uninstallTraycer: vi.fn() };
    uninstallMock.data = {
      kind: "removed",
      removedHost: true,
      serviceRegistrationRetained: true,
      serviceWarning: null,
    };
    const changeRole = renderAsEditor(
      hostScopeOptionFixture({ hostId: "host-local" }),
    );
    changeRole("viewer");
    const retry = screen.getByTestId<HTMLButtonElement>(
      "settings-retry-uninstall",
    );
    expect(retry.disabled).toBe(true);
    fireEvent.click(retry);
    expect(screen.queryByRole("dialog")).toBeNull();

    changeRole("editor");
    fireEvent.click(screen.getByTestId("settings-retry-uninstall"));
    screen.getByRole("dialog", { name: "Remove Traycer from this computer?" });
  });

  it.each(["Remove Traycer", "Remove from account", "Remove for good"])(
    "withdraws %s on demotion and keeps it closed when edit access returns",
    (action) => {
      runnerHostMock.hostManagement = { uninstallTraycer: vi.fn() };
      const host =
        action === "Remove Traycer"
          ? hostScopeOptionFixture({ hostId: "host-local" })
          : registeredRemoteHost("host-b", PERSON_OWNER);
      const changeRole = renderAsEditor(host);
      fireEvent.click(
        screen.getByRole("menuitem", { name: new RegExp(`^${action}`) }),
      );
      screen.getByRole("dialog");
      changeRole("viewer");
      expect(screen.queryByRole("dialog")).toBeNull();
      changeRole("editor");
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(uninstallMock.mutate).not.toHaveBeenCalled();
      expect(removeFromAccountSpy).not.toHaveBeenCalled();
      expect(removeForGoodSpy).not.toHaveBeenCalled();
    },
  );

  it("offers Remove for good for the person's own registered remote computer", () => {
    render(
      <HostRemovalHarness
        scope={hostScopeFixture({
          host: registeredRemoteHost("host-b", PERSON_OWNER),
          status: "unreachable",
          client: null,
        })}
      />,
    );

    fireEvent.click(screen.getByTestId("settings-remove-host-for-good"));
    const dialog = screen.getByRole("dialog", {
      name: "Remove host-b for good?",
    });
    expect(dialog.textContent).toMatch(/you can't undo it/i);
    expect(dialog.textContent).toMatch(/it comes back as a new one/i);
    expect(removeForGoodHostIds).toContain("host-b");
    expect(removeForGoodSpy).not.toHaveBeenCalled();

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Remove for good" }),
    );
    expect(removeForGoodSpy).toHaveBeenCalledTimes(1);
    expect(removeFromAccountSpy).not.toHaveBeenCalled();
  });

  it.each([
    {
      title: "a team's computer",
      host: registeredRemoteHost("host-team", TEAM_OWNER),
    },
    {
      title: "a sandbox",
      host: {
        ...registeredRemoteHost("host-sbx", PERSON_OWNER),
        sandbox: buildAutomationHostScopeOptionFixture({
          state: "released",
          registryState: "released",
          updating: false,
          connectivity: "connectable",
        }).sandbox,
      },
    },
    {
      title: "this computer",
      host: hostScopeOptionFixture({
        hostId: "host-local",
        name: "This Mac",
        isLocalMachine: true,
      }),
    },
  ])("does not offer Remove for good for $title", ({ host }) => {
    runnerHostMock.hostManagement = { uninstallTraycer: vi.fn() };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <HostRemovalHarness
          scope={hostScopeFixture({ host, status: "unreachable" })}
        />
      </QueryClientProvider>,
    );

    // The menu is up, so the absence is the removal's and not the page's.
    expect(screen.getByRole("menu")).toBeDefined();
    expect(screen.queryByTestId("settings-remove-host-for-good")).toBeNull();
  });

  it("offers Remove from account for a remote host, and never the word deregister", () => {
    // The remote counterpart to Remove Traycer, on a THIRD capability plane:
    // an account write that needs no route to the machine.
    //
    // The copy rule is not a style preference. This app already says
    // "Deregister" in the Installation group on the same tab, for OS-SERVICE
    // deregistration — a machine-local repair with nothing in common with
    // ending a host's membership of an account. Two destructive controls
    // sharing a verb is how someone reaches for the wrong one.
    runnerHostMock.hostManagement = { uninstallTraycer: vi.fn() };
    render(
      <HostRemovalHarness
        scope={hostScopeFixture({
          host: registeredRemoteHost("host-b", PERSON_OWNER),
          status: "ready",
          client: SOME_CLIENT,
        })}
      />,
    );

    const row = screen.getByTestId("settings-remove-host-from-account");
    expect(isConcealed(row)).toBe(false);
    expect(screen.getByRole("menu").textContent).not.toMatch(/deregister/i);
    // Bound to the host it is rendered for — the hook, the button and the
    // dialog all close over the same id, so a scope change cannot retarget it.
    expect(removeFromAccountHostIds).toContain("host-b");
  });

  it("withholds ordinary account removal for a team-owned physical host", () => {
    const hostId = "host-team";
    render(
      <HostRemovalHarness
        scope={hostScopeFixture({
          host: registeredRemoteHost(hostId, TEAM_OWNER),
          status: "ready",
          client: SOME_CLIENT,
        })}
      />,
    );

    expect(
      screen.queryByTestId("settings-remove-host-from-account"),
    ).toBeNull();
    expect(removeFromAccountHostIds).toHaveLength(0);
    expect(removeFromAccountSpy).not.toHaveBeenCalled();
  });

  it("does not offer account removal for this computer's host", () => {
    // This computer gets Remove Traycer, which actually removes something.
    // Offering both would present two destructive buttons whose difference is
    // invisible until afterwards.
    runnerHostMock.hostManagement = { uninstallTraycer: vi.fn() };
    render(
      <HostRemovalHarness
        scope={hostScopeFixture({
          host: hostScopeOptionFixture({
            hostId: "host-local",
            name: "This Mac",
            isLocalMachine: true,
          }),
          status: "ready",
          client: SOME_CLIENT,
        })}
      />,
    );
    expect(
      screen.queryByTestId("settings-remove-host-from-account"),
    ).toBeNull();
    expect(screen.getByTestId("settings-remove-traycer")).not.toBeNull();
  });

  it("withholds account removal for a host that has no registry row", () => {
    // A directory-only host has no account membership to end, so the row would
    // be a destructive control with nothing behind it.
    render(
      <HostRemovalHarness
        scope={hostScopeFixture({
          host: hostScopeOptionFixture({
            hostId: "host-b",
            isLocalMachine: false,
            registered: false,
          }),
          status: "ready",
          client: SOME_CLIENT,
        })}
      />,
    );
    expect(
      screen.queryByTestId("settings-remove-host-from-account"),
    ).toBeNull();
  });

  it("destroys the scoped sandbox after typing its name in the lifecycle confirmation", () => {
    const sandbox = sandboxSummaryFixture({
      hostId: "host-sbx",
      displayName: "Build box",
      state: "stopped",
    });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <HostRemovalHarness
          scope={hostScopeFixture({
            host: hostScopeOptionFixture({
              hostId: sandbox.hostId,
              isLocalMachine: false,
              sandbox: {
                state: sandbox.state,
                registryState: sandbox.state,
                frozen: false,
                summary: sandbox,
                ownerKind: "user",
                teamOwned: false,
              },
            }),
            status: "unreachable",
          })}
        />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole("menuitem", { name: /^Destroy/ }));
    const dialog = within(
      screen.getByRole("dialog", { name: "Destroy Build box?" }),
    );
    const confirm = dialog.getByRole<HTMLButtonElement>("button", {
      name: "Destroy",
    });

    expect(confirm.disabled).toBe(true);
    fireEvent.change(dialog.getByLabelText("Type the name to confirm"), {
      target: { value: sandbox.displayName },
    });
    fireEvent.click(confirm);

    expect(destroySandbox).toHaveBeenCalledTimes(1);
    expect(removeFromAccountSpy).not.toHaveBeenCalled();
  });

  describe("a team pod's Destroy, built from the registry with the list read standing", () => {
    /** The real builder's host row for a released pod, as a team's. */
    function teamPod(registryState: HostSandboxState | null): HostScopeOption {
      const built = buildAutomationHostScopeOptionFixture({
        state: "released",
        registryState,
        updating: false,
        connectivity: "connectable",
      });
      if (built.sandbox === null) throw new Error("expected a sandbox row");
      return {
        ...built,
        sandbox: { ...built.sandbox, ownerKind: "team", teamOwned: true },
      };
    }

    function openDestroy(host: HostScopeOption): HTMLElement {
      render(
        <QueryClientProvider client={new QueryClient()}>
          <HostRemovalHarness
            scope={hostScopeFixture({ host, status: "unreachable" })}
          />
        </QueryClientProvider>,
      );
      fireEvent.click(screen.getByRole("menuitem", { name: /^Destroy/ }));
      return screen.getByRole("dialog");
    }

    it("lets a team viewer destroy a pod", () => {
      const pod = teamPod("awake");
      const changeRole = renderAsEditor(pod);
      changeRole("viewer");
      const destroy = screen.getByRole("menuitem", { name: /^Destroy/ });
      expect(destroy.getAttribute("aria-disabled")).toBeNull();
      fireEvent.click(destroy);
      fireEvent.change(screen.getByLabelText("Type the name to confirm"), {
        target: { value: pod.sandbox?.summary?.displayName },
      });
      fireEvent.click(screen.getByTestId("confirm-action"));
      expect(destroySandbox).toHaveBeenCalledTimes(1);
    });

    it.each(["starting", "awake", null] as const)(
      "warns of running shells while the registry has the pod %s",
      (registryState) => {
        const dialog = openDestroy(teamPod(registryState));
        expect(dialog.textContent).toContain(
          "Destroying this pod ends any running shells.",
        );
        expect(dialog.textContent).not.toContain("Nothing is running on it.");
        expect(
          within(dialog).getByTestId("sandbox-confirm-sessions"),
        ).toBeDefined();
      },
    );

    it("says nothing runs when the registry also has the pod released (V8)", () => {
      const dialog = openDestroy(teamPod("released"));
      expect(dialog.textContent).toContain(
        "Nothing is running on it. The disk and its files are lost. Published chat history stays readable.",
      );
      expect(
        within(dialog).queryByTestId("sandbox-confirm-sessions"),
      ).toBeNull();
    });
  });

  it("tells the truth in the confirmation: nothing is uninstalled, and the host does NOT come back on its own", () => {
    // Pinned because the copy is a claim about behaviour the client does not
    // decide. `POST /api/v3/hosts/:id/deregister` stamps `deregisteredAt` and
    // clears the presence lease: no revoke, nothing touched on the box. The
    // computer then stays out of the account, even while it runs and holds its
    // sign-in, until someone signs in on that computer after the removal; that
    // sign-in brings back the same id with its name and settings. The sign-in
    // service decides this when the host enrols.
    //
    // This asserts the NEGATIVE claim explicitly. A dialog that quietly
    // promises self-recovery is worse than one that says nothing: it is the
    // reason someone would leave a host removed and expect it back.
    runnerHostMock.hostManagement = { uninstallTraycer: vi.fn() };
    render(
      <HostRemovalHarness
        scope={hostScopeFixture({
          host: registeredRemoteHost("host-b", PERSON_OWNER),
          status: "ready",
          client: SOME_CLIENT,
        })}
      />,
    );
    expect(removeFromAccountHostIds).toContain("host-b");
    fireEvent.click(screen.getByTestId("settings-remove-host-from-account"));
    const dialog = screen.getByRole("dialog");
    const copy = dialog.textContent;
    expect(copy).toMatch(/nothing on that computer changes/i);
    // The negative, stated rather than implied.
    expect(copy).toMatch(/won't rejoin on its own/i);
    // The way back: the row is deregistered, not revoked, so a sign-in on that
    // computer restores the same host.
    expect(copy).toMatch(/signing in again on that computer adds it back/i);
    expect(copy).toMatch(/with the same name and settings/i);
    expect(copy).not.toMatch(/deregister/i);
    // Self-recovery, pinned as ABSENT: every positive assertion above still
    // passes beside a sentence that promises it.
    expect(copy).not.toMatch(/re-enrols on its own|re-enrolls on its own/i);

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Remove from account" }),
    );
    expect(removeFromAccountSpy).toHaveBeenCalledTimes(1);
  });

  it("returns Settings to its default only after removal succeeds", () => {
    // Left pinned to the removed id, the page fell to the `vanished` notice
    // ("<uuid> is no longer registered") the moment the lists refreshed - for a
    // removal the user had just confirmed.
    const returnToActive = vi.fn();
    const captured: { onSuccess: (() => void) | null } = { onSuccess: null };
    removeFromAccountSpy.mockImplementationOnce(
      (
        _variables: undefined,
        callbacks: { readonly onSuccess: () => void },
      ) => {
        captured.onSuccess = callbacks.onSuccess;
      },
    );
    render(
      <HostRemovalHarness
        scope={hostScopeFixture({
          host: registeredRemoteHost("host-b", PERSON_OWNER),
          status: "ready",
          client: SOME_CLIENT,
          returnToActive,
        })}
      />,
    );
    fireEvent.click(screen.getByTestId("settings-remove-host-from-account"));
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Remove from account",
      }),
    );
    // In flight, or refused: the host is still on the account, so the page
    // must stay on it.
    expect(returnToActive).not.toHaveBeenCalled();

    const { onSuccess } = captured;
    if (onSuccess === null) {
      throw new Error("expected mutate to be called with an onSuccess");
    }
    act(() => {
      onSuccess();
    });
    expect(returnToActive).toHaveBeenCalledOnce();
  });
});
