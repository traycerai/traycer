import { chooseAcme } from "@/hooks/sandboxes/__tests__/sandbox-payer-fixture";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type {
  HostListItem,
  HostSandboxState,
} from "@traycer/protocol/host/host-status";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import {
  hostChoiceConsequence,
  type HostChoiceMode,
} from "@/components/settings/host-scope/host-choice-consequence";
import {
  hostChoice,
  type HostChoice,
} from "@/components/settings/host-scope/host-choice-model";
import { HostChoiceInfoContent } from "@/components/settings/host-scope/host-choice-info-content";
import type { HostRowSurfaceState } from "@/components/settings/host-scope/host-option-model";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import type {
  HostScopeOption,
  HostScopeSandbox,
} from "@/components/settings/host-scope/host-scope-model";
import {
  sandboxHostListItemFixture,
  sandboxSummaryFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";

type ChoiceFlags = Parameters<typeof hostChoice>[1];

const BASE_FLAGS: ChoiceFlags = {
  inTask: false,
  disabled: false,
  immediate: false,
  consequence: null,
};

const OFFLINE_HEALTH = {
  state: "offline",
  label: "Offline",
  detail: null,
  tone: "idle",
} as const;

function sandboxHost(input: {
  readonly hostId: string;
  readonly name: string;
  readonly state: HostSandboxState;
  readonly lifecycleFromRegistry?: boolean;
  readonly ownerKind: HostScopeSandbox["ownerKind"];
  readonly owner?: NonNullable<HostListItem["owner"]>;
  readonly summary?: Partial<SandboxSummary>;
}): HostScopeOption {
  const item = sandboxHostListItemFixture(input.hostId, input.state, false);
  const summary = sandboxSummaryFixture({
    ...input.summary,
    id: `summary-${input.hostId}`,
    hostId: input.hostId,
    displayName: input.name,
    state: input.state,
  });
  return hostScopeOptionFixture({
    hostId: input.hostId,
    name: input.name,
    isLocalMachine: false,
    connectable: true,
    kind: "sandbox",
    item: input.owner === undefined ? item : { ...item, owner: input.owner },
    sandbox: {
      state: input.state,
      registryState: input.state,
      ...(input.lifecycleFromRegistry ? { lifecycleFromRegistry: true } : {}),
      frozen: false,
      summary,
      ownerKind: input.ownerKind,
      teamOwned: input.ownerKind === "team",
    },
  });
}

function choiceFor(
  host: HostScopeOption,
  mode: HostChoiceMode,
  stageWakeHint: string | null,
  surfaceState: HostRowSurfaceState | null,
): HostChoice {
  const flags: ChoiceFlags = {
    ...BASE_FLAGS,
    immediate: mode === "wake" || mode === "transfer",
    consequence: hostChoiceConsequence(host, mode),
    mode,
    stageWakeHint,
    ...(surfaceState === null ? {} : { surfaceState }),
  };
  return hostChoice(host, flags);
}

interface InfoDisplayOptions {
  readonly extra: string | null;
  readonly stageWakeHint: string | null;
  readonly surfaceState: HostRowSurfaceState | null;
}

function renderInfo(
  host: HostScopeOption,
  mode: HostChoiceMode,
  options: InfoDisplayOptions,
): void {
  render(
    <HostChoiceInfoContent
      choice={choiceFor(
        host,
        mode,
        options.stageWakeHint,
        options.surfaceState,
      )}
      extra={options.extra}
    />,
  );
}

function factValue(label: string): string | null {
  const term = screen.getByText(label, { exact: true });
  return term.nextElementSibling?.textContent ?? null;
}

afterEach(cleanup);

describe("HostChoiceInfoContent", () => {
  it.each([
    { lifecycleFromRegistry: false, status: "Waiting for room" },
    { lifecycleFromRegistry: true, status: "Resuming" },
  ])(
    "shows $status according to the source of the sandbox lifecycle",
    ({ lifecycleFromRegistry, status }) => {
      const host = sandboxHost({
        hostId: "waiting-sandbox",
        name: "Waiting box",
        state: "resuming",
        ownerKind: "user",
        lifecycleFromRegistry,
        summary: {
          wakeOperationId: "wake-current",
          capacityWait: { operationId: "wake-current", since: 1 },
        },
      });
      renderInfo(host, "view", {
        extra: null,
        stageWakeHint: null,
        surfaceState: null,
      });
      expect(factValue("Status")).toBe(status);
    },
  );

  it.each([
    ["Acme", "uses Acme's credits", "Acme, for running time and storage"],
    [undefined, "Team account unavailable", "Team account unavailable"],
  ] as const)(
    "shows the listed sponsor in both the wake warning and the picker details (%s)",
    (payerTeamName, clause, value) => {
      const option = sandboxHost({
        hostId: "private",
        name: "Build box",
        state: "suspended",
        ownerKind: "user",
        owner: { kind: "user", id: "viewer" },
        summary: { payerTeamId: "team-a" },
      });
      if (option.sandbox === null) throw new Error("Expected a sandbox");
      const host = { ...option, sandbox: { ...option.sandbox, payerTeamName } };
      expect(hostChoiceConsequence(host, "wake")).toContain(clause);
      renderInfo(host, "wake", {
        extra: null,
        stageWakeHint: null,
        surfaceState: null,
      });
      expect(factValue("Paid by")).toBe(value);
    },
  );

  it("leaves the payer unknown until the private row arrives, then treats legacy rows as owner-paid", () => {
    const host = sandboxHost({
      hostId: "own",
      name: "Box",
      state: "suspended",
      ownerKind: "user",
      owner: { kind: "user", id: "viewer" },
    });
    if (!host.sandbox) throw new Error("Expected a sandbox");
    const directoryOnly = {
      ...host,
      sandbox: { ...host.sandbox, summary: null },
    };
    renderInfo(directoryOnly, "wake", {
      extra: null,
      stageWakeHint: null,
      surfaceState: null,
    });
    expect(factValue("Paid from")).toBe("Payer unknown");
    expect(hostChoiceConsequence(directoryOnly, "wake")).not.toMatch(
      /your credits|team/i,
    );
    cleanup();
    renderInfo(host, "wake", {
      extra: null,
      stageWakeHint: null,
      surfaceState: null,
    });
    expect(factValue("Paid from")).toBe("Your credits");
  });

  it("names the lost payer in the frozen picker's status", () => {
    const host = sandboxHost({
      hostId: "lost",
      name: "Box",
      state: "suspended",
      ownerKind: "user",
      summary: { payerTeamId: "former", frozen: true },
    });
    if (!host.sandbox) throw new Error("Expected a sandbox");
    renderInfo(
      { ...host, sandbox: { ...host.sandbox, frozen: true, payerLost: true } },
      "view",
      { extra: null, stageWakeHint: null, surfaceState: null },
    );
    expect(factValue("Status")).toBe("Suspended · The team no longer pays");
    expect(document.body.textContent).not.toMatch(/out of credits/i);
  });

  it("shows a personal sandbox's lifecycle, personal rates, size, payer and wake effect", () => {
    chooseAcme();
    const hostId = "personal-sandbox-private-id";
    const host = sandboxHost({
      hostId,
      name: "Build box",
      state: "suspended",
      ownerKind: "user",
      owner: { kind: "user", id: "private-user-id" },
      summary: {
        payerTeamId: null,
        priceMcPerHour: { awakeMc: 120, suspendedMc: 4, stoppedMc: 80 },
      },
    });

    renderInfo(host, "wake", {
      extra: null,
      stageWakeHint: null,
      surfaceState: null,
    });

    expect(screen.getByRole("heading", { name: "Build box" })).not.toBeNull();
    expect(factValue("Status")).toBe("Suspended");
    expect(factValue("While awake")).toBe("$0.12 / hour");
    expect(factValue("While suspended")).toBe("under $0.01 / hour");
    expect(screen.queryByText("While stopped", { exact: true })).toBeNull();
    expect(factValue("Paid from")).toBe("Your credits");
    expect(factValue("Size")).toBe("2 vCPU · 4 GB RAM");
    expect(screen.getByText("Selecting this sandbox wakes it.")).not.toBeNull();
    expect(document.body.textContent).not.toContain(hostId);
    expect(document.body.textContent).not.toContain("private-user-id");
    expect(document.body.textContent).not.toContain(
      "summary-personal-sandbox-private-id",
    );
  });

  it("shows an unnamed team's awake range and stopped rate without exposing its ID", () => {
    const hostId = "team-sandbox-private-id";
    const host = sandboxHost({
      hostId,
      name: "Dormant build box",
      state: "stopped",
      ownerKind: "team",
      owner: { kind: "team", id: "private-team-id", name: "private-team-id" },
      summary: {
        priceMcPerHour: {
          awakeMc: 120,
          suspendedMc: 20,
          stoppedMc: 80,
          offer: { startAwakeMc: 120, ceilingAwakeMc: 500 },
        },
      },
    });

    renderInfo(host, "transfer", {
      extra: null,
      stageWakeHint: null,
      surfaceState: null,
    });

    expect(factValue("Status")).toBe("Stopped");
    expect(factValue("While awake")).toBe("$0.12–$0.50 / hour");
    expect(factValue("While stopped")).toBe("$0.08 / hour");
    expect(screen.queryByText("While suspended", { exact: true })).toBeNull();
    expect(factValue("Paid from")).toBe("Your team's credits");
    expect(screen.getByText("Selecting this sandbox wakes it.")).not.toBeNull();
    expect(document.body.textContent).not.toContain(hostId);
    expect(document.body.textContent).not.toContain("private-team-id");
  });

  it("keeps unknown sandbox billing unknown and says staging leaves a sleeper asleep", () => {
    const hostId = "unpriced-sandbox-private-id";
    const host = sandboxHost({
      hostId,
      name: "Unpriced box",
      state: "suspended",
      ownerKind: "unknown",
      summary: { priceMcPerHour: null },
    });

    renderInfo(host, "stage", {
      extra: null,
      stageWakeHint: null,
      surfaceState: null,
    });

    expect(factValue("Status")).toBe("Suspended");
    expect(factValue("While awake")).toBe("Rate unknown");
    expect(factValue("Paid from")).toBe("Payer unknown");
    expect(screen.queryByText("While suspended", { exact: true })).toBeNull();
    expect(document.body.textContent).not.toContain("$");
    expect(screen.getByText("Selecting won’t wake it")).not.toBeNull();
    expect(document.body.textContent).not.toContain(hostId);
    expect(document.body.textContent).not.toContain(
      "summary-unpriced-sandbox-private-id",
    );
  });

  it("uses the staged fork action's wake hint for a sleeping sandbox", () => {
    const host = sandboxHost({
      hostId: "staged-fork-private-id",
      name: "Draft destination",
      state: "suspended",
      ownerKind: "user",
      owner: { kind: "user", id: "private-user-id" },
    });

    renderInfo(host, "stage", {
      extra: null,
      stageWakeHint: "Choosing Fork wakes this sandbox.",
      surfaceState: null,
    });

    expect(
      screen.getByText("Choosing Fork wakes this sandbox."),
    ).not.toBeNull();
    expect(
      screen.queryByText("Selecting won’t wake it", { exact: true }),
    ).toBeNull();
    expect(document.body.textContent).not.toContain("staged-fork-private-id");
  });

  it("shows offline version, last-seen, extra qualifier and refusal without IDs", () => {
    const hostId = "office-host-private-id";
    const lastSeenAt = "2026-10-01T12:00:00.000Z";
    const sandboxItem = sandboxHostListItemFixture(hostId, "awake", false);
    const item: HostListItem = {
      ...sandboxItem,
      displayName: "Office Linux",
      kind: "personal",
      sandboxState: null,
      sandboxFrozen: null,
      profile: null,
      owner: { kind: "user", id: "office-owner-private-id" },
      status: {
        ...sandboxItem.status,
        connectivity: "offline",
        lastSeenAt,
      },
    };
    const host = hostScopeOptionFixture({
      hostId,
      name: "Office Linux",
      isLocalMachine: false,
      connectable: false,
      kind: "personal",
      platform: "darwin-arm64",
      version: "1.5.2",
      item,
      health: OFFLINE_HEALTH,
    });

    renderInfo(host, "view", {
      extra: "Workspace access is restricted",
      stageWakeHint: null,
      surfaceState: { kind: "refused", word: "Managed by an access policy" },
    });

    expect(factValue("Connection")).toBe("Offline");
    expect(factValue("Platform")).toBe("macOS · Apple silicon");
    expect(factValue("Last reported version")).toBe("v1.5.2");
    expect(factValue("Last seen")).toContain("1 Oct");
    expect(factValue("Owner")).toBe("Personal");
    expect(document.body.textContent).toContain(
      "Workspace access is restricted",
    );
    expect(document.body.textContent).toContain("Managed by an access policy");
    expect(document.body.textContent).not.toContain(hostId);
    expect(document.body.textContent).not.toContain("office-owner-private-id");
  });

  it("omits owner, platform and version claims for an offline computer with unknown facts", () => {
    const hostId = "unknown-computer-private-id";
    const host = hostScopeOptionFixture({
      hostId,
      name: "Directory computer",
      isLocalMachine: false,
      connectable: false,
      kind: null,
      platform: null,
      version: null,
      health: OFFLINE_HEALTH,
    });

    renderInfo(host, "view", {
      extra: null,
      stageWakeHint: null,
      surfaceState: null,
    });

    expect(
      screen.getByRole("heading", { name: "Directory computer" }),
    ).not.toBeNull();
    expect(factValue("Connection")).toBe("Offline");
    expect(screen.queryByText("Owner", { exact: true })).toBeNull();
    expect(screen.queryByText("Platform", { exact: true })).toBeNull();
    expect(
      screen.queryByText("Last reported version", { exact: true }),
    ).toBeNull();
    expect(document.body.textContent).not.toContain("Personal");
    expect(document.body.textContent).not.toContain("v1.4.2");
    expect(document.body.textContent).not.toContain(hostId);
  });
});
