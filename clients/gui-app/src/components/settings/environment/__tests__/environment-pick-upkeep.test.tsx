import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement, ReactNode } from "react";
import { useEffect, useLayoutEffect } from "react";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import type {
  EnvironmentStatusResponseV11,
  EnvironmentStatusResponseV14,
} from "@traycer/protocol/host/environment-schemas";
import {
  act,
  cleanup,
  render as testingRender,
  type RenderResult,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EnvironmentPickUpkeep } from "@/components/settings/environment/environment-pick-upkeep";
import { EnvironmentSidebarGroupTop } from "@/components/settings/environment/environment-sidebar-switcher";
import { useEnvironmentPickerModel } from "@/components/settings/environment/use-environment-picker-model";
import { SettingsDefaultHost } from "@/components/settings/settings-default-host";
import type {
  HostsRunningConfiguration,
  RunningHost,
} from "@/components/settings/environment/hosts-running-configuration-model";
import {
  hostScopeFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import type { HostScope } from "@/components/settings/host-scope/use-host-scope";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import type { HostRpcRegistry } from "@/lib/host";
import type { NegotiatedMethodVersion } from "@/lib/host/read-negotiated-method-version";
import { queryKeys } from "@/lib/query-keys";
import {
  PERSONAL_PICK,
  UNRESOLVED_PICK,
} from "@/lib/settings-environment-pages";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useEnvironmentsPageStore } from "@/stores/settings/environments-page-store";
import { useMoveProgressDialogStore } from "@/stores/settings/move-progress-dialog-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";

function render(ui: ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  function Wrapper({ children }: { readonly children: ReactNode }) {
    return (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
  }
  return { ...testingRender(ui, { wrapper: Wrapper }), client };
}

const reads = vi.hoisted(
  (): {
    readonly statuses: Map<string, EnvironmentStatusResponseV11 | null>;
    readonly versions: Map<string, NegotiatedMethodVersion>;
    running: HostsRunningConfiguration | null;
    invitations: Array<{
      environmentId: string;
      teamName: string;
      role: "admin" | "editor" | "viewer";
      paidPlan: boolean;
    }>;
    environments: EnvironmentDescriptorV11[];
    invitationReads: number;
    scope: HostScope | null;
  } => ({
    statuses: new Map<string, EnvironmentStatusResponseV11 | null>(),
    versions: new Map<string, NegotiatedMethodVersion>(),
    running: null,
    invitations: [],
    environments: [],
    invitationReads: 0,
    scope: null,
  }),
);

vi.mock(
  "@/components/settings/environment/use-hosts-running-configuration",
  () => ({
    useHostsRunningPersonal: () => reads.running,
    useHostsRunningConfigurationRead: () => ({
      membership: {
        ...(reads.running ?? {
          hosts: [],
          state: "ready" as const,
          thisComputerUnread: false,
          readFailed: false,
          retry: () => undefined,
        }),
        isMemberAtDispatch: () => false,
      },
      listEntryHash: null,
      refusalIdentity: null,
      refusalCount: 0,
    }),
  }),
);
vi.mock("@/hooks/environment/use-registered-host-environment-statuses", () => ({
  useRegisteredHostEnvironmentAnswers: () => reads.statuses,
  useRegisteredHostEnvironmentStatuses: () => ({
    statuses: reads.statuses,
    failedHostIds: new Set(),
  }),
}));
vi.mock("@/hooks/host/use-host-negotiated-method-version", () => ({
  useHostNegotiatedMethodVersions: () => reads.versions,
}));
vi.mock("@/hooks/environment/use-environment-invitations", () => ({
  useEnvironmentInvitationsQuery: () => {
    reads.invitationReads += 1;
    return { data: { invitations: reads.invitations } };
  },
  useEnvironmentInvitationsEntryHash: () => "invitations-entry",
  useEnvironmentInvitationAcceptMutation: () => ({
    isPending: false,
    mutate: () => undefined,
  }),
}));
vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ({
    data: { environments: reads.environments },
  }),
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => null,
}));
vi.mock("@/components/settings/host-scope/use-host-scope", async () => {
  const { hostScopeFixture: makeScope } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  return {
    WINDOW_HOST_SELECTION: {
      scopedHostId: null,
      setScopedHostId: () => undefined,
      defaultsToFirstHost: false,
    },
    useHostScopeFor: () => reads.scope ?? makeScope({}),
    usePersonalHostScope: () => reads.scope ?? makeScope({}),
  };
});
vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { hostOptionsFixture, hostScopeOptionFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  return {
    useHostOptions: () =>
      hostOptionsFixture({
        hosts: [
          ...(reads.scope?.hosts ?? []),
          hostScopeOptionFixture({ hostId: "other", name: "Other desktop" }),
          hostScopeOptionFixture({ hostId: "spare", name: "Spare desktop" }),
        ],
      }),
  };
});

const V11 = { major: 1, minor: 1 } as const;
const V10 = { major: 1, minor: 0 } as const;

function answer(
  hostId: string,
  status: EnvironmentStatusResponseV11 | null,
  version: NegotiatedMethodVersion,
): void {
  reads.statuses.set(hostId, status);
  reads.versions.set(hostId, version);
}

