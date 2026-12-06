import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement, ReactNode } from "react";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import type { EnvironmentStatusResponseV11 } from "@traycer/protocol/host/environment-schemas";
import {
  act,
  cleanup,
  fireEvent,
  render as testingRender,
  type RenderResult,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, useLayoutEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EnvironmentPicker } from "@/components/settings/environment-picker";
import { SettingsDefaultHost } from "@/components/settings/settings-default-host";
import type {
  HostsRunningConfiguration,
  RunningHost,
} from "@/components/settings/environment/hosts-running-configuration-model";
import {
  hostScopeFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import type { NegotiatedMethodVersion } from "@/lib/host/read-negotiated-method-version";
import { PERSONAL_PICK } from "@/lib/settings-environment-pages";
import { useMoveSheetStore } from "@/stores/settings/move-sheet-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";

function render(ui: ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  function Wrapper({ children }: { readonly children: ReactNode }) {
    return (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
  }
  return testingRender(ui, { wrapper: Wrapper });
}

// The two per-host reads the picker draws from are queries and a manifest
// registry; they are the boundary, so the suite answers them directly.
const reads = vi.hoisted(
  (): {
    readonly statuses: Map<string, unknown>;
    readonly versions: Map<string, unknown>;
    running: HostsRunningConfiguration | null;
    invitations: Array<{
      environmentId: string;
      teamName: string;
      role: "admin" | "editor" | "viewer";
      paidPlan: boolean;
    }>;
    acceptOutcome: "accepted" | "not_found";
    accepted: string[];
    /** While set, an Accept's answer waits until a test calls it. */
    holdAccept: boolean;
    heldAccept: (() => void) | null;
    /** The account's configurations, as `environment.list` answers them. */
    environments: Array<{
      environmentId: string;
      ownerKind: "user" | "organization";
      label: string;
    }>;
    /** How many times anything asked for the invitations read. */
    invitationReads: number;
  } => ({
    statuses: new Map<string, unknown>(),
    versions: new Map<string, unknown>(),
    running: null,
    invitations: [],
    acceptOutcome: "accepted",
    accepted: [],
    holdAccept: false,
    heldAccept: null,
    environments: [],
    invitationReads: 0,
  }),
);
// The hosts running Personal come from one hook (its list is tested on its
// own); the picker draws whatever it answers.
vi.mock(
  "@/components/settings/environment/use-hosts-running-configuration",
  () => ({
    useHostsRunningPersonal: () => reads.running,
  }),
);
vi.mock("@/hooks/environment/use-registered-host-environment-statuses", () => ({
  useRegisteredHostEnvironmentStatuses: () => reads.statuses,
}));
vi.mock("@/hooks/host/use-host-negotiated-method-version", () => ({
  useHostNegotiatedMethodVersions: () => reads.versions,
}));
// The invited rows and the Accept behind Review are the host's; this suite
// answers them directly.
vi.mock("@/hooks/environment/use-environment-invitations", () => ({
  useEnvironmentInvitationsQuery: () => {
    reads.invitationReads += 1;
    return { data: { invitations: reads.invitations } };
  },
  useEnvironmentInvitationsEntryHash: () => "invitations-entry",
  useEnvironmentInvitationAcceptMutation: () => ({
    isPending: false,
    mutate: (
      variables: { environmentId: string },
      options: {
        onSuccess: (response: { outcome: "accepted" | "not_found" }) => void;
      },
    ) => {
      reads.accepted.push(variables.environmentId);
      const answer = (): void => {
        options.onSuccess({ outcome: reads.acceptOutcome });
      };
      if (reads.holdAccept) reads.heldAccept = answer;
      else answer();
    },
  }),
}));
// The team rows read the account's configuration list; this suite has none.
vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ({
    data: { environments: reads.environments },
  }),
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => null,
}));
/**
 * Where a press could take the surface, as the commands it would issue: a
 * pick moves nothing. `navigateToSettingsSection` is real and reaches this
 * bridge.
 */
