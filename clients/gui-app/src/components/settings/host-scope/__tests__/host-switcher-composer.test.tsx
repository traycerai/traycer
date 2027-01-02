import { BOOKED_MAC_ROW } from "@traycer/protocol/host/__tests__/__fixtures__/sandbox-booking";
import { renderWithQueryClient as render } from "@/components/composer/__tests__/composer-query-wrapper";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  screen,
  type RenderResult,
} from "@testing-library/react";
import type { ReactElement } from "react";
import type { HostOwnerPrincipal } from "@traycer/protocol/host/host-status";
import { HostSwitcher } from "@/components/settings/host-scope/host-switcher";
import type { HostSwitcherComposerMode } from "@/components/settings/host-scope/host-switcher";
import { hostSwitcherChoices } from "@/components/settings/host-scope/host-switcher-choices";
import { NO_HOST_OPTION_REFUSALS } from "@/components/settings/host-scope/host-option-model";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import type {
  HostScopeOption,
  HostScopeSandbox,
} from "@/components/settings/host-scope/host-scope-model";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => null,
}));
vi.mock("@/lib/sandboxes/sandbox-wake", () => ({
  wakeSandboxOnPick: vi.fn(),
}));

import { wakeSandboxOnPick } from "@/lib/sandboxes/sandbox-wake";

const getSandboxBookings = vi.fn((_environmentId: string) =>
  Promise.resolve({
    kind: "ok",
    bookings: [
      {
        ...BOOKED_MAC_ROW.booking,
        paidUntil: new Date(2027, 0, 3, 18, 5).getTime(),
      },
    ],
  }),
);
const auth = { getSandboxBookings };
vi.mock("@/hooks/sandbox-setup/use-sandbox-setup-reads", () => ({
  useSandboxSetupIdentity: () => ({ userId: VIEWER, auth }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-list-query", async (original) => ({
  ...(await original<
    typeof import("@/hooks/sandboxes/use-sandbox-list-query")
  >()),
  useSandboxList: () => ({
    isSuccess: true,
    data: { sandboxes: [] },
    dataUpdatedAt: 1,
  }),
}));
const VIEWER = "user-me";
const TEAM_A: HostOwnerPrincipal = {
  kind: "team",
  id: "team-a",
  name: "Alpha",
};
const calls: string[] = [];
const onSelect = vi.fn<(hostId: string) => boolean | void>((hostId) => {
  calls.push(`select:${hostId}`);
  return true;
});
const onPickHost = vi.fn<(host: HostScopeOption) => boolean | void>((host) => {
  calls.push(`pick:${host.hostId}`);
  return true;
});
const onPickNew = vi.fn<(configurationKey: string) => boolean | void>();
const onOpenShape = vi.fn<(configurationKey: string) => void>();
const onManage = vi.fn<() => void>();
const onAccepted = vi.fn<(hostId: string) => void>();

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  calls.length = 0;
});

function sandboxHost(
  hostId: string,
  state: "awake" | "suspended",
  overrides: Partial<HostScopeSandbox>,
): HostScopeOption {
  return hostScopeOptionFixture({
    hostId,
    name: hostId,
    isLocalMachine: false,
    isActive: false,
    connectable: state === "awake",
    kind: "sandbox",
    sandbox: {
      state,
      registryState: state,
      frozen: false,
      summary: sandboxSummaryFixture({
        id: `sandbox-${hostId}`,
        hostId,
        state,
        createdBy: { userId: VIEWER, displayName: "Me" },
      }),
      ownerKind: "team",
      teamOwned: true,
      ...overrides,
    },
  });
}

const LAPTOP = hostScopeOptionFixture({
  hostId: "laptop",
  name: "Laptop",
  isActive: true,
});
const SUSPENDED = sandboxHost("sbx-suspended", "suspended", {});
const AWAKE = sandboxHost("sbx-awake", "awake", {});
const OTHER = hostScopeOptionFixture({
  hostId: "team-machine",
  name: "Team machine",
  isActive: false,
  item: {
    hostId: "team-machine",
    displayName: "Team machine",
    platform: "linux-x64",
    kind: "machine",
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
    owner: TEAM_A,
  },
});