function teamDescriptor(id: string, label: string): EnvironmentDescriptorV11 {
  return {
    environmentId: id,
    ownerKind: "organization",
    ownerId: `team-${id}`,
    roomId: `room-${id}`,
    label,
    effectiveRole: "editor",
    kind: "team",
    hostCount: 1,
    providerHandle: null,
  };
}

const awaiting = environmentStatusFixture({
  principal: null,
  planes: { records: "local", broker: "local", room: "local" },
  setup: { stage: "moving_settings", state: "awaiting_consent" },
});
const partlyMoved = environmentStatusFixture({
  principal: null,
  planes: { records: "moved", broker: "local", room: "local" },
  pendingUploads: [
    {
      uploadId: "u1",
      kind: "secret",
      key: "k",
      os: "macos",
      queuedAt: 1,
      receipt: "accepted",
      code: null,
    },
  ],
  setup: { stage: "moving_settings", state: "running" },
});
const applyingStalled = environmentStatusFixture({
  principal: null,
  planes: { records: "moved", broker: "moved", room: "moved" },
  setup: { stage: "applying", state: "stalled" },
});
const running = environmentStatusFixture({ principal: { kind: "personal" } });

function defaultScope(windowHostId: string): HostScope {
  const hosts = [
    hostScopeOptionFixture({ hostId: "mac", name: "MacBook Pro" }),
    hostScopeOptionFixture({ hostId: "dev", name: "dev-box" }),
    hostScopeOptionFixture({ hostId: "old", name: "Old laptop" }),
    hostScopeOptionFixture({ hostId: "tiny", name: "Tiny" }),
  ];
  return hostScopeFixture({
    hosts,
    host: hosts[0],
    activeHostId: windowHostId,
  });
}

function LocalRowsProbe(props: { readonly scope: HostScope }): ReactNode {
  const { picker } = useEnvironmentPickerModel(props.scope);
  return (
    <ul data-testid="local-rows">
      {picker.localRows.map((row) => (
        <li
          key={row.hostId}
          data-testid={`local-row-${row.hostId}`}
          data-kind={row.kind}
          data-verb={row.verb ?? "none"}
          data-needs-update={String(row.needsUpdate)}
          data-defaults-to-local={String(row.defaultsToLocal)}
        >
          {`${row.name}|${row.subtitle}`}
        </li>
      ))}
    </ul>
  );
}

function pickerElementForScope(scope: HostScope, withRowsProbe: boolean) {
  reads.scope = scope;
  return (
    <>
      <EnvironmentPickUpkeep />
      <EnvironmentSidebarGroupTop
        label="Environment"
        globalScope={scope}
        mode={{
          kind: "modal",
          activeSection: "providers",
          onSelect: () => undefined,
        }}
        variant="rail"
      />
      {withRowsProbe ? <LocalRowsProbe scope={scope} /> : null}
    </>
  );
}

function pickerElement(windowHostId: string) {
  return pickerElementForScope(defaultScope(windowHostId), false);
}

function renderPicker(windowHostId: string) {
  return render(pickerElement(windowHostId));
}

function runningHost(name: string, isThisComputer: boolean): RunningHost {
  return {
    hostId: name,
    hostName: name,
    name,
    kind: "personal",
    isThisComputer,
  };
}

function runningOn(
  names: readonly string[],
  overrides: Partial<HostsRunningConfiguration>,
): void {
  reads.running = {
    hosts: names.map((name) => runningHost(name, false)),
    state: "ready",
    thisComputerUnread: false,
    readFailed: false,
    retry: () => undefined,
    ...overrides,
  };
}

beforeEach(() => {
  reads.statuses.clear();
  reads.versions.clear();
  reads.invitations = [];
  reads.environments = [];
  reads.invitationReads = 0;
  reads.scope = null;
  runningOn([], {});
  useSelectionAuthorityStore.getState().reset();
  useEnvironmentsPageStore.getState().reset();
  useSettingsEnvironmentPickStore.setState({
    pick: null,
    defaultPick: UNRESOLVED_PICK,
    defaultHostId: null,
    acts: 0,
  });
  useSettingsHostScopeStore.getState().reset();
});

afterEach(() => {
  cleanup();
  useMoveProgressDialogStore.getState().closeDialog();
});