const surface = vi.hoisted(() => ({
  openSettings: vi.fn(),
  setSection: vi.fn(),
}));
vi.mock("@/stores/tabs/system-tab-modal-bridge", () => ({
  getSystemTabModalApi: () => ({
    isOverlayActive: () => false,
    openSettings: surface.openSettings,
    setSection: surface.setSection,
    active: null,
    close: () => undefined,
  }),
}));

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
  // No consent while a move runs: the status serves the migration
  // MARKER's consent and the host writes that marker only once the upload
  // has finished (`traycer-host/.../migration/migrator.ts`, step 5). A
  // fixture that sets it here invites a reader to key on it.
});
const applyingStalled = environmentStatusFixture({
  principal: null,
  planes: { records: "moved", broker: "moved", room: "moved" },
  setup: { stage: "applying", state: "stalled" },
});
const running = environmentStatusFixture({ principal: { kind: "personal" } });

function pickerElement(windowHostId: string) {
  const hosts = [
    hostScopeOptionFixture({ hostId: "mac", name: "MacBook Pro" }),
    hostScopeOptionFixture({ hostId: "dev", name: "dev-box" }),
    hostScopeOptionFixture({ hostId: "old", name: "Old laptop" }),
    hostScopeOptionFixture({ hostId: "tiny", name: "Tiny" }),
  ];
  return (
    <EnvironmentPicker
      scope={hostScopeFixture({
        hosts,
        host: hosts[0],
        activeHostId: windowHostId,
      })}
    />
  );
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
    hiddenRunning: false,
    readFailed: false,
    collisions: [],
    retry: () => undefined,
    ...overrides,
  };
}

function openMenu(): void {
  fireEvent.pointerDown(screen.getByTestId("environment-picker-trigger"), {
    button: 0,
    ctrlKey: false,
    pointerType: "mouse",
  });
}

beforeEach(() => {
  reads.statuses.clear();
  reads.versions.clear();
  reads.invitations = [];
  reads.acceptOutcome = "accepted";
  reads.accepted = [];
  reads.holdAccept = false;
  reads.heldAccept = null;
  reads.environments = [];
  reads.invitationReads = 0;
  runningOn([], {});
  surface.openSettings.mockClear();
  surface.setSection.mockClear();
  useSettingsEnvironmentPickStore.setState({
    pick: null,
    defaultPick: PERSONAL_PICK,
  });
  useMoveSheetStore.setState({ target: null });
  useSettingsHostScopeStore.getState().reset();
});

afterEach(() => {
  cleanup();
});

