import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { TeamViewingHostPicker } from "@/components/settings/environment/team-viewing-host-picker";

// The viewing-host hook is the boundary: what it answers is what the picker
// draws.
const scope = vi.hoisted(() => ({
  hosts: [] as Array<{
    hostId: string;
    hostLabel: string | null;
    hostPlatform?: string | null;
  }>,
  viewing: null as { hostId: string; hostLabel: string | null } | null,
  selectable: new Set<string>(),
  pending: false,
  hasData: true,
  error: null as HostRpcError | null,
  refetch: vi.fn(),
}));
// Only the hook is faked: `canSwitchViewingHost` stays real, since the
// answer these cases are about is the one it gives for a scope.
vi.mock("@/hooks/environment/team/use-team-viewing-host", async (original) => ({
  ...(await original<
    typeof import("@/hooks/environment/team/use-team-viewing-host")
  >()),
  useTeamViewingHost: () => ({
    hosts: {
      isError: scope.error !== null,
      isPending: scope.pending,
      data:
        scope.pending || !scope.hasData ? undefined : { hosts: scope.hosts },
      error: scope.error,
      refetch: scope.refetch,
    },
    viewingHost: scope.viewing,
    client: null,
    selectHost: vi.fn(),
    canSelectHost: (hostId: string) => scope.selectable.has(hostId),
  }),
}));

const machine = vi.hoisted(() => ({
  id: null as string | null,
  listeners: new Set<() => void>(),
}));
vi.mock("@/lib/host", async (original) => ({
  ...(await original<typeof import("@/lib/host")>()),
  useHostBinding: () => ({
    directory: {
      getLocalHostId: () => machine.id,
      onChange: (notify: () => void) => {
        machine.listeners.add(notify);
        return { dispose: () => machine.listeners.delete(notify) };
      },
    },
  }),
}));

const STUDIO = { hostId: "host-a", hostLabel: "Studio" };
const LAPTOP = { hostId: "host-b", hostLabel: "Laptop" };

function hostListFailure(): HostRpcError {
  return new HostRpcError({
    code: "RPC_ERROR",
    message: "The host list could not be read.",
    requestId: "req-team-viewing-host-picker",
    method: "environment.host.list",
    fatalDetails: null,
  });
}

function renderPicker(): void {
  render(
    <TeamViewingHostPicker
      open={false}
      onOpenChange={vi.fn()}
      configurationName="Acme"
    />,
  );
}

beforeEach(() => {
  machine.id = null;
  scope.hosts = [];
  scope.viewing = null;
  scope.selectable = new Set();
  scope.pending = false;
  scope.hasData = true;
  scope.error = null;
  scope.refetch.mockReset();
});

afterEach(cleanup);

describe("<TeamViewingHostPicker />", () => {
  it("names the viewed host and offers Use another host when another eligible host exists", () => {
    scope.hosts = [STUDIO, LAPTOP];
    scope.viewing = STUDIO;
    scope.selectable = new Set(["host-a", "host-b"]);
    renderPicker();

    expect(screen.getByText("as reported by Studio")).toBeTruthy();
    expect(screen.getByRole("combobox").textContent).toBe("Use another host");
  });

  it("refreshes the team's host list, not the app's hosts, from the open picker", async () => {
    scope.hosts = [STUDIO, LAPTOP].map((host) => ({
      ...host,
      hostPlatform: "darwin-arm64",
    }));
    scope.viewing = STUDIO;
    scope.selectable = new Set(["host-a", "host-b"]);
    scope.refetch.mockResolvedValue(undefined);
    render(
      <TeamViewingHostPicker
        open
        onOpenChange={vi.fn()}
        configurationName="Acme"
      />,
    );

    fireEvent.click(
      await screen.findByRole("button", { name: "Refresh hosts" }),
    );

    expect(scope.refetch).toHaveBeenCalledExactlyOnceWith({
      cancelRefetch: false,
    });
  });

  it("is just the viewed host's name when it is the only eligible host", () => {
    scope.hosts = [STUDIO];
    scope.viewing = STUDIO;
    scope.selectable = new Set(["host-a"]);
    renderPicker();

    expect(screen.getByText("as reported by Studio")).toBeTruthy();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByText("·")).toBeNull();
  });

  it("does not count an offline host as another eligible one", () => {
    scope.hosts = [STUDIO, LAPTOP];
    scope.viewing = STUDIO;
    scope.selectable = new Set(["host-a"]);
    renderPicker();

    expect(screen.getByText("as reported by Studio")).toBeTruthy();
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("keeps host-list recovery visible when only the viewed host is eligible", () => {
    scope.hosts = [STUDIO];
    scope.viewing = STUDIO;
    scope.selectable = new Set(["host-a"]);
    scope.error = hostListFailure();
    renderPicker();

    expect(screen.getByText("as reported by Studio")).toBeTruthy();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.getByRole("status").textContent).toContain(
      "Couldn't refresh hosts.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(scope.refetch).toHaveBeenCalledOnce();
  });

  it("offers retry after an initial transient failure before any host is cached", () => {
    scope.hasData = false;
    scope.error = hostListFailure();
    renderPicker();

    expect(screen.queryByText(/as reported by/)).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.getByRole("status").textContent).toContain(
      "Couldn't refresh hosts.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(scope.refetch).toHaveBeenCalledOnce();
  });

  it("keeps host-list recovery visible when there is no viewed host", () => {
    scope.error = hostListFailure();
    renderPicker();

    expect(screen.queryByText(/as reported by/)).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.getByRole("status").textContent).toContain(
      "Couldn't refresh hosts.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(scope.refetch).toHaveBeenCalledOnce();
  });

  it("offers no picker when no listed host is selectable", () => {
    scope.hosts = [STUDIO, LAPTOP];
    renderPicker();

    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByText("Pick a host")).toBeNull();
    expect(screen.queryByText(/as reported by/)).toBeNull();
  });

  it("offers no picker while the host list has not answered", () => {
    scope.pending = true;
    renderPicker();

    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByText("Pick a host")).toBeNull();
  });
});

it("marks the local computer when the directory resolves with the picker open", async () => {
  scope.hosts = [STUDIO, LAPTOP].map((host) => ({
    ...host,
    hostPlatform: "darwin-arm64",
  }));
  scope.viewing = STUDIO;
  scope.selectable = new Set(["host-a", "host-b"]);
  render(
    <TeamViewingHostPicker
      open
      onOpenChange={vi.fn()}
      configurationName="Acme"
    />,
  );
  await screen.findByText("Laptop");
  expect(screen.queryByText("This computer")).toBeNull();
  act(() => {
    machine.id = "host-b";
    for (const notify of machine.listeners) notify();
  });
  expect(screen.getByText("This computer")).toBeTruthy();
});
