import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import {
  installHostConnectionRegistrySource,
  resetHostConnectionRegistryForTest,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@/lib/host";
import type { HostChoice } from "@/components/settings/host-scope/host-choice-model";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import {
  createFakeSandboxBinding,
  type FakeSandboxBinding,
} from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import {
  sandboxHostEntryFixture,
  sandboxHostListItemFixture,
  sandboxSummaryFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";

const state = vi.hoisted(() => ({
  pendingStudio: null as HostClient<HostRpcRegistry> | null,
  binding: null as FakeSandboxBinding | null,
  unresolvableHostIds: [] as readonly string[],
  requesterHostIds: {} as Record<string, string | null>,
  requesterReads: [] as string[],
  listingByHost: {} as Record<
    string,
    {
      isSuccess: boolean;
      isFetching: boolean;
      worktrees: readonly { owners: readonly { epicId: string }[] }[];
    }
  >,
  listingReads: [] as Array<{ hostId: string | null; enabled: boolean }>,
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (
    hostId: string,
  ): HostClient<HostRpcRegistry> | null => {
    state.requesterReads.push(hostId);
    if (hostId === "studio" && state.pendingStudio !== null)
      return state.pendingStudio;
    return state.unresolvableHostIds.includes(hostId)
      ? null
      : clientAddressing(
          Object.hasOwn(state.requesterHostIds, hostId)
            ? (state.requesterHostIds[hostId] ?? null)
            : hostId,
        );
  },
}));
vi.mock("@/hooks/worktree/use-worktree-host-listing", () => ({
  useWorktreeHostListingForClient: (
    client: HostClient<HostRpcRegistry> | null,
    enabled: boolean,
  ) => {
    const hostId = client?.getActiveHostId() ?? null;
    state.listingReads.push({ hostId, enabled });
    return enabled && hostId !== null
      ? (state.listingByHost[hostId] ?? {
          isSuccess: false,
          isFetching: false,
          worktrees: [],
        })
      : { isSuccess: false, isFetching: false, worktrees: [] };
  },
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => state.binding,
}));
vi.mock("@/hooks/auth/use-registered-hosts-query", () => ({
  useRegisteredHostsPollLiveness: () => undefined,
}));

import { SweepHostList } from "@/components/epics/sweep-host-list";

import {
  installSweepRowObserver,
  type IntersectSweepRow,
} from "./sweep-host-row-observer";

let intersect: IntersectSweepRow;

function clientAddressing(hostId: string | null): HostClient<HostRpcRegistry> {
  const client: Pick<HostClient<HostRpcRegistry>, "getActiveHostId"> = {
    getActiveHostId: () => hostId,
  };
  return client as HostClient<HostRpcRegistry>;
}

function sandboxOption(
  hostId: string,
  stateName: "awake" | "suspended",
  connectable: boolean,
  frozen: boolean,
): HostScopeOption {
  return hostScopeOptionFixture({
    hostId,
    name: hostId,
    isLocalMachine: false,
    isActive: false,
    connectable,
    kind: "sandbox",
    item: sandboxHostListItemFixture(hostId, stateName, frozen),
    entry: sandboxHostEntryFixture(hostId, stateName, frozen),
    sandbox: {
      state: stateName,
      registryState: stateName,
      frozen,
      summary: sandboxSummaryFixture({
        hostId,
        burst: false,
        state: stateName,
      }),
      ownerKind: "user",
      teamOwned: false,
    },
  });
}

const LAPTOP = hostScopeOptionFixture({ hostId: "laptop", name: "Laptop" });
const STUDIO = hostScopeOptionFixture({ hostId: "studio", name: "Studio" });
const SLEEPING = sandboxOption("sleeping-sandbox", "suspended", false, false);
const FROZEN = sandboxOption("frozen-sandbox", "suspended", false, true);

function hostRow(host: HostScopeOption, isDefault: boolean) {
  return { host, isDefault };
}

function renderList(
  hosts: readonly HostScopeOption[],
  currentHostCount: number | null,
) {
  const onPick = vi.fn<(choice: HostChoice) => void>();
  render(
    <SweepHostList
      rows={hosts.map((host) => hostRow(host, host.hostId === "laptop"))}
      selectedEpicIds={new Set(["epic-1"])}
      currentHostCount={currentHostCount}
      disabled={false}
      isLoading={false}
      listsFailed={false}
      onRetryLists={() => undefined}
      onPick={onPick}
      onDismiss={() => undefined}
    />,
  );
  return onPick;
}

function option(hostId: string): HTMLElement {
  return screen.getByTestId(`settings-host-switcher-option-${hostId}`);
}

beforeEach(() => {
  state.binding = null;
  state.unresolvableHostIds = [];
  state.requesterHostIds = {};
  state.requesterReads = [];
  state.listingByHost = {};
  state.listingReads = [];
  intersect = installSweepRowObserver();
});

afterEach(() => {
  cleanup();
  resetHostConnectionRegistryForTest();
  state.pendingStudio = null;
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("Sweep host list", () => {
  it("keeps shortlist rows as options with their own detail, consequence, and checked destination", () => {
    const onPick = renderList([LAPTOP, SLEEPING], 2);
    const laptop = screen.getByRole("option", { name: /Laptop/ });
    expect(laptop.getAttribute("aria-selected")).toBe("true");
    expect(within(laptop).getByText("Laptop")).toBeTruthy();
    expect(within(laptop).getByTestId("sweep-host-count").textContent).toBe(
      "2 worktrees",
    );
    fireEvent.click(screen.getByRole("button", { name: "Browse all hosts" }));
    expect(screen.getAllByRole("option").map((row) => row.textContent)).toEqual(
      expect.arrayContaining([expect.stringContaining("Wakes on switch")]),
    );
    expect(
      within(option("sleeping-sandbox")).getByText(/Wakes on switch/),
    ).toBeDefined();

    fireEvent.click(option("sleeping-sandbox"));
    expect(onPick).toHaveBeenCalledTimes(1);
    const [[picked]] = onPick.mock.calls;
    expect(picked).toMatchObject({
      hostId: "sleeping-sandbox",
      immediate: true,
    });
    expect(picked.consequence).toEqual(
      expect.stringContaining("Wakes on switch"),
    );
  });

  it("reuses the open census and mounts other counts only while the row is visible", () => {
    state.listingByHost = {
      laptop: {
        isSuccess: true,
        isFetching: false,
        worktrees: [
          { owners: [{ epicId: "epic-1" }] },
          { owners: [{ epicId: "other" }] },
        ],
      },
      studio: {
        isSuccess: true,
        isFetching: false,
        worktrees: [
          { owners: [{ epicId: "epic-1" }] },
          { owners: [{ epicId: "epic-1" }] },
          { owners: [{ epicId: "epic-1" }] },
        ],
      },
    };
    renderList([LAPTOP, STUDIO], 2);
    expect(state.listingReads.some((read) => read.enabled)).toBe(false);
    expect(
      within(option("laptop")).getByTestId("sweep-host-count").textContent,
    ).toBe("2 worktrees");

    intersect(option("studio"), false, 1);
    expect(state.listingReads.some((read) => read.enabled)).toBe(false);
    intersect(option("studio"), true, 0.0005);
    expect(state.listingReads.some((read) => read.enabled)).toBe(false);
    intersect(option("studio"), true, 0.001);

    expect(state.listingReads.filter((read) => read.enabled)).toEqual([
      { hostId: "studio", enabled: true },
    ]);
    expect(
      within(option("studio")).getByTestId("sweep-host-count").textContent,
    ).toBe("3 worktrees");

    intersect(option("studio"), true, 0);
    expect(
      within(option("studio")).queryByTestId("sweep-host-count"),
    ).toBeNull();
  });

  it("offers a visible computer when its requester acquires a directory row", () => {
    const listeners = new Set<() => void>();
    installHostConnectionRegistrySource({
      directory: {
        findById: () => null,
        onDirectoryChanged: (listener) => {
          listeners.add(listener);
          return { dispose: () => listeners.delete(listener) };
        },
      },
      leases: null,
    });
    state.pendingStudio = clientAddressing(null);
    const active = vi.spyOn(state.pendingStudio, "getActiveHostId");
    const onPick = renderList([LAPTOP, STUDIO], null);
    const studio = option("studio");
    intersect(studio, true, 1);
    expect(studio.getAttribute("aria-disabled")).toBe("true");
    act(() => {
      active.mockReturnValue("studio");
      for (const listener of listeners) listener();
    });
    expect(studio.getAttribute("aria-disabled")).toBe("false");
    fireEvent.click(studio);
    expect(onPick).toHaveBeenCalledWith(
      expect.objectContaining({ hostId: "studio" }),
    );
  });

  it("drops a refusal on exit and counts a recovered host when it returns", () => {
    state.unresolvableHostIds = ["studio"];
    const onPick = renderList([LAPTOP, STUDIO], null);
    const studio = option("studio");
    intersect(studio, true, 1);
    expect(studio.getAttribute("aria-disabled")).toBe("true");
    expect(studio.textContent).toContain("Unavailable for Sweep");

    state.requesterReads = [];
    intersect(studio, false, 0);
    expect(studio.getAttribute("aria-disabled")).toBe("false");
    expect(studio.textContent).not.toContain("Unavailable for Sweep");
    expect(state.requesterReads).toEqual([]);
    expect(state.listingReads).toEqual([]);

    state.unresolvableHostIds = [];
    state.listingByHost.studio = {
      isSuccess: true,
      isFetching: false,
      worktrees: [{ owners: [{ epicId: "epic-1" }] }],
    };
    intersect(studio, true, 1);
    expect(within(studio).getByTestId("sweep-host-count").textContent).toBe(
      "1 worktree",
    );
    fireEvent.click(studio);
    expect(onPick).toHaveBeenCalledWith(
      expect.objectContaining({ hostId: "studio" }),
    );
  });

  it("does not read counts for sleeping, non-dialable, refused, or undisplayed hosts", () => {
    state.unresolvableHostIds = ["no-requester"];
    state.requesterHostIds = { "null-proxy": null, "wrong-proxy": "studio" };
    state.listingByHost = {
      "sleeping-sandbox": {
        isSuccess: true,
        isFetching: false,
        worktrees: [{ owners: [{ epicId: "epic-1" }] }],
      },
      "offline-box": {
        isSuccess: true,
        isFetching: false,
        worktrees: [{ owners: [{ epicId: "epic-1" }] }],
      },
      "no-requester": {
        isSuccess: true,
        isFetching: false,
        worktrees: [{ owners: [{ epicId: "epic-1" }] }],
      },
    };
    const offline = hostScopeOptionFixture({
      hostId: "offline-box",
      name: "Offline box",
      isLocalMachine: false,
      isActive: false,
      connectable: false,
      health: {
        state: "offline",
        label: "Offline",
        detail: null,
        tone: "idle",
      },
    });
    renderList(
      [
        LAPTOP,
        STUDIO,
        SLEEPING,
        offline,
        hostScopeOptionFixture({
          hostId: "no-requester",
          name: "No requester",
        }),
        hostScopeOptionFixture({ hostId: "null-proxy", name: "Null proxy" }),
        hostScopeOptionFixture({ hostId: "wrong-proxy", name: "Wrong proxy" }),
        ...Array.from({ length: 5 }, (_, index) =>
          hostScopeOptionFixture({
            hostId: `extra-${index}`,
            name: `Extra ${index}`,
          }),
        ),
      ],
      null,
    );
    fireEvent.click(screen.getByRole("button", { name: "Browse all hosts" }));
    for (const hostId of [
      "studio",
      "sleeping-sandbox",
      "offline-box",
      "no-requester",
      "null-proxy",
      "wrong-proxy",
    ]) {
      intersect(option(hostId), true, 1);
    }
    expect(state.listingReads.filter((read) => read.enabled)).toEqual([
      { hostId: "studio", enabled: true },
    ]);
    expect(
      within(option("sleeping-sandbox")).getByText(/Wakes on switch/),
    ).toBeDefined();
    expect(option("offline-box").getAttribute("aria-disabled")).toBe("true");
    expect(option("no-requester").textContent).toContain(
      "Unavailable for Sweep",
    );
    expect(option("null-proxy").textContent).toContain("Unavailable for Sweep");
    expect(option("wrong-proxy").textContent).toContain(
      "Unavailable for Sweep",
    );
  });

  it("keeps a large inventory searchable and browsable without reading hidden rows", () => {
    const fleet = [
      LAPTOP,
      STUDIO,
      ...Array.from({ length: 36 }, (_, index) =>
        hostScopeOptionFixture({
          hostId: `computer-${index}`,
          name: `Computer ${index}`,
        }),
      ),
    ];
    renderList(fleet, null);
    expect(screen.getAllByRole("option")).toHaveLength(4);
    expect(
      screen.getByRole("button", { name: "Browse all hosts" }),
    ).toBeDefined();
    expect(state.listingReads.some((read) => read.enabled)).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Browse all hosts" }));
    expect(screen.getAllByRole("option")).toHaveLength(fleet.length);
    const input = screen.getByPlaceholderText("Search computers and sandboxes");
    fireEvent.change(input, { target: { value: "Computer 35" } });
    expect(screen.getAllByRole("option")).toHaveLength(1);
    expect(screen.getByRole("option", { name: /Computer 35/ })).toBeDefined();
    expect(state.listingReads.some((read) => read.enabled)).toBe(false);
  });

  it("leaves frozen choices disabled with their reason", () => {
    const onPick = renderList([LAPTOP, FROZEN], null);
    fireEvent.click(screen.getByRole("button", { name: "Browse all hosts" }));
    const frozen = option("frozen-sandbox");
    expect(frozen.getAttribute("aria-disabled")).toBe("true");
    expect(frozen.textContent).toMatch(/suspended/i);
    fireEvent.click(frozen);
    expect(onPick).not.toHaveBeenCalled();
    expect(state.listingReads.some((read) => read.enabled)).toBe(false);
  });

  it("keeps the refresh button available when the host list is empty", () => {
    const binding = createFakeSandboxBinding();
    state.binding = binding;
    const queryClient = new QueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <SweepHostList
          rows={[]}
          selectedEpicIds={new Set(["epic-1"])}
          currentHostCount={null}
          disabled={false}
          isLoading={false}
          listsFailed={false}
          onRetryLists={() => undefined}
          onPick={() => undefined}
          onDismiss={() => undefined}
        />
      </QueryClientProvider>,
    );

    expect(screen.getByTestId("sweep-host-empty").textContent).toBe(
      "No hosts to sweep on.",
    );
    const refresh = screen.getByRole("button", { name: "Refresh hosts" });
    fireEvent.click(refresh);
    expect(binding.directory.refresh).toHaveBeenCalledTimes(1);
  });
});