function composerMode(
  overrides: Partial<HostSwitcherComposerMode>,
): HostSwitcherComposerMode {
  return {
    showConnectComputer: false,
    inThisTask: null,
    subLinesFor: () => [],
    tagFor: () => null,
    newRows: [
      {
        configurationKey: "personal",
        label: "New Personal sandbox",
        subLine: "2 vCPU · 4 GB · $0.12/h · uses your credits",
        payer: "Uses your credits",
        terms: [
          ["Size", "2 vCPU · 4 GB RAM"],
          ["Paid from", "Your credits"],
        ],
        configuration: { kind: "personal" },
        disabled: false,
      },
      {
        configurationKey: "team-acme",
        label: "New Acme sandbox",
        subLine: "4 vCPU · 8 GB · $0.24/h · uses your Acme credits",
        payer: "Uses your Acme credits",
        terms: [
          ["Size", "2 vCPU · 4 GB RAM"],
          ["Paid from", "Your credits"],
        ],
        configuration: { kind: "team", teamName: "Acme" },
        disabled: false,
      },
    ],
    rememberedConfigurationKey: null,
    stagedConfigurationKey: null,
    stagedLabel: null,
    stagedBusy: false,
    onPickHost,
    onPickNew,
    onOpenShape,
    onManage,
    ...overrides,
  };
}

function picker(props: {
  readonly hosts: readonly HostScopeOption[];
  readonly composer: HostSwitcherComposerMode;
  readonly selected?: HostScopeOption;
  readonly onSelect?: (hostId: string) => boolean | void;
  readonly readHostAtDispatch?: (hostId: string) => HostScopeOption | null;
  readonly refusalByHostId?: ReadonlyMap<string, string>;
}): ReactElement {
  return (
    <HostSwitcher
      refusalByHostId={props.refusalByHostId ?? NO_HOST_OPTION_REFUSALS}
      inertExceptHostId={null}
      hosts={props.hosts}
      selected={props.selected ?? LAPTOP}
      onSelect={props.onSelect ?? onSelect}
      readHostAtDispatch={props.readHostAtDispatch}
      onAccepted={onAccepted}
      action={null}
      surface="field"
      intent="pin"
      consequence={null}
      disabled={false}
      isLoading={false}
      listsFailed={false}
      accountHasHost={false}
      onRetryLists={() => undefined}
      updateViewForHost={null}
      environmentLabelForHost={null}
      composer={props.composer}
    />
  );
}

function open(props: {
  readonly hosts: readonly HostScopeOption[];
  readonly composer: HostSwitcherComposerMode;
  readonly selected?: HostScopeOption;
  readonly onSelect?: (hostId: string) => boolean | void;
  readonly readHostAtDispatch?: (hostId: string) => HostScopeOption | null;
  readonly refusalByHostId?: ReadonlyMap<string, string>;
}): RenderResult {
  const view = render(picker(props));
  fireEvent.click(screen.getByTestId("settings-host-switcher"));
  return view;
}

function row(hostId: string): HTMLElement {
  return screen.getByTestId(`settings-host-switcher-option-${hostId}`);
}

function searchFor(term: string): void {
  fireEvent.change(
    screen.getByPlaceholderText("Search computers and sandboxes"),
    {
      target: { value: term },
    },
  );
}

function pricedSandbox(awakeMc: number): HostScopeOption {
  const sandbox = SUSPENDED.sandbox;
  if (sandbox === null || sandbox.summary === null) {
    throw new Error("fixture has no sandbox summary");
  }
  return {
    ...SUSPENDED,
    sandbox: {
      ...sandbox,
      summary: {
        ...sandbox.summary,
        priceMcPerHour: { awakeMc, suspendedMc: 4, stoppedMc: 2 },
      },
    },
  };
}