describe("useEnvironmentPickerModel, EnvironmentSidebarGroupTop, and EnvironmentPickUpkeep", () => {
  it("defaults a listed active sandbox to Personal without reading a Local status", () => {
    const host = hostScopeOptionFixture({
      hostId: "sandbox",
      sandbox: {
        state: "awake",
        registryState: "awake",
        frozen: false,
        summary: null,
        teamOwned: false,
        ownerKind: "unknown",
      },
    });
    const scope = hostScopeFixture({
      hosts: [host],
      host,
      activeHostId: host.hostId,
    });
    render(pickerElementForScope(scope, false));

    expect(
      screen.getByTestId("environment-picker-trigger").textContent,
    ).toMatch(/^PersonalIndividual/);
    expect(useSettingsEnvironmentPickStore.getState().defaultPick).toEqual(
      PERSONAL_PICK,
    );
  });

  it("shows loading without claiming Personal until the window host answers", () => {
    answer("mac", null, V11);
    const view = renderPicker("mac");
    const trigger = screen.getByTestId("environment-picker-trigger");
    expect(screen.getByRole("button", { name: "Choose settings" })).toBe(
      trigger,
    );
    expect(trigger.textContent).not.toContain("Personal");
    expect(trigger.querySelector("[aria-hidden=true]")).not.toBeNull();

    answer("mac", awaiting, V11);
    view.rerender(pickerElement("mac"));
    expect(trigger.textContent).toBe("MacBook ProLocal");
  });

  it("greys a host that cannot show its settings, and gives an applied 1.0 host no row", () => {
    answer(
      "old",
      environmentStatusFixture({ principal: null, setup: null }),
      V10,
    );
    answer(
      "tiny",
      environmentStatusFixture({
        setup: { stage: "applying", state: "running" },
      }),
      V10,
    );
    render(pickerElementForScope(defaultScope("mac"), true));

    const grey = screen.getByTestId("local-row-old");
    expect(grey.textContent).toContain("Update to view these settings.");
    expect(grey.getAttribute("data-needs-update")).toBe("true");
    expect(screen.queryByTestId("local-row-tiny")).toBeNull();
  });

  it("makes the Local row the default pick for this window's own host only", () => {
    answer("old", awaiting, V11);
    renderPicker("old");
    expect(useSettingsEnvironmentPickStore.getState().defaultPick).toEqual({
      kind: "local",
      hostId: "old",
      hostName: "Old laptop",
    });
    expect(screen.getByTestId("environment-picker-trigger").textContent).toBe(
      "Old laptopLocal",
    );
    cleanup();

    useSettingsEnvironmentPickStore.setState({ defaultPick: PERSONAL_PICK });
    answer("mac", running, V11);
    renderPicker("mac");
    expect(useSettingsEnvironmentPickStore.getState().defaultPick).toEqual(
      PERSONAL_PICK,
    );
    expect(
      screen.getByTestId("environment-picker-trigger").textContent,
    ).toMatch(/^PersonalIndividual/);
  });

  it("keeps the window's own computer as the default while its running move has planes left on it", () => {
    const macLocal = {
      kind: "local",
      hostId: "mac",
      hostName: "MacBook Pro",
    } as const;
    answer(
      "mac",
      environmentStatusFixture({
        principal: null,
        planes: { records: "local", broker: "local", room: "local" },
        setup: { stage: "moving_settings", state: "running" },
      }),
      V11,
    );
    const view = renderPicker("mac");
    expect(useSettingsEnvironmentPickStore.getState().defaultPick).toEqual(
      macLocal,
    );

    answer("mac", partlyMoved, V11);
    view.rerender(pickerElement("mac"));

    expect(useSettingsEnvironmentPickStore.getState().defaultPick).toEqual(
      macLocal,
    );
    expect(
      screen.getByTestId("environment-picker-trigger").textContent,
    ).toContain("MacBook Pro");
  });

  it("keeps a pick made in the same commit that found the Local pick's computer moved", () => {
    const later = { kind: "team", environmentId: "env-later" } as const;
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "local", hostId: "old", hostName: "Old laptop" },
    });
    answer("old", running, V11);
    function LaterPick(): null {
      useLayoutEffect(() => {
        useSettingsEnvironmentPickStore.getState().setPick(later);
      }, []);
      return null;
    }
    render(
      <>
        {pickerElement("mac")}
        <LaterPick />
      </>,
    );

    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(later);
  });

  it("drops a Local pick only once that host has answered and moved", () => {
    const pick = {
      kind: "local",
      hostId: "old",
      hostName: "Old laptop",
    } as const;
    useSettingsEnvironmentPickStore.setState({ pick });
    answer("old", null, V11);
    renderPicker("mac");
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(pick);
    cleanup();

    answer("old", running, V11);
    renderPicker("mac");
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
      PERSONAL_PICK,
    );
  });

  it.each([
    {
      when: "with the window's own computer already answered",
      macAnswersFirst: true,
    },
    {
      when: "with the window's own computer answering late",
      macAnswersFirst: false,
    },
  ])(
    "turns a Local pick whose computer moved into Personal, not the window's own Local row, $when",
    ({ macAnswersFirst }) => {
      const store = useSettingsEnvironmentPickStore;
      const macLocal = {
        kind: "local",
        hostId: "mac",
        hostName: "MacBook Pro",
      } as const;
      if (macAnswersFirst) answer("mac", awaiting, V11);
      answer("old", awaiting, V11);
      store.setState({
        pick: { kind: "local", hostId: "old", hostName: "Old laptop" },
      });
      const view = renderPicker("mac");
      const trigger = screen.getByTestId("environment-picker-trigger");
      expect(trigger.textContent).toContain("Old laptop");

      answer("old", running, V11);
      view.rerender(pickerElement("mac"));
      expect(store.getState().pick).toEqual(PERSONAL_PICK);
      expect(trigger.textContent).toMatch(/^PersonalIndividual/);
      if (macAnswersFirst) {
        expect(store.getState().defaultPick).toEqual(macLocal);
        return;
      }

      answer("mac", awaiting, V11);
      view.rerender(pickerElement("mac"));
      expect(store.getState().defaultPick).toEqual(macLocal);
      expect(store.getState().pick).toEqual(PERSONAL_PICK);
      expect(trigger.textContent).toMatch(/^PersonalIndividual/);
    },
  );

  it("keeps an unresolved setup computer selected until it reports Personal", async () => {
    answer("mac", applyingStalled, V11);
    const view = renderPicker("mac");

    await waitFor(() => {
      expect(useSettingsEnvironmentPickStore.getState().defaultPick).toEqual({
        kind: "local",
        hostId: "mac",
        hostName: "MacBook Pro",
      });
    });
    const trigger = screen.getByTestId("environment-picker-trigger");
    expect(within(trigger).getByText("MacBook Pro")).toBeTruthy();
    expect(
      within(trigger).getByText("Setup stopped while applying your settings."),
    ).toBeTruthy();
    expect(within(trigger).queryByText("Local")).toBeNull();

    act(() => {
      useSettingsEnvironmentPickStore.getState().setPick({
        kind: "local",
        hostId: "mac",
        hostName: "MacBook Pro",
      });
    });

    answer("mac", running, V11);
    view.rerender(pickerElement("mac"));
    await waitFor(() => {
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
        PERSONAL_PICK,
      );
      expect(useSettingsEnvironmentPickStore.getState().defaultPick).toEqual(
        PERSONAL_PICK,
      );
    });
    expect(trigger.textContent).toMatch(/^PersonalIndividual/);
  });

  it("gives this window's own computer its Local row while the account's host list leaves it out, and no other unlisted computer", () => {
    const hosts = [
      hostScopeOptionFixture({
        hostId: "mac",
        name: "MacBook Pro",
        isLocalMachine: true,
        registered: false,
        item: null,
      }),
      hostScopeOptionFixture({
        hostId: "dev",
        name: "dev-box",
        isLocalMachine: false,
        registered: false,
        item: null,
      }),
    ];
    answer("mac", awaiting, V11);
    answer("dev", awaiting, V11);
    render(
      pickerElementForScope(
        hostScopeFixture({ hosts, host: hosts[0], activeHostId: "mac" }),
        true,
      ),
    );

    const macRow = screen.getByTestId("local-row-mac");
    expect(macRow.textContent).toContain(
      "its own settings, not in Personal yet",
    );
    expect(macRow.getAttribute("data-verb")).toBe("move_to_personal");
    expect(screen.queryByTestId("local-row-dev")).toBeNull();
    expect(useSettingsEnvironmentPickStore.getState().defaultPick).toEqual({
      kind: "local",
      hostId: "mac",
      hostName: "MacBook Pro",
    });
    expect(screen.getByTestId("environment-picker-trigger").textContent).toBe(
      "MacBook ProLocal",
    );
  });

  describe("a computer known only from the account's host list", () => {
    function renderWith(old: Parameters<typeof hostScopeOptionFixture>[0]) {
      const hosts = [
        hostScopeOptionFixture({ hostId: "mac", name: "MacBook Pro" }),
        hostScopeOptionFixture({
          isLocalMachine: false,
          isActive: false,
          ...old,
        }),
      ];
      return render(
        pickerElementForScope(
          hostScopeFixture({
            hosts,
            host: hosts[0],
            activeHostId: "mac",
          }),
          true,
        ),
      );
    }

    it("lists an away computer that never answered and has not moved, and picks it", () => {
      answer("mac", running, V11);
      runningOn(["mac"], {});
      renderWith({ hostId: "old", name: "Old laptop", connectable: false });

      const row = screen.getByTestId("local-row-old");
      expect(row.textContent).toContain("Can't reach Old laptop from here");
      expect(row.getAttribute("data-verb")).toBe("none");

      act(() => {
        useSettingsEnvironmentPickStore.getState().setPick({
          kind: "local",
          hostId: "old",
          hostName: "Old laptop",
        });
      });
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
        kind: "local",
        hostId: "old",
        hostName: "Old laptop",
      });
      expect(screen.getByTestId("environment-picker-trigger").textContent).toBe(
        "Old laptopLocal",
      );
    });

    it("lists no away computer that runs Personal, or while Personal's list is unread", () => {
      answer("mac", running, V11);
      runningOn(["mac", "old"], {});
      const view = renderWith({
        hostId: "old",
        name: "Old laptop",
        connectable: false,
      });
      expect(screen.queryByTestId("local-row-old")).toBeNull();
      view.unmount();

      runningOn([], { state: "loading" });
      renderWith({ hostId: "old", name: "Old laptop", connectable: false });
      expect(screen.queryByTestId("local-row-old")).toBeNull();
    });

    it("lists an away computer that the host list shows offline while it still has a route", () => {
      answer("mac", running, V11);
      runningOn(["mac"], {});
      renderWith({
        hostId: "old",
        name: "Old laptop",
        connectable: true,
        health: {
          state: "offline",
          label: "Offline",
          detail: null,
          tone: "idle",
        },
      });

      expect(screen.getByTestId("local-row-old").textContent).toContain(
        "Can't reach Old laptop from here",
      );
    });

    it("offers no Local row for a computer whose account row names a team owner", () => {
      answer("mac", running, V11);
      answer("old", awaiting, V11);
      runningOn(["mac"], {});
      renderWith({
        hostId: "old",
        name: "Old laptop",
        kind: "personal",
        item: {
          hostId: "old",
          displayName: "Old laptop",
          platform: "darwin-arm64",
          kind: "personal",
          publicKey: "made-up-public-key",
          createdAt: "2026-10-20T12:00:00.000Z",
          status: {
            connectivity: "connectable",
            viewerReachability: "unknown",
            clientCloud: "ok",
            updateState: "current",
            appVersion: null,
            lastSeenAt: null,
          },
          owner: { kind: "team", id: "team-a", name: "Team A" },
          updatePolicy: "manual",
        },
      });

      expect(screen.queryByTestId("local-row-old")).toBeNull();
    });

    it("offers no Local row for a team's computer whose status does not name the team yet", () => {
      answer("mac", running, V11);
      answer("old", awaiting, V11);
      runningOn(["mac"], {});
      renderWith({ hostId: "old", name: "Old laptop", kind: "machine" });

      expect(screen.queryByTestId("local-row-old")).toBeNull();
    });
  });

  it("asks for no invitations while the membership list names the pick", () => {
    reads.environments = [teamDescriptor("env-a", "Acme")];
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "team", environmentId: "env-a" },
    });
    answer("mac", running, V11);
    renderPicker("mac");

    expect(
      screen.getByTestId("environment-picker-trigger").textContent,
    ).toContain("Acme");
    expect(reads.invitationReads).toBe(0);
  });

  it("names a team only an invitation can name", () => {
    reads.invitations = [
      {
        environmentId: "env-beta",
        teamName: "Beta",
        role: "editor",
        paidPlan: true,
      },
    ];
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "team", environmentId: "env-beta" },
    });
    answer("mac", running, V11);
    renderPicker("mac");

    expect(
      screen.getByTestId("environment-picker-trigger").textContent,
    ).toContain("Beta");
  });
});