describe("<EnvironmentPicker />", () => {
  it("defaults a listed active sandbox to Personal without reading a Local status", () => {
    const host = hostScopeOptionFixture({
      hostId: "sandbox",
      sandbox: {
        state: "awake",
        frozen: false,
        summary: null,
        teamOwned: false,
        ownerKind: "unknown",
      },
    });
    render(
      <EnvironmentPicker
        scope={hostScopeFixture({
          hosts: [host],
          host,
          activeHostId: host.hostId,
        })}
      />,
    );
    expect(screen.getByTestId("environment-picker-trigger").textContent).toBe(
      "Personal",
    );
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
    expect(trigger.textContent).toBe("MacBook ProRuns its own settings");
  });

  it("draws an awaiting_consent host under its own-settings group and opens the move sheet", () => {
    answer("mac", running, V11);
    answer("dev", running, V11);
    answer("old", awaiting, V11);
    runningOn(["MacBook Pro", "dev-box"], {});
    renderPicker("mac");
    openMenu();

    const row = screen.getByTestId("environment-picker-local-old");
    expect(row.textContent).toContain("Old laptop");
    expect(row.textContent).toContain("its own settings, not in Personal yet");
    expect(screen.getByTestId("environment-picker-personal").textContent).toBe(
      "Personalyour settings · on MacBook Pro, dev-box",
    );

    fireEvent.click(screen.getByTestId("environment-picker-move-old"));
    expect(useMoveSheetStore.getState().target).toEqual({
      hostId: "old",
      hostName: "Old laptop",
    });
  });

  it("draws the Move to Personal verb after the row's subtitle, still its own menu item", () => {
    answer("mac", running, V11);
    answer("old", awaiting, V11);
    renderPicker("mac");
    openMenu();

    const verb = screen.getByRole("menuitem", { name: "Move to Personal" });
    expect(verb).toBe(screen.getByTestId("environment-picker-move-old"));
    expect(verb.textContent).toBe("· Move to Personal");
    expect(verb.querySelector("[aria-hidden]")?.textContent).toContain("·");
  });

  it("groups its own-settings computer as an unindented row without a badge", () => {
    answer("mac", running, V11);
    answer("old", awaiting, V11);
    renderPicker("mac");
    openMenu();

    const row = screen.getByTestId("environment-picker-local-old");
    expect(screen.getByText("Runs its own settings")).toBeTruthy();
    expect(row.getAttribute("data-inset")).not.toBe("true");
    expect(row.textContent).not.toContain("Local");
  });

  it("labels the trigger with the own-settings badge when the pick is local", async () => {
    answer("old", awaiting, V11);
    renderPicker("old");

    await userEvent.hover(
      within(screen.getByTestId("environment-picker-trigger")).getByText(
        "Runs its own settings",
      ),
    );

    expect((await screen.findByRole("tooltip")).textContent).toBe(
      "Settings on this computer only",
    );
  });

  it("shows the full name in a tooltip on the closed trigger", async () => {
    const user = userEvent.setup();
    answer("mac", running, V11);
    renderPicker("mac");
    await user.hover(
      within(screen.getByTestId("environment-picker-trigger")).getByText(
        "Personal",
      ),
    );
    expect((await screen.findByRole("tooltip")).textContent).toBe("Personal");
    cleanup();

    answer("old", awaiting, V11);
    renderPicker("old");
    await user.hover(
      within(screen.getByTestId("environment-picker-trigger")).getByText(
        "Old laptop",
      ),
    );
    expect((await screen.findByRole("tooltip")).textContent).toBe("Old laptop");
    cleanup();

    reads.environments = [
      { environmentId: "env-a", ownerKind: "organization", label: "Acme" },
    ];
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "team", environmentId: "env-a" },
    });
    answer("mac", running, V11);
    renderPicker("mac");
    await user.hover(
      within(screen.getByTestId("environment-picker-trigger")).getByText(
        "Acme",
      ),
    );
    expect((await screen.findByRole("tooltip")).textContent).toBe("Acme");
  });

  it("draws a host whose consent is recorded as partly moved, and finish moving opens its Overview", () => {
    answer("old", partlyMoved, V11);
    renderPicker("mac");
    openMenu();

    expect(
      screen.getByTestId("environment-picker-local-old").textContent,
    ).toContain("partly in Personal");
    expect(screen.queryByTestId("environment-picker-move-old")).toBeNull();

    fireEvent.click(screen.getByTestId("environment-picker-finish-old"));
    expect(useSettingsHostScopeStore.getState().pendingHostId).toBe("old");
    expect(surface.openSettings).toHaveBeenCalledWith(
      expect.objectContaining({ section: "host" }),
    );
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
    renderPicker("mac");
    openMenu();

    const grey = screen.getByTestId("environment-picker-local-old");
    expect(
      within(grey).getByText("Update to view these settings."),
    ).toBeTruthy();
    expect(grey.getAttribute("aria-disabled")).toBe("true");
    expect(screen.queryByTestId("environment-picker-local-tiny")).toBeNull();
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
      "Old laptopRuns its own settings",
    );
    cleanup();

    useSettingsEnvironmentPickStore.setState({ defaultPick: PERSONAL_PICK });
    answer("mac", running, V11);
    renderPicker("mac");
    expect(useSettingsEnvironmentPickStore.getState().defaultPick).toEqual(
      PERSONAL_PICK,
    );
    expect(screen.getByTestId("environment-picker-trigger").textContent).toBe(
      "Personal",
    );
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
      expect(trigger.textContent).toBe("Personal");
      if (macAnswersFirst) {
        expect(store.getState().defaultPick).toEqual(macLocal);
        return;
      }

      answer("mac", awaiting, V11);
      view.rerender(pickerElement("mac"));
      expect(store.getState().defaultPick).toEqual(macLocal);
      expect(store.getState().pick).toEqual(PERSONAL_PICK);
      expect(trigger.textContent).toBe("Personal");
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
    expect(within(trigger).getByText("Setup")).toBeTruthy();
    expect(within(trigger).queryByText("Runs its own settings")).toBeNull();

    openMenu();
    const row = screen.getByTestId("environment-picker-local-mac");
    expect(screen.getByText("Computers")).toBeTruthy();
    expect(
      within(row).getByText("Setup stopped while applying your settings."),
    ).toBeTruthy();
    expect(row.textContent).not.toContain("Runs its own settings");
    fireEvent.click(row);
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "local",
      hostId: "mac",
      hostName: "MacBook Pro",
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
    openMenu();
    expect(screen.queryByTestId("environment-picker-local-mac")).toBeNull();
  });

  it("gives this window's own computer its Local row while the account's host list leaves it out, and no other unlisted computer", () => {
    // A new computer registers with remote access off, and the account's host
    // list omits it until remote access is on.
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
      <EnvironmentPicker
        scope={hostScopeFixture({ hosts, host: hosts[0], activeHostId: "mac" })}
      />,
    );
    openMenu();

    expect(
      screen.getByTestId("environment-picker-local-mac").textContent,
    ).toContain("its own settings, not in Personal yet");
    expect(screen.queryByTestId("environment-picker-local-dev")).toBeNull();
    fireEvent.click(screen.getByTestId("environment-picker-move-mac"));
    expect(useMoveSheetStore.getState().target).toEqual({
      hostId: "mac",
      hostName: "MacBook Pro",
    });
  });

  it("names the hosts the hook reports under Personal, and claims none while the list is unread", () => {
    const cases: readonly [
      readonly string[],
      Partial<HostsRunningConfiguration>,
      string,
    ][] = [
      [
        ["MacBook Pro", "dev-box", "ci-box"],
        {},
        "Personalyour settings · on MacBook Pro, dev-box and 1 more",
      ],
      [[], {}, "Personalyour settings · not on any computer or sandbox"],
      [["MacBook Pro"], { state: "loading" }, "Personalyour settings"],
      [[], { state: "failed" }, "Personalyour settings"],
    ];
    for (const [names, overrides, text] of cases) {
      runningOn(names, overrides);
      renderPicker("mac");
      openMenu();
      expect(
        screen.getByTestId("environment-picker-personal").textContent,
      ).toBe(text);
      cleanup();
    }
  });

  it("offers Rename for two computers sharing a name, on this computer's Overview when it is one of them", () => {
    reads.running = {
      hosts: [runningHost("other", false), runningHost("mac", true)],
      state: "ready",
      thisComputerUnread: false,
      hiddenRunning: false,
      readFailed: false,
      collisions: [
        { hostName: "windows-test-machine", hostIds: ["other", "mac"] },
      ],
      retry: () => undefined,
    };
    renderPicker("mac");
    openMenu();

    const line = screen.getByTestId("environment-picker-name-collision");
    expect(line.textContent).toBe(
      "Two computers are named windows-test-machine · Rename",
    );
    fireEvent.click(line);
    expect(useSettingsHostScopeStore.getState().pendingHostId).toBe("mac");
    expect(surface.openSettings).toHaveBeenCalledWith(
      expect.objectContaining({ section: "host" }),
    );
    cleanup();

    useSettingsHostScopeStore.getState().reset();
    reads.running = {
      hosts: [runningHost("other", false), runningHost("third", false)],
      state: "ready",
      thisComputerUnread: false,
      hiddenRunning: false,
      readFailed: false,
      collisions: [
        { hostName: "windows-test-machine", hostIds: ["other", "third"] },
      ],
      retry: () => undefined,
    };
    renderPicker("mac");
    openMenu();
    fireEvent.click(screen.getByTestId("environment-picker-name-collision"));
    expect(useSettingsHostScopeStore.getState().pendingHostId).toBe("other");
  });

  it("sets a picked Local row and leaves the surface where it is", () => {
    answer("old", awaiting, V11);
    renderPicker("mac");
    openMenu();

    act(() => {
      fireEvent.click(screen.getByTestId("environment-picker-local-old"));
    });
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "local",
      hostId: "old",
      hostName: "Old laptop",
    });
    expect(surface.openSettings).not.toHaveBeenCalled();
    expect(surface.setSection).not.toHaveBeenCalled();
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
        <EnvironmentPicker
          scope={hostScopeFixture({
            hosts,
            host: hosts[0],
            activeHostId: "mac",
          })}
        />,
      );
    }

    it("lists an away computer that never answered and has not moved, and picks it", () => {
      answer("mac", running, V11);
      runningOn(["mac"], {});
      renderWith({ hostId: "old", name: "Old laptop", connectable: false });
      openMenu();

      const row = screen.getByTestId("environment-picker-local-old");
      expect(row.textContent).toContain("Can't reach Old laptop from here");
      expect(within(row).queryByText("Move to Personal")).toBeNull();
      act(() => {
        fireEvent.click(row);
      });
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
        kind: "local",
        hostId: "old",
        hostName: "Old laptop",
      });
    });

    it("lists no away computer that runs Personal, or while Personal's list is unread", () => {
      answer("mac", running, V11);
      runningOn(["mac", "old"], {});
      const view = renderWith({
        hostId: "old",
        name: "Old laptop",
        connectable: false,
      });
      openMenu();
      expect(screen.queryByTestId("environment-picker-local-old")).toBeNull();
      view.unmount();

      runningOn([], { state: "loading" });
      renderWith({ hostId: "old", name: "Old laptop", connectable: false });
      openMenu();
      expect(screen.queryByTestId("environment-picker-local-old")).toBeNull();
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
          live: false,
        },
      });
      openMenu();

      expect(
        screen.getByTestId("environment-picker-local-old").textContent,
      ).toContain("Can't reach Old laptop from here");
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
      openMenu();

      expect(screen.queryByTestId("environment-picker-local-old")).toBeNull();
    });

    it("offers no Move to Personal for a team's computer whose status does not name the team yet", () => {
      answer("mac", running, V11);
      answer("old", awaiting, V11);
      runningOn(["mac"], {});
      renderWith({ hostId: "old", name: "Old laptop", kind: "machine" });
      openMenu();

      expect(screen.queryByTestId("environment-picker-local-old")).toBeNull();
      expect(screen.queryByText("Move to Personal")).toBeNull();
    });
  });

  // The invitations read is account-wide. The only thing that needs it before
  // the dropdown opens is the trigger with a pick no membership can name, so
  // a trigger naming a team the person is in must not ask for it: otherwise
  // every Settings visit carries that request, for everyone, invited or not.
  it("asks for no invitations while the membership list names the pick", () => {
    reads.environments = [
      { environmentId: "env-a", ownerKind: "organization", label: "Acme" },
    ];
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

  // And where no membership can name it — the pick the person was removed
  // from and invited back to — the invitation still names it, which is the
  // whole reason that read is reachable from here.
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

  describe("an invited team", () => {
    function inviteTo(environmentId: string, teamName: string): void {
      reads.invitations = [
        { environmentId, teamName, role: "editor", paidPlan: true },
      ];
      answer("mac", running, V11);
      renderPicker("mac");
      openMenu();
    }

    it("shows the invitation subtitle and Review as a separate action", () => {
      inviteTo("env-beta", "Beta");

      const row = screen.getByTestId("environment-invitation-env-beta");
      expect(row.textContent).toContain("Beta");
      expect(row.textContent).toContain(
        "Invited you · not yours to edit until you accept",
      );
      expect(row.getAttribute("aria-disabled")).toBeNull();
      expect(
        screen.getByTestId("environment-invitation-review-env-beta"),
      ).toBeTruthy();
    });

    it("opens the grant from Review, and picks the team once Accept joins it", async () => {
      inviteTo("env-beta", "Beta");

      fireEvent.click(
        screen.getByTestId("environment-invitation-review-env-beta"),
      );
      expect(
        await screen.findByRole("heading", { name: "You're invited to Beta" }),
      ).toBeTruthy();
      expect(reads.accepted).toEqual([]);

      fireEvent.click(screen.getByTestId("invite-accept"));

      expect(reads.accepted).toEqual(["env-beta"]);
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
        kind: "team",
        environmentId: "env-beta",
      });
      expect(screen.queryByTestId("invite-accept-dialog")).toBeNull();
    });

    it("joins the team but keeps a pick made while its Accept was answering", async () => {
      reads.holdAccept = true;
      inviteTo("env-beta", "Beta");
      fireEvent.click(
        screen.getByTestId("environment-invitation-review-env-beta"),
      );
      fireEvent.click(await screen.findByTestId("invite-accept"));
      act(() => {
        useSettingsEnvironmentPickStore.getState().setPick(PERSONAL_PICK);
      });

      act(() => {
        reads.heldAccept?.();
      });

      expect(reads.accepted).toEqual(["env-beta"]);
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
        PERSONAL_PICK,
      );
    });

    it("says the invitation is gone, and keeps the pick, when it was withdrawn", async () => {
      reads.acceptOutcome = "not_found";
      inviteTo("env-beta", "Beta");

      fireEvent.click(
        screen.getByTestId("environment-invitation-review-env-beta"),
      );
      fireEvent.click(await screen.findByTestId("invite-accept"));

      expect(
        (await screen.findByTestId("invite-accept-gone")).textContent,
      ).toBe("This invitation is no longer open.");
      expect(useSettingsEnvironmentPickStore.getState().pick).toBeNull();
    });
  });
});