describe("<HostSwitcher /> composer destination", () => {
  it.each(["awake", "stopped"] as const)(
    "shows the booked Mac on the %s composer chip without waking it",
    async (state) => {
      const { booking: _booking, ...row } = BOOKED_MAC_ROW;
      const mac = {
        ...row,
        displayName: "ios-app",
        state,
      };
      const host = sandboxHost(mac.hostId, "awake", {
        summary: mac,
        state,
        registryState: state,
      });
      const staged = state === "stopped";
      const composer = composerMode(
        staged ? { stagedHostId: host.hostId, stagedLabel: "Stopped" } : {},
      );
      render(
        picker({
          hosts: [LAPTOP, host],
          selected: staged ? LAPTOP : host,
          composer,
        }),
      );
      const label = "ios-app · macOS · M6 · booked until 3 Jan, 18:05";
      expect(
        (await screen.findByRole("button", { name: "Host: " + label }))
          .textContent,
      ).toContain(label);
      expect(getSandboxBookings).toHaveBeenCalledWith(mac.environmentId);
      expect(wakeSandboxOnPick).not.toHaveBeenCalled();
    },
  );

  it("shows the staged suspended sandbox as the only checked destination, without waking it", () => {
    const staged = composerMode({
      stagedHostId: SUSPENDED.hostId,
      stagedLabel: "Suspended sandbox",
    });
    open({ hosts: [LAPTOP, SUSPENDED], composer: staged });

    expect(
      screen.getByRole("button", { name: "Host: Suspended sandbox" }),
    ).toBeDefined();
    expect(row(SUSPENDED.hostId).getAttribute("data-checked")).toBe("true");
    expect(row("laptop").getAttribute("data-checked")).toBeNull();
    expect(wakeSandboxOnPick).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("stages one suspended sandbox through composer then surface, without a wake", () => {
    open({ hosts: [LAPTOP, SUSPENDED], composer: composerMode({}) });
    searchFor("suspended");
    fireEvent.click(row(SUSPENDED.hostId));

    expect(calls).toEqual(["pick:sbx-suspended", "select:sbx-suspended"]);
    expect(wakeSandboxOnPick).not.toHaveBeenCalled();
    expect(onAccepted).toHaveBeenCalledTimes(1);
    expect(onAccepted).toHaveBeenCalledWith(SUSPENDED.hostId);
  });

  it("keeps a changed stage checked by host identity even when the serving selection differs", () => {
    const staged = composerMode({
      stagedHostId: AWAKE.hostId,
      stagedLabel: "Awake box",
    });
    open({ hosts: [LAPTOP, AWAKE, SUSPENDED], composer: staged });

    expect(row(AWAKE.hostId).getAttribute("data-checked")).toBe("true");
    expect(row("laptop").getAttribute("data-checked")).toBeNull();
  });

  it("reports a withdrawn staged host and never checks a replacement", () => {
    const staged = composerMode({
      stagedHostId: "withdrawn-sandbox",
      stagedLabel: "Old sandbox",
    });
    open({ hosts: [LAPTOP, AWAKE], composer: staged });

    expect(
      screen.getByText(
        "Staged sandbox unavailable. Choose another destination.",
      ),
    ).toBeDefined();
    expect(row("laptop").getAttribute("data-checked")).toBeNull();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("keeps a refused host stage open and stops before the surface callback", () => {
    const refused = composerMode({ onPickHost: vi.fn(() => false) });
    open({ hosts: [LAPTOP, OTHER], composer: refused });
    fireEvent.click(row(OTHER.hostId));

    expect(refused.onPickHost).toHaveBeenCalledWith(OTHER);
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.getByTestId("settings-host-switcher-list")).toBeDefined();
    expect(wakeSandboxOnPick).not.toHaveBeenCalled();
  });

  it("disables an unknown-payer sandbox with its reason before staging or selecting", () => {
    const sandbox = SUSPENDED.sandbox;
    if (sandbox === null) throw new Error("fixture is not a sandbox");
    const unknownPayer: HostScopeOption = {
      ...SUSPENDED,
      sandbox: { ...sandbox, ownerKind: "unknown", teamOwned: false },
    };
    open({
      hosts: [LAPTOP, unknownPayer],
      composer: composerMode({ pickMode: "transfer" }),
      refusalByHostId: new Map([[unknownPayer.hostId, "Payer unknown"]]),
    });
    const browse = screen.queryByRole("button", { name: /Browse all hosts/ });
    if (browse !== null) fireEvent.click(browse);
    const option = row(unknownPayer.hostId);

    expect(option.getAttribute("aria-disabled")).toBe("true");
    expect(option.textContent).toContain("Payer unknown");
    fireEvent.click(option);
    expect(onPickHost).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();
    expect(wakeSandboxOnPick).not.toHaveBeenCalled();
  });

  it.each(["frozen", "removed", "price changed"] as const)(
    "rejects a %s host at dispatch without a React rerender, then accepts a fresh deliberate pick",
    (change) => {
      const offered = pricedSandbox(120);
      let current: HostScopeOption | null = offered;
      const readHostAtDispatch = vi.fn(() => current);
      const onSelect = vi.fn(() => true);
      open({
        hosts: [LAPTOP, offered],
        selected: offered,
        composer: composerMode({}),
        onSelect,
        readHostAtDispatch,
      });
      const option = row(offered.hostId);
      fireEvent.pointerDown(option);
      if (change === "frozen") {
        const sandbox = offered.sandbox;
        if (sandbox === null) throw new Error("fixture is not a sandbox");
        current = { ...offered, sandbox: { ...sandbox, frozen: true } };
      } else if (change === "removed") {
        current = null;
      } else {
        current = pricedSandbox(240);
      }
      fireEvent.click(option);

      expect(readHostAtDispatch).toHaveBeenCalledWith(offered.hostId);
      expect(onPickHost).not.toHaveBeenCalled();
      expect(onSelect).not.toHaveBeenCalled();
      expect(onAccepted).not.toHaveBeenCalled();
      expect(wakeSandboxOnPick).not.toHaveBeenCalled();
      expect(screen.getByTestId("settings-host-switcher-list")).toBeDefined();

      current = offered;
      fireEvent.pointerDown(row(offered.hostId));
      fireEvent.click(row(offered.hostId));

      expect(onPickHost).toHaveBeenCalledTimes(1);
      expect(onPickHost).toHaveBeenCalledWith(offered);
      expect(onSelect).toHaveBeenCalledTimes(1);
      expect(onSelect).toHaveBeenCalledWith(offered.hostId);
      expect(onAccepted).toHaveBeenCalledTimes(1);
      expect(onAccepted).toHaveBeenCalledWith(offered.hostId);
    },
  );

  it("lists an agent-created sandbox after every other host when browsing", () => {
    const agent = sandboxHost("aaa-agent", "awake", {
      summary: sandboxSummaryFixture({
        id: "sandbox-aaa-agent",
        hostId: "aaa-agent",
        burst: true,
      }),
    });
    const own = sandboxHost("zzz-box", "awake", {});
    open({ hosts: [agent, own, LAPTOP], composer: composerMode({}) });
    fireEvent.click(screen.getByRole("button", { name: /Browse all hosts/ }));

    expect(
      screen
        .getAllByTestId(/^settings-host-switcher-option-/)
        .map((element) => element.getAttribute("data-testid")),
    ).toEqual(
      ["laptop", "zzz-box", "aaa-agent"].map(
        (hostId) => `settings-host-switcher-option-${hostId}`,
      ),
    );
  });

  it("keeps the task's permitted host available once in the same searchable list", () => {
    open({
      hosts: [LAPTOP, AWAKE],
      composer: composerMode({ inThisTask: [AWAKE, AWAKE] }),
    });
    searchFor("awake");

    expect(
      screen.getAllByTestId(`settings-host-switcher-option-${AWAKE.hostId}`),
    ).toHaveLength(1);
    fireEvent.click(row(AWAKE.hostId));
    expect(calls).toEqual(["pick:sbx-awake", "select:sbx-awake"]);
  });
});

describe("<HostSwitcher /> task owner", () => {
  it("lists no host the task may not use, in the task or elsewhere, but keeps the one in use", () => {
    open({
      hosts: [LAPTOP, AWAKE, SUSPENDED],
      selected: AWAKE,
      composer: composerMode({
        inThisTask: [AWAKE, SUSPENDED],
        offersHost: (host) => host.hostId === LAPTOP.hostId,
      }),
    });

    expect(row(LAPTOP.hostId)).toBeTruthy();
    expect(row(AWAKE.hostId)).toBeTruthy();
    expect(
      screen.queryByTestId(`settings-host-switcher-option-${SUSPENDED.hostId}`),
    ).toBeNull();
  });
});

describe("<HostSwitcher /> New sandbox action", () => {
  it("keeps New and its configuration selector outside filtered host results", () => {
    open({ hosts: [LAPTOP], composer: composerMode({}) });
    searchFor("no matching host");

    expect(screen.getByText("No hosts match.")).toBeDefined();
    expect(screen.getByLabelText("Sandbox configuration")).toBeDefined();
    expect(
      screen.getByTestId("host-switcher-new-sandbox-personal"),
    ).toBeDefined();
    expect(
      screen.queryByTestId("host-switcher-new-sandbox-team-acme"),
    ).toBeNull();
    expect(screen.getByTestId("host-switcher-manage-sandboxes")).toBeDefined();
    expect(onPickNew).not.toHaveBeenCalled();
  });

  it("keeps Personal as the initially selected new sandbox", () => {
    open({ hosts: [LAPTOP], composer: composerMode({}) });

    expect(
      screen.getByLabelText("Sandbox configuration").textContent,
    ).toContain("Personal");
  });

  it("stages the chosen New configuration and checks only its row", () => {
    const staged = composerMode({
      stagedConfigurationKey: "team-acme",
      stagedLabel: "New Acme sandbox",
    });
    open({ hosts: [LAPTOP], composer: staged });

    const acme = screen.getByTestId("host-switcher-new-sandbox-team-acme");
    expect(acme.getAttribute("data-checked")).toBe("true");
    expect(
      screen.queryByTestId("host-switcher-new-sandbox-personal"),
    ).toBeNull();
    expect(row(LAPTOP.hostId).getAttribute("data-checked")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Host: New Acme sandbox" }),
    ).toBeDefined();
  });

  it("keeps the picker open when the New configuration could not be staged", () => {
    const staged = composerMode({ onPickNew: vi.fn(() => false) });
    open({ hosts: [LAPTOP], composer: staged });
    fireEvent.click(screen.getByTestId("host-switcher-new-sandbox-personal"));

    expect(staged.onPickNew).toHaveBeenCalledWith("personal");
    expect(screen.getByTestId("settings-host-switcher-list")).toBeDefined();
  });

  it("opens shape management without staging a configuration", () => {
    open({ hosts: [LAPTOP], composer: composerMode({}) });
    fireEvent.click(
      screen.getByRole("button", { name: "Shape of New Personal sandbox" }),
    );

    expect(onOpenShape).toHaveBeenCalledWith("personal");
    expect(onPickNew).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("does not dispatch a shape press to a fallback configuration after its offer disappears", () => {
    const defaults = composerMode({});
    const personal = defaults.newRows[0];
    const team = defaults.newRows[1];
    const offered = composerMode({
      newRows: [
        { ...personal, configurationKey: "shape-a", label: "Shape A" },
        { ...team, configurationKey: "shape-b", label: "Shape B" },
      ],
    });
    const view = open({ hosts: [LAPTOP], composer: offered });
    const shapeA = screen.getByRole("button", { name: "Shape of Shape A" });
    fireEvent.pointerDown(shapeA, { pointerId: 1 });

    view.rerender(
      picker({
        hosts: [LAPTOP],
        composer: composerMode({
          newRows: [{ ...team, configurationKey: "shape-b", label: "Shape B" }],
        }),
      }),
    );
    const shapeB = screen.getByRole("button", { name: "Shape of Shape B" });
    expect(shapeB).not.toBe(shapeA);
    expect(shapeA.isConnected).toBe(false);
    fireEvent.click(shapeA, { detail: 1 });
    expect(onOpenShape).not.toHaveBeenCalled();
    expect(onPickNew).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();

    fireEvent.click(shapeB);
    expect(onOpenShape).toHaveBeenCalledWith("shape-b");
    expect(onPickNew).not.toHaveBeenCalled();
  });

  it("keeps the staged shape control disabled while a sandbox is being created", () => {
    const staged = composerMode({
      stagedConfigurationKey: "personal",
      stagedLabel: "New Personal sandbox",
      stagedBusy: true,
    });
    render(picker({ hosts: [LAPTOP], composer: staged }));

    expect(screen.getByTestId("host-switcher-staged-busy")).toBeDefined();
    expect(
      screen.getByTestId("host-switcher-staged-gear").getAttribute("disabled"),
    ).not.toBeNull();
  });
});

describe("hostSwitcherChoices in a composer", () => {
  it("offers a team sandbox a teammate started, and a burst sandbox last", () => {
    const teammate = sandboxHost("sbx-teammate", "awake", {
      summary: sandboxSummaryFixture({
        id: "sandbox-sbx-teammate",
        hostId: "sbx-teammate",
        createdBy: { userId: "user-ada", displayName: "Ada" },
        keptBy: null,
      }),
    });
    const burst = sandboxHost("sbx-burst", "awake", {
      summary: sandboxSummaryFixture({
        id: "sandbox-sbx-burst",
        hostId: "sbx-burst",
        burst: true,
      }),
    });

    const { byId } = hostSwitcherChoices(
      {
        hosts: [burst, LAPTOP, teammate],
        composer: composerMode({}),
        action: null,
        intent: "pin",
        refusalByHostId: NO_HOST_OPTION_REFUSALS,
        inertExceptHostId: null,
        disabled: false,
      },
      null,
    );

    expect([...byId.keys()]).toEqual(["laptop", "sbx-teammate", "sbx-burst"]);
  });
});