function readStatus(client: QueryClient, hostId: string): Promise<void> {
  return act(async () => {
    await client.fetchQuery({
      queryKey: queryKeys.hostMethod<HostRpcRegistry, "environment.status">(
        hostId,
        "environment.status",
        {},
      ),
      queryFn: () => reads.statuses.get(hostId) ?? null,
    });
  });
}

const macShown = { hostId: "mac", name: "MacBook Pro" } as const;
const shownUnderPersonal = () =>
  useSettingsHostScopeStore.getState().hostByEnvironment["personal"];

describe("the saved Personal computer", () => {
  const local = environmentStatusFixture({
    principal: null,
    planes: { records: "local", broker: "local", room: "local" },
  });

  beforeEach(() => {
    useSettingsEnvironmentPickStore.setState({ pick: PERSONAL_PICK });
    useSettingsHostScopeStore.setState({
      hostByEnvironment: { personal: macShown },
    });
  });

  it.each([
    ["Local", local],
    [
      "a team",
      environmentStatusFixture({
        principal: { kind: "team", teamName: "Team T" },
      }),
    ],
  ] as const)(
    "drops its choice when another window moves it to %s",
    async (_, status) => {
      answer("mac", status, V11);
      const { client } = renderPicker("mac");
      expect(shownUnderPersonal()).toEqual(macShown);
      await readStatus(client, "mac");
      expect(shownUnderPersonal()).toBeUndefined();
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
        PERSONAL_PICK,
      );
    },
  );

  it("drops the saved choice when the account no longer lists the computer", () => {
    render(
      pickerElementForScope(hostScopeFixture({ hosts: [], host: null }), false),
    );
    expect(shownUnderPersonal()).toBeUndefined();
  });

  it("holds the choice while the computer's status is unread", () => {
    answer("mac", null, V11);
    renderPicker("mac");
    expect(shownUnderPersonal()).toEqual(macShown);
  });

  it("ignores a cached Local answer after a failed status read", async () => {
    const view = renderPicker("mac");
    const queryKey = queryKeys.hostMethod<
      HostRpcRegistry,
      "environment.status"
    >("mac", "environment.status", {});
    view.client.setQueryData(queryKey, local);
    await expect(
      view.client.fetchQuery({
        queryKey,
        queryFn: () => Promise.reject(new Error("offline")),
      }),
    ).rejects.toThrow("offline");
    answer("mac", local, V11);
    view.rerender(pickerElement("mac"));
    expect(shownUnderPersonal()).toEqual(macShown);
  });

  it("holds the choice through a failed Personal list read until it recovers", async () => {
    answer("mac", local, V11);
    runningOn([], { readFailed: true });
    const view = renderPicker("mac");
    await readStatus(view.client, "mac");
    expect(shownUnderPersonal()).toEqual(macShown);
    runningOn([], {});
    view.rerender(pickerElement("mac"));
    expect(shownUnderPersonal()).toBeUndefined();
  });
});

