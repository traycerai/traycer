import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { RefObject } from "react";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EnvironmentStatusResponseV14 } from "@traycer/protocol/host/environment-schemas";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { EnvironmentSidebarGroupTop } from "@/components/settings/environment/environment-sidebar-switcher";
import {
  hostScopeFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import {
  HostOverviewSettingsCard,
  type RailFollowOwner,
} from "@/components/settings/panels/host-overview-settings-card";
import { NO_RECEIPT } from "@/components/settings/panels/__tests__/ownership-receipt-fixture";
import {
  buildEnvironmentClient,
  environmentStatusFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import type { EnvironmentHostBinding } from "@traycer/protocol/host/environment/contracts";
import { PERSONAL_PICK } from "@/lib/settings-environment-pages";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";

const reads = vi.hoisted(() => ({
  statuses: new Map<string, EnvironmentStatusResponseV14 | null>(),
  runningHostIds: [] as string[],
}));

vi.mock(
  "@/components/settings/environment/use-hosts-running-configuration",
  () => ({
    useHostsRunningPersonal: () => ({
      hosts: reads.runningHostIds.map((hostId) => ({
        hostId,
        hostName: hostId,
        name: hostId,
        kind: "personal" as const,
        isThisComputer: false,
      })),
      state: "ready" as const,
      thisComputerUnread: false,
      readFailed: false,
      retry: () => undefined,
    }),
  }),
);
// The Overview's upgrade card counts the window's hosts through the scope; the
// real one needs a runner host this suite does not mount.
vi.mock(
  "@/components/settings/host-scope/use-host-scope",
  async (importOriginal) => {
    const { hostScopeFixture: fixture, hostScopeOptionFixture: option } =
      await import("@/components/settings/host-scope/host-scope-fixture");
    const scope = fixture({
      hosts: [option({ hostId: "old", name: "Old laptop" })],
    });
    return {
      ...(await importOriginal<
        typeof import("@/components/settings/host-scope/use-host-scope")
      >()),
      useHostScopeFor: () => scope,
    };
  },
);
vi.mock("@/hooks/environment/use-registered-host-environment-statuses", () => ({
  useRegisteredHostEnvironmentAnswers: () => reads.statuses,
  useRegisteredHostEnvironmentStatuses: () => ({
    statuses: reads.statuses,
    failedHostIds: new Set(),
  }),
}));
vi.mock("@/hooks/environment/use-environment-invitations", () => ({
  useEnvironmentInvitationsQuery: () => ({
    data: { invitations: [] },
    isError: false,
    isPending: false,
    isEnabled: false,
  }),
  useEnvironmentInvitationsEntryHash: () => "invitations-entry",
  useEnvironmentInvitationAcceptMutation: () => ({
    isPending: false,
    mutate: () => undefined,
  }),
}));
vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ({
    data: { environments: [] },
    isError: false,
    isPending: false,
    isEnabled: false,
  }),
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => null,
}));
vi.mock("@/components/settings/details/settings-details-button", () => ({
  SettingsDetailsButton: () => null,
  SettingsDetailsDialog: () => null,
}));
vi.mock(
  "@/components/settings/details/use-host-settings-details-subject",
  () => ({
    useHostSettingsDetailsSubject: () => null,
  }),
);

const BINDING: EnvironmentHostBinding = {
  hostId: "old",
  environment: {
    environmentId: "personal",
    ownerKind: "user",
    ownerId: "user-a",
    roomId: "room-a",
    label: "Personal",
  },
  explicit: false,
  enrolledByUserId: null,
  canUnbind: false,
};

function mount(status: EnvironmentStatusResponseV14): void {
  mountRail(status, "picker-first");
}

// The Overview's follow and the dropdown's carry both run in the effects of
// one commit, so which is mounted first decides which runs first.
function mountRail(
  status: EnvironmentStatusResponseV14,
  order: "picker-first" | "overview-first",
): void {
  reads.statuses.set("old", status);
  recordNegotiatedHostManifest("old", {
    "environment.status": { major: 1, minor: 1 },
  });
  const { client } = buildEnvironmentClient({ hostId: "old", handlers: {} });
  const host = hostScopeOptionFixture({ hostId: "old", name: "Old laptop" });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const railFollowRef: RefObject<RailFollowOwner | null> = { current: null };
  const picker = (
    <EnvironmentSidebarGroupTop
      label="Environment"
      globalScope={hostScopeFixture({
        hosts: [host],
        host,
        activeHostId: "old",
      })}
      mode={{
        kind: "modal",
        activeSection: "host",
        onSelect: () => undefined,
      }}
      variant="rail"
    />
  );
  const overview = (
    <HostOverviewSettingsCard
      client={client}
      hostId="old"
      hostName="Old laptop"
      status={status}
      binding={BINDING}
      owner={null}
      isLocalMachine={false}
      receipt={NO_RECEIPT}
      railFollowRef={railFollowRef}
    />
  );
  render(
    <QueryClientProvider client={queryClient}>
      {order === "picker-first" ? picker : overview}
      {order === "picker-first" ? overview : picker}
    </QueryClientProvider>,
  );
}

