import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type {
  HostListItem,
  HostOwnerPrincipal,
} from "@traycer/protocol/host/host-status";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { HostSwitcher } from "@/components/settings/host-scope/host-switcher";
import { NO_HOST_OPTION_REFUSALS } from "@/components/settings/host-scope/host-option-model";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { useAuthStore } from "@/stores/auth/auth-store";

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => null,
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  useAuthStore.setState({ status: "signed-out" });
});

const TEAM_A: HostOwnerPrincipal = {
  kind: "team",
  id: "team-a",
  name: "Alpha",
};
const TEAM_B: HostOwnerPrincipal = {
  kind: "team",
  id: "team-b",
  name: "Bravo",
};
const onSelect = vi.fn<(hostId: string) => void>();

function registryItem(
  hostId: string,
  owner: HostOwnerPrincipal | undefined,
): HostListItem {
  const base: HostListItem = {
    hostId,
    displayName: hostId,
    platform: "linux-x64",
    kind: "sandbox",
    publicKey: "pk",
    createdAt: new Date(0).toISOString(),
    updatePolicy: "manual",
    status: {
      connectivity: "connectable",
      viewerReachability: "unknown",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "1.4.2",
      lastSeenAt: new Date(0).toISOString(),
    },
  };
  return owner === undefined ? base : { ...base, owner };
}

function sandboxRow(
  hostId: string,
  owner: HostOwnerPrincipal | undefined,
  summary: Partial<SandboxSummary>,
): HostScopeOption {
  return hostScopeOptionFixture({
    hostId,
    name: hostId,
    kind: "sandbox",
    isLocalMachine: false,
    isActive: false,
    item: registryItem(hostId, owner),
    sandbox: {
      state: "awake",
      frozen: false,
      summary: sandboxSummaryFixture({
        id: `sbx-${hostId}`,
        hostId,
        ...summary,
      }),
      ownerKind: "unknown",
      teamOwned: owner?.kind === "team",
    },
  });
}

function physicalTeamRow(
  hostId: string,
  owner: HostOwnerPrincipal,
): HostScopeOption {
  return hostScopeOptionFixture({
    hostId,
    name: hostId,
    kind: "machine",
    isLocalMachine: false,
    isActive: false,
    item: { ...registryItem(hostId, owner), kind: "machine" },
    sandbox: null,
  });
}

const PERSONAL = hostScopeOptionFixture({
  hostId: "laptop",
  name: "Laptop",
  isActive: true,
});

function renderSwitcher(hosts: readonly HostScopeOption[]): void {
  render(
    <HostSwitcher
      refusalByHostId={NO_HOST_OPTION_REFUSALS}
      inertExceptHostId={null}
      hosts={hosts}
      selected={PERSONAL}
      activeHostId={PERSONAL.hostId}
      onSelect={onSelect}
      action={{ kind: "add-host", onSelect: () => undefined }}
      surface="field"
      intent="view"
      consequence={null}
      disabled={false}
      isLoading={false}
      listsFailed={false}
      accountHasHost={false}
      onRetryLists={() => undefined}
      updateViewForHost={null}
      environmentLabelForHost={null}
      composer={null}
    />,
  );
  fireEvent.click(screen.getByTestId("settings-host-switcher"));
  const browse = screen.queryByRole("button", { name: /Browse all hosts/ });
  if (browse !== null) fireEvent.click(browse);
}

function row(hostId: string): HTMLElement {
  return screen.getByTestId(`settings-host-switcher-option-${hostId}`);
}

describe("<HostSwitcher /> scoped host choices", () => {
  it("keeps permitted team computers and sandboxes in the same flat result list", () => {
    renderSwitcher([
      PERSONAL,
      physicalTeamRow("team-machine", TEAM_A),
      sandboxRow("alpha-sandbox", TEAM_A, {}),
      sandboxRow("bravo-sandbox", TEAM_B, {}),
    ]);

    expect(row("laptop")).toBeDefined();
    expect(row("team-machine")).toBeDefined();
    expect(row("alpha-sandbox")).toBeDefined();
    expect(row("bravo-sandbox")).toBeDefined();
    expect(
      document.querySelector('[data-testid^="settings-host-switcher-team-"]'),
    ).toBeNull();

    fireEvent.click(row("team-machine"));
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith("team-machine");
  });

  it("qualifies same-named sandboxes from the same team with stable visible identities", () => {
    const sameNamedSandbox = (hostId: string): HostScopeOption => {
      const host = sandboxRow(hostId, TEAM_A, { displayName: "Build" });
      const item = host.item;
      if (item === null)
        throw new Error("The sandbox fixture needs its registry item");
      return {
        ...host,
        name: "Build",
        item: { ...item, displayName: "Build" },
      };
    };
    renderSwitcher([
      PERSONAL,
      sameNamedSandbox("alpha-copy"),
      sameNamedSandbox("bravo-copy"),
    ]);

    const alpha = row("alpha-copy");
    const bravo = row("bravo-copy");
    expect(alpha.getAttribute("data-testid")).not.toBe(
      bravo.getAttribute("data-testid"),
    );
    expect(
      alpha.querySelector('[data-slot="host-choice-name"]')?.textContent,
    ).toBe("Build");
    expect(
      bravo.querySelector('[data-slot="host-choice-name"]')?.textContent,
    ).toBe("Build");
    expect(
      alpha.querySelector('[data-slot="host-choice-cue"]')?.textContent,
    ).toBe("1 of 2");
    expect(
      bravo.querySelector('[data-slot="host-choice-cue"]')?.textContent,
    ).toBe("2 of 2");
    expect(
      alpha.querySelector('[data-slot="host-choice-description"]')?.textContent,
    ).toContain("Alpha");
    expect(
      bravo.querySelector('[data-slot="host-choice-description"]')?.textContent,
    ).toContain("Alpha");
    expect(alpha.getAttribute("data-checked")).toBeNull();
    expect(bravo.getAttribute("data-checked")).toBeNull();
  });

  it("keeps unknown-owner rows and excludes Automations pods from general choices", () => {
    renderSwitcher([
      PERSONAL,
      sandboxRow("legacy-sandbox", undefined, {}),
      sandboxRow("automation-pod", TEAM_A, { kind: "automation" }),
    ]);

    expect(row("legacy-sandbox")).toBeDefined();
    expect(
      screen.queryByTestId("settings-host-switcher-option-automation-pod"),
    ).toBeNull();
  });

  it("does not add an account team row when the signed-in audience is absent", () => {
    renderSwitcher([PERSONAL, sandboxRow("alpha-sandbox", TEAM_A, {})]);

    expect(row("alpha-sandbox")).toBeDefined();
    expect(screen.queryByText("New Alpha sandbox")).toBeNull();
  });
});