describe("a Local pick whose computer moved to Personal", () => {
  const oldLocal = {
    kind: "local",
    hostId: "old",
    hostName: "Old laptop",
  } as const;
  const oldShown = { hostId: "old", name: "Old laptop" } as const;

  function showMacUnderPersonal(): void {
    useSettingsHostScopeStore.setState({
      hostByEnvironment: { personal: macShown },
    });
  }

  function movesOldToPersonal(view: RenderResult, windowHostId: string): void {
    answer("old", running, V11);
    view.rerender(pickerElement(windowHostId));
  }

  it("turns the pick into Personal and shows the computer there, replacing an earlier choice", async () => {
    answer("old", awaiting, V11);
    useSettingsEnvironmentPickStore.setState({ pick: oldLocal });
    useSettingsHostScopeStore.setState({
      hostByEnvironment: { personal: macShown, "local:old": oldShown },
    });
    runningOn(["old", "mac"], {});
    const view = renderPicker("mac");
    expect(shownUnderPersonal()).toEqual(macShown);

    movesOldToPersonal(view, "mac");
    await readStatus(view.client, "old");

    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
      PERSONAL_PICK,
    );
    expect(shownUnderPersonal()).toEqual(oldShown);
    expect(
      useSettingsHostScopeStore.getState().hostByEnvironment["local:old"],
    ).toBeUndefined();
  });

  it("holds the window's Local default through a pending move and status invalidation", async () => {
    answer("old", awaiting, V11);
    runningOn(["old"], {});
    showMacUnderPersonal();
    const view = renderPicker("old");
    const progress = useMoveProgressDialogStore.getState();
    act(() => {
      progress.openDialog({
        hostId: oldLocal.hostId,
        hostName: oldLocal.hostName,
        destinationKind: "local",
      });
    });
    movesOldToPersonal(view, "old");

    const store = useSettingsEnvironmentPickStore;
    expect(store.getState()).toMatchObject({
      defaultPick: oldLocal,
      pick: null,
    });
    const trigger = screen.getByTestId("environment-picker-trigger");
    expect(trigger.textContent).toContain("Old laptop");
    expect(shownUnderPersonal()).toEqual(macShown);

    const queryKey = queryKeys.hostMethod<
      HostRpcRegistry,
      "environment.status"
    >("old", "environment.status", {});
    await act(async () => {
      view.client.setQueryData(queryKey, running);
      await view.client.invalidateQueries({ queryKey, refetchType: "none" });
      progress.closeDialog();
    });
    expect(store.getState().defaultPick).toEqual(oldLocal);
    expect(trigger.textContent).toContain("Old laptop");

    act(() => {
      view.client.setQueryData(queryKey, running);
    });
    expect(store.getState().defaultPick).toEqual(PERSONAL_PICK);
    expect(shownUnderPersonal()).toEqual(oldShown);
  });

  it("holds a confirmed Local pick outside Overview until a later move settles on the same computer", () => {
    const store = useSettingsEnvironmentPickStore;
    store.getState().followMove({
      act: store.getState().startMove(oldLocal.hostId),
      hostId: oldLocal.hostId,
      configuration: oldLocal,
      commitGeneration: 2,
    });
    runningOn(["old", "mac"], {});
    showMacUnderPersonal();
    const view = renderPicker("mac");
    const queryKey = queryKeys.hostMethod<
      HostRpcRegistry,
      "environment.status"
    >(oldLocal.hostId, "environment.status", {});
    const answerPersonal = (sharingGeneration: number, pending: boolean) => {
      act(() => {
        const status = view.client.setQueryData<EnvironmentStatusResponseV14>(
          queryKey,
          environmentStatusFixture({
            sharingGeneration,
            moveDestination: pending ? { kind: "personal" } : null,
          }),
        );
        answer(oldLocal.hostId, status ?? null, V11);
      });
      view.rerender(pickerElement("mac"));
    };
    answerPersonal(1, false);
    expect(store.getState().pick).toEqual(oldLocal);
    answerPersonal(2, false);
    expect(store.getState().pick).toEqual(oldLocal);
    answerPersonal(3, true);
    expect(store.getState().pick).toEqual(oldLocal);
    answerPersonal(3, false);
    expect(store.getState().pick).toEqual(PERSONAL_PICK);
    expect(shownUnderPersonal()).toEqual(oldShown);
  });

  it("turns the window's default into Personal and shows the computer there", () => {
    answer("old", awaiting, V11);
    runningOn(["old"], {});
    showMacUnderPersonal();
    const view = renderPicker("old");
    expect(useSettingsEnvironmentPickStore.getState().defaultPick).toEqual(
      oldLocal,
    );
    expect(useSettingsEnvironmentPickStore.getState().pick).toBeNull();

    movesOldToPersonal(view, "old");

    expect(useSettingsEnvironmentPickStore.getState().defaultPick).toEqual(
      PERSONAL_PICK,
    );
    expect(useSettingsEnvironmentPickStore.getState().pick).toBeNull();
    expect(shownUnderPersonal()).toEqual(oldShown);
  });

  it("defaults to Personal on a page that kept its computer after the serving computer changed", () => {
    answer("old", awaiting, V11);
    runningOn(["old"], {});
    showMacUnderPersonal();
    const onOldPage = () => (
      <SettingsDefaultHost value={{ hostId: "old" }}>
        {pickerElement("mac")}
      </SettingsDefaultHost>
    );
    const view = render(onOldPage());
    expect(useSettingsEnvironmentPickStore.getState().defaultPick).toEqual(
      oldLocal,
    );

    answer("old", running, V11);
    view.rerender(onOldPage());

    expect(useSettingsEnvironmentPickStore.getState().defaultPick).toEqual(
      PERSONAL_PICK,
    );
    expect(useSettingsEnvironmentPickStore.getState().pick).toBeNull();
    expect(shownUnderPersonal()).toEqual(oldShown);
  });

  it.each(["the status flips first", "the list answers first"])(
    "carries the computer whichever answers first: %s",
    (order) => {
      answer("old", awaiting, V11);
      useSettingsEnvironmentPickStore.setState({ pick: oldLocal });
      showMacUnderPersonal();
      const statusFirst = order === "the status flips first";
      runningOn([], statusFirst ? { state: "loading" } : {});
      const view = renderPicker("mac");

      if (statusFirst) {
        movesOldToPersonal(view, "mac");
        expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
          oldLocal,
        );
        expect(shownUnderPersonal()).toEqual(macShown);
        runningOn(["old"], {});
        view.rerender(pickerElement("mac"));
      } else {
        runningOn(["old"], {});
        view.rerender(pickerElement("mac"));
        expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
          oldLocal,
        );
        movesOldToPersonal(view, "mac");
      }

      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
        PERSONAL_PICK,
      );
      expect(shownUnderPersonal()).toEqual(oldShown);
    },
  );

  it("turns the pick into Personal but carries nothing when the list does not name the computer", () => {
    answer("old", awaiting, V11);
    useSettingsEnvironmentPickStore.setState({ pick: oldLocal });
    showMacUnderPersonal();
    runningOn(["mac"], {});
    const view = renderPicker("mac");

    movesOldToPersonal(view, "mac");

    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
      PERSONAL_PICK,
    );
    expect(shownUnderPersonal()).toEqual(macShown);
  });

  it("carries nothing for a computer that now runs a team", () => {
    answer("old", awaiting, V11);
    useSettingsEnvironmentPickStore.setState({ pick: oldLocal });
    showMacUnderPersonal();
    runningOn(["old", "mac"], {});
    const view = renderPicker("mac");

    answer(
      "old",
      environmentStatusFixture({
        principal: { kind: "team", teamName: "Platform" },
      }),
      V11,
    );
    view.rerender(pickerElement("mac"));

    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
      PERSONAL_PICK,
    );
    expect(shownUnderPersonal()).toEqual(macShown);
  });

  it("carries nothing for a computer that needs an update", () => {
    answer("old", awaiting, V11);
    useSettingsEnvironmentPickStore.setState({ pick: oldLocal });
    showMacUnderPersonal();
    runningOn(["old", "mac"], {});
    const view = renderPicker("mac");

    answer(
      "old",
      environmentStatusFixture({
        principal: { kind: "personal" },
        setup: { stage: "moving_settings", state: "running" },
      }),
      V10,
    );
    view.rerender(pickerElement("mac"));

    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
      PERSONAL_PICK,
    );
    expect(shownUnderPersonal()).toEqual(macShown);
  });

  const otherShown = { hostId: "other", name: "Other desktop" } as const;
  const orders = ["the move first", "the entry first"] as const;

  function startEntryForOther(): void {
    answer("old", awaiting, V11);
    useSettingsEnvironmentPickStore.setState({ pick: oldLocal });
    showMacUnderPersonal();
    runningOn(["old", "mac"], {});
  }

  it.each(orders)(
    "carries the computer once a pending named entry is abandoned, with %s",
    (order) => {
      startEntryForOther();
      const view = renderPicker("mac");
      act(() => useSettingsHostScopeStore.getState().requestHost("other"));
      const abandon = (): void => {
        act(() =>
          useSettingsHostScopeStore.getState().abandonHostEntry("other"),
        );
      };

      if (order === "the move first") {
        movesOldToPersonal(view, "mac");
        expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
          oldLocal,
        );
        expect(shownUnderPersonal()).toEqual(macShown);
        expect(useSettingsHostScopeStore.getState().pendingHostId).toBe(
          "other",
        );
        abandon();
      } else {
        abandon();
        movesOldToPersonal(view, "mac");
      }

      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
        PERSONAL_PICK,
      );
      expect(shownUnderPersonal()).toEqual(oldShown);
    },
  );

  it.each(orders)(
    "keeps the computer a pending named entry lands on, with %s",
    (order) => {
      startEntryForOther();
      const view = renderPicker("mac");
      act(() => useSettingsHostScopeStore.getState().requestHost("other"));
      const land = (): void => {
        act(() => {
          const { pendingAct } = useSettingsHostScopeStore.getState();
          useSettingsEnvironmentPickStore
            .getState()
            .followPick(pendingAct, PERSONAL_PICK);
          useSettingsHostScopeStore
            .getState()
            .completeHostEntry(otherShown, PERSONAL_PICK);
        });
      };

      if (order === "the move first") {
        movesOldToPersonal(view, "mac");
        land();
      } else {
        land();
        movesOldToPersonal(view, "mac");
      }

      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
        PERSONAL_PICK,
      );
      expect(shownUnderPersonal()).toEqual(otherShown);
    },
  );

  it("leaves the pick alone for an entry that starts in the commit that finds the move", () => {
    startEntryForOther();
    const view = renderPicker("mac");
    function EntryStartedInLayout(): null {
      useLayoutEffect(() => {
        useSettingsHostScopeStore.getState().requestHost("other");
      }, []);
      return null;
    }

    answer("old", running, V11);
    view.rerender(
      <>
        {pickerElement("mac")}
        <EntryStartedInLayout />
      </>,
    );

    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(oldLocal);
    expect(shownUnderPersonal()).toEqual(macShown);
    expect(useSettingsHostScopeStore.getState().pendingHostId).toBe("other");

    act(() => useSettingsHostScopeStore.getState().abandonHostEntry("other"));

    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
      PERSONAL_PICK,
    );
    expect(shownUnderPersonal()).toEqual(oldShown);
  });

  it.each([
    {
      phase: "layout",
      note: "the entry writes before the carry's passive effect",
    },
    {
      phase: "passive",
      note: "the carry is woken first and finds the entry pending",
    },
  ] as const)(
    "ends on the computer an entry lands on in the commit that wakes the carry: $note",
    ({ phase }) => {
      answer("old", running, V11);
      useSettingsEnvironmentPickStore.setState({ pick: oldLocal });
      showMacUnderPersonal();
      runningOn([], { state: "loading" });
      const view = renderPicker("mac");
      act(() => useSettingsHostScopeStore.getState().requestHost("other"));
      const seen: string[] = [];
      function EntryLands(): null {
        const land = (): void => {
          const picks = useSettingsEnvironmentPickStore.getState();
          seen.push(`${phase}: pick is ${picks.pick?.kind ?? "none"} first`);
          picks.followPick(
            useSettingsHostScopeStore.getState().pendingAct,
            PERSONAL_PICK,
          );
          useSettingsHostScopeStore
            .getState()
            .completeHostEntry(otherShown, PERSONAL_PICK);
        };
        useLayoutEffect(() => {
          if (phase === "layout") land();
        }, []);
        useEffect(() => {
          if (phase === "passive") land();
        }, []);
        return null;
      }

      runningOn(["old"], {});
      view.rerender(
        <>
          {pickerElement("mac")}
          <EntryLands />
        </>,
      );

      expect(seen).toEqual([`${phase}: pick is local first`]);
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
        PERSONAL_PICK,
      );
      expect(shownUnderPersonal()).toEqual(otherShown);
      expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
    },
  );

  it.each(["replaced after the move", "replaced before the move"] as const)(
    "keeps a pending entry's computer when it is replaced by another entry, %s",
    (order) => {
      const teamPick = { kind: "team", environmentId: "env-gamma" } as const;
      answer("old", awaiting, V11);
      useSettingsEnvironmentPickStore.setState({ pick: oldLocal });
      showMacUnderPersonal();
      runningOn(["old", "mac"], {});
      const view = renderPicker("mac");
      const scope = useSettingsHostScopeStore;
      act(() => scope.getState().requestHost("other"));
      const replace = (): void => {
        act(() => scope.getState().requestHost("spare"));
      };

      if (order === "replaced after the move") {
        movesOldToPersonal(view, "mac");
        replace();
      } else {
        replace();
        movesOldToPersonal(view, "mac");
      }

      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(oldLocal);
      expect(shownUnderPersonal()).toEqual(macShown);
      expect(scope.getState().pendingHostId).toBe("spare");

      act(() => {
        useSettingsEnvironmentPickStore
          .getState()
          .followPick(scope.getState().pendingAct, teamPick);
        scope
          .getState()
          .completeHostEntry(
            { hostId: "spare", name: "Spare desktop" },
            teamPick,
          );
      });

      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(teamPick);
      expect(shownUnderPersonal()).toEqual(macShown);
      expect(scope.getState().pendingHostId).toBeNull();
    },
  );

  it("leaves a pick the person makes while the carry waits for the list", () => {
    const teamPick = { kind: "team", environmentId: "env-gamma" } as const;
    answer("old", awaiting, V11);
    useSettingsEnvironmentPickStore.setState({ pick: oldLocal });
    showMacUnderPersonal();
    runningOn([], { state: "loading" });
    const view = renderPicker("mac");
    movesOldToPersonal(view, "mac");
    act(() => useSettingsEnvironmentPickStore.getState().setPick(teamPick));

    runningOn(["old"], {});
    view.rerender(pickerElement("mac"));

    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(teamPick);
    expect(shownUnderPersonal()).toEqual(macShown);
  });

  it("shows the held default on the trigger until the list answers, then Personal with the computer", () => {
    answer("old", awaiting, V11);
    runningOn([], { state: "loading" });
    const view = renderPicker("old");
    const store = useSettingsEnvironmentPickStore;
    const trigger = screen.getByTestId("environment-picker-trigger");
    expect(store.getState().pick).toBeNull();
    expect(store.getState().defaultPick).toEqual(oldLocal);

    movesOldToPersonal(view, "old");

    expect(store.getState().pick).toBeNull();
    expect(store.getState().defaultPick).toEqual(oldLocal);
    expect(trigger.textContent).toContain("Old laptop");
    expect(trigger.textContent).not.toContain("Personal");

    runningOn(["old"], {});
    view.rerender(pickerElement("old"));

    expect(store.getState().defaultPick).toEqual(PERSONAL_PICK);
    expect(trigger.textContent).toBe("PersonalIndividual");
    expect(shownUnderPersonal()).toEqual(oldShown);
  });

  it("carries the computer when the list failed but still names it", () => {
    answer("old", awaiting, V11);
    useSettingsEnvironmentPickStore.setState({ pick: oldLocal });
    showMacUnderPersonal();
    runningOn(["old"], { state: "failed", readFailed: true });
    const view = renderPicker("mac");

    movesOldToPersonal(view, "mac");

    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
      PERSONAL_PICK,
    );
    expect(shownUnderPersonal()).toEqual(oldShown);
  });
});
