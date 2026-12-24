import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { HostSwitcher } from "@/components/settings/host-scope/host-switcher";
import type { HostSwitcherAction } from "@/components/settings/host-scope/host-switcher";
import type { HostPickIntent } from "@/components/settings/host-scope/host-option-model";
import { NO_HOST_OPTION_REFUSALS } from "@/components/settings/host-scope/host-option-model";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import { buildHostScopeOptions } from "@/components/settings/host-scope/host-scope-model";
import type {
  HostScopeOption,
  HostScopeSandbox,
} from "@/components/settings/host-scope/host-scope-model";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => null,
}));
// The wake is the sandbox-wake suite's concern; here only that a pick asks.
vi.mock("@/lib/sandboxes/sandbox-wake", () => ({
  wakeSandboxOnPick: vi.fn(),
}));

import { wakeSandboxOnPick } from "@/lib/sandboxes/sandbox-wake";

const onSelect = vi.fn<(hostId: string) => void>();

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function sandboxOption(input: {
  readonly hostId: string;
  readonly name: string;
  readonly sandbox: HostScopeSandbox;
  readonly connectable: boolean;
}): HostScopeOption {
  return hostScopeOptionFixture({
    hostId: input.hostId,
    name: input.name,
    isLocalMachine: false,
    isActive: false,
    connectable: input.connectable,
    kind: "sandbox",
    sandbox: input.sandbox,
  });
}

function listed(
  state: HostScopeSandbox["state"],
  frozen: boolean,
  burst: boolean,
  hostId: string,
): HostScopeSandbox {
  return {
    state,
    registryState: state,
    frozen,
    summary: sandboxSummaryFixture({
      id: `sbx-${hostId}`,
      hostId,
      state: state ?? "awake",
      frozen,
      burst,
    }),
    ownerKind: "unknown",
    teamOwned: false,
  };
}

const PERSONAL = hostScopeOptionFixture({
  hostId: "laptop",
  name: "Laptop",
  isActive: true,
});
const AWAKE = sandboxOption({
  hostId: "sbx-awake",
  name: "Awake box",
  connectable: true,
  sandbox: listed("awake", false, false, "sbx-awake"),
});
const FROZEN = sandboxOption({
  hostId: "sbx-frozen",
  name: "Frozen box",
  connectable: false,
  sandbox: listed("suspended", true, false, "sbx-frozen"),
});
const SUSPENDED = sandboxOption({
  hostId: "sbx-suspended",
  name: "Suspended box",
  connectable: false,
  sandbox: listed("suspended", false, false, "sbx-suspended"),
});
const BURST = sandboxOption({
  hostId: "sbx-burst",
  name: "Task box",
  connectable: true,
  sandbox: listed("awake", false, true, "sbx-burst"),
});
const UNKNOWN_BURST = sandboxOption({
  hostId: "sbx-unknown",
  name: "Unanswered box",
  connectable: true,
  sandbox: {
    state: "awake",
    registryState: "awake",
    frozen: false,
    summary: null,
    ownerKind: "unknown",
    teamOwned: false,
  },
});

const POD_AWAKE = sandboxOption({
  hostId: "pod-awake",
  name: "Automations",
  connectable: true,
  sandbox: {
    state: "awake",
    registryState: "awake",
    frozen: false,
    summary: sandboxSummaryFixture({
      id: "sbx-pod-awake",
      hostId: "pod-awake",
      kind: "automation",
    }),
    ownerKind: "unknown",
    teamOwned: false,
  },
});
const POD_RELEASED = sandboxOption({
  hostId: "pod-released",
  name: "Automations",
  connectable: false,
  sandbox: {
    state: "released",
    registryState: "released",
    frozen: false,
    summary: sandboxSummaryFixture({
      id: "sbx-pod-released",
      hostId: "pod-released",
      state: "released",
      kind: "automation",
    }),
    ownerKind: "unknown",
    teamOwned: false,
  },
});

const PICKER_ACTION: HostSwitcherAction = {
  kind: "manage-hosts",
  onSelect: () => undefined,
};
const HOST_LIST_ACTION: HostSwitcherAction = {
  kind: "add-host",
  onSelect: () => undefined,
};