describe("a Local pick whose computer moved to Personal", () => {
  const oldLocal = {
    kind: "local",
    hostId: "old",
    hostName: "Old laptop",
  } as const;
  const macShown = { hostId: "mac", name: "MacBook Pro" } as const;
  const oldShown = { hostId: "old", name: "Old laptop" } as const;
  const shownUnderPersonal = () =>
    useSettingsHostScopeStore.getState().hostByEnvironment["personal"];

  function showMacUnderPersonal(): void {
    useSettingsHostScopeStore.setState({
      hostByEnvironment: { personal: macShown },
    });
  }

  function movesOldToPersonal(view: RenderResult, windowHostId: string): void {
    answer("old", running, V11);
    view.rerender(pickerElement(windowHostId));
  }

  it("turns the pick into Personal and shows the computer there, replacing an earlier choice", () => {
    answer("old", awaiting, V11);
    useSettingsEnvironmentPickStore.setState({ pick: oldLocal });
    showMacUnderPersonal();
    runningOn(["old", "mac"], {});
    const view = renderPicker("mac");
    expect(shownUnderPersonal()).toEqual(macShown);

    movesOldToPersonal(view, "mac");

    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
      PERSONAL_PICK,
    );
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

  it("turns the default into Personal on a page that kept its computer when the app's active computer changed", () => {
    answer("old", awaiting, V11);
    runningOn(["old"], {});
    showMacUnderPersonal();
    const onOldPage = () => (
      <SettingsDefaultHost value={{ hostId: "old", capture: () => undefined }}>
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
    expect(trigger.textContent).toBe("Personal");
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