async function flushEffects(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

beforeEach(() => {
  reads.statuses.clear();
  reads.runningHostIds = [];
  useSettingsHostScopeStore.getState().reset();
  useSettingsEnvironmentPickStore.setState({
    pick: null,
    defaultPick: PERSONAL_PICK,
  });
});

afterEach(() => {
  cleanup();
  resetNegotiatedManifests();
});

describe("the Overview row and the Environment dropdown on a stopped move", () => {
  it("leaves the rail alone when the stopped move has no Local row", async () => {
    const picks: string[] = [];
    const unsubscribe = useSettingsEnvironmentPickStore.subscribe(
      (state, previous) => {
        if (state.pick === previous.pick) return;
        picks.push(state.pick === null ? "cleared" : state.pick.kind);
      },
    );
    mount(
      environmentStatusFixture({
        setup: { stage: "moving_settings", state: "stalled" },
      }),
    );
    await flushEffects();

    expect(useSettingsEnvironmentPickStore.getState().pick).toBeNull();
    expect(picks).not.toContain("local");
    expect(
      screen.getByTestId("environment-picker-trigger").textContent,
    ).toContain("Personal");
    expect(
      within(screen.getByRole("combobox", { name: "Environment" })).getByText(
        "Old laptop",
      ),
    ).toBeTruthy();
    unsubscribe();
  });

  it("settles on the computer when the stopped move still has a Local row", async () => {
    const picks: string[] = [];
    const unsubscribe = useSettingsEnvironmentPickStore.subscribe(
      (state, previous) => {
        if (state.pick === previous.pick) return;
        picks.push(state.pick === null ? "cleared" : state.pick.kind);
      },
    );
    mount(
      environmentStatusFixture({
        principal: null,
        planes: { records: "stopped", broker: "stopped", room: "stopped" },
        setup: { stage: "moving_settings", state: "stalled" },
      }),
    );
    await flushEffects();

    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "local",
      hostId: "old",
      hostName: "Old laptop",
    });
    expect(picks).not.toContain("cleared");
    expect(
      screen.getByTestId("environment-picker-trigger").textContent,
    ).toContain("Old laptop");
    unsubscribe();
  });
});

describe("the Overview row and the Environment dropdown during a move", () => {
  const moving = { setup: { stage: "moving_settings", state: "running" } };

  it("keeps the computer's own settings while its planes are still its own", async () => {
    const localPick = {
      kind: "local" as const,
      hostId: "old",
      hostName: "Old laptop",
    };
    useSettingsEnvironmentPickStore.getState().setPick(localPick);
    mount(
      environmentStatusFixture({
        ...moving,
        planes: { records: "local", broker: "local", room: "local" },
      }),
    );
    await flushEffects();

    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(localPick);
    expect(
      screen.getByTestId("environment-picker-trigger").textContent,
    ).toContain("Old laptop");
    expect(
      within(screen.getByRole("combobox", { name: "Environment" })).getByText(
        "Old laptop",
      ),
    ).toBeTruthy();
  });

  it("keeps the computer's own settings while only some of its planes have moved", async () => {
    const localPick = {
      kind: "local" as const,
      hostId: "old",
      hostName: "Old laptop",
    };
    useSettingsEnvironmentPickStore.getState().setPick(localPick);
    mount(
      environmentStatusFixture({
        ...moving,
        planes: { records: "moved", broker: "local", room: "local" },
      }),
    );
    await flushEffects();

    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(localPick);
    expect(
      within(screen.getByRole("combobox", { name: "Environment" })).getByText(
        "Old laptop",
      ),
    ).toBeTruthy();
  });

  it("follows Personal once no plane is the computer's own", async () => {
    useSettingsEnvironmentPickStore.getState().setPick({
      kind: "local",
      hostId: "old",
      hostName: "Old laptop",
    });
    mount(environmentStatusFixture(moving));
    await flushEffects();

    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
      PERSONAL_PICK,
    );
    expect(
      within(screen.getByRole("combobox", { name: "Environment" })).getByText(
        "Personal",
      ),
    ).toBeTruthy();
  });

  it.each(["picker-first", "overview-first"] as const)(
    "turns its own Local pick into Personal with the computer carried, not by the Overview's own write (%s)",
    async (order) => {
      useSettingsEnvironmentPickStore.getState().setPick({
        kind: "local",
        hostId: "old",
        hostName: "Old laptop",
      });
      useSettingsHostScopeStore.setState({
        hostByEnvironment: { personal: { hostId: "other", name: "Other" } },
      });
      reads.runningHostIds = ["old"];
      mountRail(environmentStatusFixture(moving), order);
      await flushEffects();

      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
        PERSONAL_PICK,
      );
      expect(
        useSettingsHostScopeStore.getState().hostByEnvironment["personal"],
      ).toEqual({ hostId: "old", name: "Old laptop" });
    },
  );
});

describe("the Overview row when the rail already shows the host source", () => {
  it("keeps a later environment pick", async () => {
    mount(environmentStatusFixture({}));
    await flushEffects();

    expect(useSettingsEnvironmentPickStore.getState().pick).toBeNull();
    expect(
      screen.getByTestId("environment-picker-trigger").textContent,
    ).toContain("Personal");

    const chosen = { kind: "team" as const, environmentId: "env-other" };
    act(() => {
      useSettingsEnvironmentPickStore.getState().setPick(chosen);
    });

    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(chosen);
  });
});