function renderSwitcher(input: {
  readonly hosts: readonly HostScopeOption[];
  readonly selected: HostScopeOption;
  readonly action: HostSwitcherAction;
  readonly intent: HostPickIntent;
  readonly browseAll?: boolean;
}): void {
  render(
    <HostSwitcher
      refusalByHostId={NO_HOST_OPTION_REFUSALS}
      inertExceptHostId={null}
      hosts={input.hosts}
      selected={input.selected}
      onSelect={onSelect}
      action={input.action}
      surface="field"
      intent={input.intent}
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
  if (input.browseAll !== false && browse !== null) fireEvent.click(browse);
}

function row(hostId: string): HTMLElement {
  return screen.getByTestId(`settings-host-switcher-option-${hostId}`);
}

vi.mock("@/hooks/host/use-refresh-host-directory-on-open", () => ({
  useRefreshHostDirectoryOnOpen: () => undefined,
}));

describe("<HostSwitcher /> sandbox choices", () => {
  it("shows permitted personal and sandbox rows in one flat list, and never an unconfirmed or burst sandbox", () => {
    renderSwitcher({
      hosts: [PERSONAL, AWAKE, BURST, UNKNOWN_BURST],
      selected: PERSONAL,
      action: PICKER_ACTION,
      intent: "bind",
    });

    expect(screen.getByTestId("settings-host-switcher-list")).toBeDefined();
    expect(row("sbx-awake")).toBeDefined();
    expect(row("laptop")).toBeDefined();

    // A burst sandbox is for one agent's task: never offered here. A sandbox
    // whose control-plane row has not answered might be burst, so it fails
    // closed too.
    expect(
      screen.queryByTestId("settings-host-switcher-option-sbx-burst"),
    ).toBeNull();
    expect(
      screen.queryByTestId("settings-host-switcher-option-sbx-unknown"),
    ).toBeNull();
    expect(
      document.querySelector(
        '[data-testid^="settings-host-switcher-agent-sandboxes"]',
      ),
    ).toBeNull();
  });

  it("keeps the burst sandbox a surface is already pointed at", () => {
    renderSwitcher({
      hosts: [PERSONAL, BURST],
      selected: BURST,
      action: PICKER_ACTION,
      intent: "bind",
    });
    expect(row("sbx-burst")).toBeDefined();
  });

  it("keeps burst sandboxes searchable outside the opening shortlist", () => {
    const otherComputers = Array.from({ length: 4 }, (_, index) =>
      hostScopeOptionFixture({
        hostId: `catalog-${index}`,
        name: `Catalog ${index}`,
        isLocalMachine: false,
        isActive: false,
      }),
    );
    renderSwitcher({
      hosts: [PERSONAL, ...otherComputers, AWAKE, BURST],
      selected: PERSONAL,
      action: HOST_LIST_ACTION,
      intent: "view",
      browseAll: false,
    });

    expect(row("laptop")).toBeDefined();
    expect(
      screen.queryByTestId("settings-host-switcher-option-sbx-burst"),
    ).toBeNull();
    const search = screen.getByRole("combobox", { name: "Search hosts" });
    fireEvent.change(search, { target: { value: "Task box" } });

    expect(row("sbx-burst")).toBeDefined();
    expect(row("sbx-burst").textContent).toContain("Task box");
    expect(
      screen.queryByTestId("settings-host-switcher-option-laptop"),
    ).toBeNull();
    expect(
      document.querySelector(
        '[data-testid^="settings-host-switcher-agent-sandboxes"]',
      ),
    ).toBeNull();
  });
});

describe("<HostSwitcher /> sandbox rows", () => {
  it("disables a frozen sandbox where a host must be dialable, and shows its lifecycle and condition", () => {
    renderSwitcher({
      hosts: [PERSONAL, FROZEN],
      selected: PERSONAL,
      action: PICKER_ACTION,
      intent: "bind",
    });
    expect(row("sbx-frozen").getAttribute("aria-disabled")).toBe("true");
    expect(row("sbx-frozen").textContent).toContain("Suspended");
    expect(row("sbx-frozen").textContent).toContain("Out of credits");
  });

  it("speaks the lifecycle word, not 'offline', for a suspended sandbox", () => {
    renderSwitcher({
      hosts: [PERSONAL, SUSPENDED, AWAKE],
      selected: PERSONAL,
      action: PICKER_ACTION,
      intent: "bind",
    });
    expect(row("sbx-suspended").textContent).toContain("Suspended");
    expect(row("sbx-suspended").textContent).not.toContain("offline");
    expect(row("sbx-awake").textContent).toContain("Awake");
    expect(row("sbx-awake").getAttribute("aria-disabled")).not.toBe("true");
  });

  it("still lets a view surface point at a frozen sandbox, so it can be destroyed", () => {
    renderSwitcher({
      hosts: [PERSONAL, FROZEN],
      selected: PERSONAL,
      action: HOST_LIST_ACTION,
      intent: "view",
    });
    expect(row("sbx-frozen").getAttribute("aria-disabled")).not.toBe("true");
    expect(row("sbx-frozen").textContent).toContain("Suspended");
    expect(row("sbx-frozen").textContent).toContain("Out of credits");
  });

  it("names both the lifecycle and frozen condition in the trigger's accessible label", () => {
    renderSwitcher({
      hosts: [FROZEN],
      selected: FROZEN,
      action: PICKER_ACTION,
      intent: "bind",
    });

    expect(
      screen.getByTestId("settings-host-switcher").getAttribute("aria-label"),
    ).toContain("Suspended · Out of credits");
  });

  it("calls a sandbox row a Sandbox to assistive tech", () => {
    renderSwitcher({
      hosts: [PERSONAL, AWAKE],
      selected: PERSONAL,
      action: PICKER_ACTION,
      intent: "bind",
    });
    expect(row("sbx-awake").textContent).toContain("Sandbox");
  });
});

describe("<HostSwitcher /> picking a sleeping sandbox", () => {
  it("offers a suspended sandbox to pin and bind although it cannot be dialed", () => {
    for (const intent of ["pin", "bind"] as const) {
      renderSwitcher({
        hosts: [PERSONAL, SUSPENDED],
        selected: PERSONAL,
        action: PICKER_ACTION,
        intent,
      });
      expect(row("sbx-suspended").getAttribute("aria-disabled")).not.toBe(
        "true",
      );
      cleanup();
    }
  });

  it("wakes the sandbox on a pin or bind pick and hands its id to the surface", () => {
    for (const intent of ["pin", "bind"] as const) {
      vi.clearAllMocks();
      renderSwitcher({
        hosts: [PERSONAL, SUSPENDED],
        selected: PERSONAL,
        action: PICKER_ACTION,
        intent,
      });
      fireEvent.click(row("sbx-suspended"));

      expect(wakeSandboxOnPick).toHaveBeenCalledTimes(1);
      expect(wakeSandboxOnPick).toHaveBeenCalledWith(SUSPENDED, null);
      expect(onSelect).toHaveBeenCalledTimes(1);
      expect(onSelect).toHaveBeenCalledWith("sbx-suspended");
      cleanup();
    }
  });

  it("does not wake on a view pick: looking at a sandbox is not using it", () => {
    renderSwitcher({
      hosts: [PERSONAL, SUSPENDED],
      selected: PERSONAL,
      action: HOST_LIST_ACTION,
      intent: "view",
    });
    fireEvent.click(row("sbx-suspended"));

    expect(onSelect).toHaveBeenCalledWith("sbx-suspended");
    expect(wakeSandboxOnPick).not.toHaveBeenCalled();
  });

  it("keeps a frozen suspended sandbox disabled under pin, and neither wakes nor selects it", () => {
    renderSwitcher({
      hosts: [PERSONAL, FROZEN],
      selected: PERSONAL,
      action: PICKER_ACTION,
      intent: "pin",
    });
    expect(row("sbx-frozen").getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(row("sbx-frozen"));

    expect(wakeSandboxOnPick).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();
  });
});

describe("<HostSwitcher /> the Automations pod", () => {
  it("is never listed in Settings' host list, beside the sandboxes it used to join", () => {
    renderSwitcher({
      hosts: [PERSONAL, AWAKE, POD_AWAKE, POD_RELEASED],
      selected: PERSONAL,
      action: HOST_LIST_ACTION,
      intent: "view",
    });

    expect(row("sbx-awake")).toBeDefined();
    expect(
      screen.queryByTestId("settings-host-switcher-option-pod-awake"),
    ).toBeNull();
    expect(
      screen.queryByTestId("settings-host-switcher-option-pod-released"),
    ).toBeNull();
  });

  it("is never offered by a picker", () => {
    renderSwitcher({
      hosts: [PERSONAL, POD_AWAKE, POD_RELEASED],
      selected: PERSONAL,
      action: PICKER_ACTION,
      intent: "pin",
    });
    expect(
      screen.queryByTestId("settings-host-switcher-option-pod-awake"),
    ).toBeNull();
    expect(
      screen.queryByTestId("settings-host-switcher-option-pod-released"),
    ).toBeNull();
  });
});

/**
 * A sandbox with no host row is listed: the rows come
 * from the real builder, fed a control-plane list whose `failed` sandbox has no
 * directory entry and no registry row (its guest never enrolled), because that
 * join is where the row went missing.
 */
describe("<HostSwitcher /> a sandbox no host row stands for", () => {
  function hostsWithBrokenBox(): readonly HostScopeOption[] {
    const built = buildHostScopeOptions({
      leases: [],
      authorityAttached: false,
      directory: [],
      registry: [],
      localHostId: null,
      activeHostId: null,
      localService: undefined,
      localPlatform: null,
      hasLiveSession: () => false,
      localHostSettingUp: false,
      localHostTerminalRunNote: null,
      sandboxes: [
        sandboxSummaryFixture({
          id: "sbx-broken",
          hostId: "sbx-never-enrolled",
          displayName: "Broken box",
          state: "failed",
          failureCode: "PROVIDER_CREATE_FAILED",
          environmentId: "env_1",
        }),
      ],
      sandboxListFailed: false,
      nowMs: 0,
    });
    return [PERSONAL, ...built];
  }

  it("lists a failed sandbox the registry and directory do not list by name in Browse", () => {
    renderSwitcher({
      hosts: hostsWithBrokenBox(),
      selected: PERSONAL,
      action: HOST_LIST_ACTION,
      intent: "view",
    });

    const brokenRow = row("sbx-never-enrolled");
    expect(brokenRow.textContent).toContain("Broken box");
  });

  it("offers it to no picker", () => {
    renderSwitcher({
      hosts: hostsWithBrokenBox(),
      selected: PERSONAL,
      action: PICKER_ACTION,
      intent: "bind",
    });

    expect(
      screen.queryByTestId("settings-host-switcher-option-sbx-never-enrolled"),
    ).toBeNull();
  });
});

describe("<HostSwitcher /> sandbox names", () => {
  function sleeping(hostId: string, name: string): HostScopeOption {
    return sandboxOption({
      hostId,
      name,
      connectable: false,
      sandbox: listed("suspended", false, false, hostId),
    });
  }

  function wakeCues(hosts: readonly HostScopeOption[]): (string | null)[] {
    renderSwitcher({
      hosts,
      selected: PERSONAL,
      action: PICKER_ACTION,
      intent: "bind",
    });
    const cues = hosts.map(
      (host) =>
        row(host.hostId).querySelector("[data-host-wake]")?.textContent ?? null,
    );
    cleanup();
    return cues;
  }

  it("gives sleeping sandboxes whose names only shorten alike the lone row's wake cue", () => {
    const [lone] = wakeCues([sleeping("sbx-a", "studio.lan")]);

    expect(lone).not.toBeNull();
    expect(
      wakeCues([
        sleeping("sbx-a", "studio.lan"),
        sleeping("sbx-b", "studio.internal"),
      ]),
    ).toEqual([lone, lone]);
    // One name for both: the short id beside it tells them apart.
    expect(
      wakeCues([
        sleeping("sbx-a", "studio.lan"),
        sleeping("sbx-b", "studio.lan"),
      ]),
    ).toEqual([lone, lone]);
  });
});
