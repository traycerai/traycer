import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { renderWithQueryClient } from "@/components/composer/__tests__/composer-query-wrapper";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  HOST_FROZEN_WORD,
  HOST_SANDBOX_STATES,
  hostSandboxStateWord,
} from "@traycer/protocol/host/host-status";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { SandboxesSettingsPanel } from "@/components/settings/panels/sandboxes-settings-panel";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { resetSandboxesPage } from "@/stores/sandboxes/sandboxes-page-store";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";

const fixtures = vi.hoisted(() => ({ rows: [] as readonly SandboxSummary[] }));

vi.mock("@/components/settings/settings-panel-shell", () => ({
  SettingsPanelShell: (props: { readonly children: ReactNode }) =>
    props.children,
}));
vi.mock("@/components/settings/panels/sandbox-defaults-section", () => ({
  SandboxDefaultsSection: () => null,
}));
vi.mock("@/components/hosts/sandbox-confirm-dialogs", () => ({
  SandboxDestroyAllIdleDialog: () => null,
}));
vi.mock("@/components/hosts/sandbox-reported-sessions", () => ({
  SandboxSessionPillBadge: () => null,
}));
vi.mock("@/components/settings/panels/sandbox-row-actions", () => ({
  SandboxRowActions: (props: {
    readonly children: (controls: ReactNode) => ReactNode;
  }) => props.children(null),
}));
vi.mock("@/components/settings/panels/use-open-automation-terminal", () => ({
  useOpenAutomationTerminal: () => ({ starting: false, run: vi.fn() }),
}));
vi.mock(
  "@/hooks/sandboxes/use-sandbox-configurations",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/sandboxes/use-sandbox-configurations")
    >()),
    useSandboxConfigurations: () => ({
      configurations: [{ kind: "personal" }],
      teamEnvironmentIds: new Set<string>(),
      complete: true,
      personalEnvironmentId: "env-personal",
    }),
    useSandboxWakeString: () => null,
  }),
);
vi.mock("@/hooks/sandboxes/use-sandbox-list-query", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/sandboxes/use-sandbox-list-query")
  >()),
  useSandboxList: () => ({
    data: { sandboxes: fixtures.rows },
    isError: false,
    isFetching: false,
    refetch: vi.fn(),
  }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-costs-query", () => ({
  useSandboxCosts: () => ({ data: null }),
}));
vi.mock("@/hooks/sandboxes/use-refresh-sandbox-costs", () => ({
  useRefreshSandboxCosts: () => undefined,
}));
vi.mock("@/hooks/sandboxes/use-sandbox-automation-query", () => ({
  useSandboxAutomation: () => ({ data: null }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-settings-status", () => ({
  useSandboxSettingsStatus: () => ({ data: { items: [] } }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-session-report", () => ({
  useSandboxRowSessionReport: () => ({
    report: { kind: "unknown" },
    failed: false,
    resumePending: false,
  }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-row-unreachable", () => ({
  useSandboxRowUnreachable: () => false,
}));
vi.mock(
  "@/hooks/sandboxes/use-apply-requested-sandboxes-configuration",
  () => ({
    useApplyRequestedSandboxesConfiguration: () => undefined,
  }),
);
vi.mock("@/hooks/sandboxes/use-sandbox-catalogue-query", () => ({
  useSandboxCatalogue: () => ({ data: null }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-defaults", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/sandboxes/use-sandbox-defaults")
  >()),
  useConfigurationSandboxDefaults: () => ({ read: () => null }),
}));
vi.mock("@/stores/settings/settings-environment-pick-store", () => ({
  useEnvironmentPick: () => ({ kind: "personal" }),
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({ signInUrl: "https://example.test" }),
}));
vi.mock("@/lib/links/open-link", () => ({ useOpenLink: () => vi.fn() }));
vi.mock("@/lib/relative-time", () => ({
  useSampledNow: () => 1_791_100_000_000,
}));
vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ({ data: undefined, isError: false }),
}));
vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({ close: vi.fn() }),
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
// The signed-in person's account read, as an answered read gives it.
vi.mock("@/hooks/auth/use-auth-user-query", () => ({
  useAuthUser: () => ({
    data: createAuthenticatedUserFixture(undefined),
    isPending: false,
    isError: false,
  }),
}));

function row(
  state: (typeof HOST_SANDBOX_STATES)[number],
  index: number,
): SandboxSummary {
  return sandboxSummaryFixture({
    id: `state-${state}`,
    displayName: state,
    environmentId: "env-personal",
    state,
    lastTransitionAt: 1_791_000_000_000 + index,
    lastActivityAt: null,
    frozen: state === "suspended",
  });
}

describe("sandbox state words in the settings list", () => {
  afterEach(() => {
    cleanup();
    resetSandboxesPage();
  });

  it("renders every state word, and keeps frozen beside its state", () => {
    fixtures.rows = HOST_SANDBOX_STATES.map(row);
    renderWithQueryClient(<SandboxesSettingsPanel />);

    const words = new Map<string, string>();
    const frozen: string[] = [];
    const next = screen.getByRole("button", { name: "Go to next page" });
    for (;;) {
      for (const renderedRow of screen.getAllByTestId("sandboxes-row")) {
        const row = within(renderedRow);
        const name = row.getByTestId("sandboxes-row-name").textContent;
        words.set(name, row.getByTestId("sandboxes-row-state").textContent);
        if (row.queryByText(HOST_FROZEN_WORD) !== null) frozen.push(name);
      }
      if (next.getAttribute("aria-disabled") === "true") break;
      fireEvent.click(next);
    }

    expect(words).toEqual(
      new Map(
        HOST_SANDBOX_STATES.map((state) => [
          state,
          hostSandboxStateWord(state),
        ]),
      ),
    );
    expect(frozen).toEqual(["suspended"]);
  });

  it("sorts resuming and starting rows with the awake by last activity, ahead of one waiting for a machine", () => {
    fixtures.rows = [
      sandboxSummaryFixture({
        id: "waiting",
        displayName: "waiting",
        state: "resuming",
        wakeOperationId: "operation-1",
        capacityWait: { operationId: "operation-1", since: 4 },
        lastActivityAt: 4,
      }),
      sandboxSummaryFixture({
        id: "awake",
        displayName: "awake",
        state: "awake",
        lastActivityAt: 1,
      }),
      sandboxSummaryFixture({
        id: "starting",
        displayName: "starting",
        state: "starting",
        lastActivityAt: 3,
      }),
      sandboxSummaryFixture({
        id: "resuming",
        displayName: "resuming",
        state: "resuming",
        lastActivityAt: 2,
      }),
    ];
    renderWithQueryClient(<SandboxesSettingsPanel />);

    expect(
      screen
        .getAllByTestId("sandboxes-row-name")
        .map((item) => item.textContent),
    ).toEqual(["starting", "resuming", "awake", "waiting"]);
  });
});
