import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type ReactNode } from "react";
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { UsageOwnerScope } from "@traycer/protocol/host/usage-analytics/schemas";
import { sandboxUsageAnswer } from "@/components/usage-analytics/__tests__/sandbox-usage-answers";
import { SandboxUsageSummary } from "@/components/usage-analytics/sandbox-usage-summary";
import { resolveOwnerLiveSandboxes } from "@/lib/usage-analytics/usage-sandbox-live-figures";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import type { SandboxConfigurations } from "@/hooks/sandboxes/use-sandbox-configurations";
import {
  SANDBOX_ROW_FILTER_NONE,
  type SandboxPageConfiguration,
} from "@/lib/sandboxes/sandbox-row-lines";
import {
  resetSandboxesPage,
  useSandboxesPageStore,
} from "@/stores/sandboxes/sandboxes-page-store";

const TEAM = {
  kind: "team",
  teamId: "team-a",
  teamName: "Acme",
  environmentId: "env-a",
} as const;

function configurations(complete: boolean): SandboxConfigurations {
  const listed: readonly SandboxPageConfiguration[] = [
    { kind: "personal" },
    TEAM,
  ];
  return {
    configurations: listed,
    teamEnvironmentIds: new Set(["env-a"]),
    complete,
    personalEnvironmentId: "env-me",
  };
}

/** Two awake Personal sandboxes and a suspended one, plus one of each other kind. */
const PERSONAL_IDLE = sandboxSummaryFixture({ id: "idle" });
const PERSONAL_BUSY = sandboxSummaryFixture({ id: "busy" });
const PERSONAL_ASLEEP = sandboxSummaryFixture({
  id: "asleep",
  state: "suspended",
});
const PERSONAL_ENVIRONMENT = sandboxSummaryFixture({
  id: "mine-env",
  state: "suspended",
  environmentId: "env-me",
});
const TEAM_ROW = sandboxSummaryFixture({
  id: "team-row",
  environmentId: "env-a",
});

const live = vi.hoisted(
  (): {
    list: { data: { sandboxes: SandboxSummary[] }; isError: boolean };
    configurations: SandboxConfigurations | null;
    nothingRunning: Set<string>;
    /** Rows whose host has not answered the idle probe. */
    unanswered: Set<string>;
    openSettings: Mock<(options: unknown) => void>;
  } => ({
    list: { data: { sandboxes: [] }, isError: false },
    configurations: null,
    nothingRunning: new Set<string>(),
    unanswered: new Set<string>(),
    openSettings: vi.fn(),
  }),
);

vi.mock("@/lib/host", async (importOriginal) => {
  const { createContext } = await import("react");
  return {
    ...(await importOriginal<typeof import("@/lib/host")>()),
    HostRuntimeContext: createContext({}),
  };
});
vi.mock("@/hooks/sandboxes/use-sandbox-list-query", () => ({
  useSandboxList: () => live.list,
}));
vi.mock(
  "@/hooks/sandboxes/use-sandbox-configurations",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/sandboxes/use-sandbox-configurations")
    >()),
    useSandboxConfigurations: () => live.configurations,
  }),
);
vi.mock(
  "@/hooks/sandboxes/use-sandbox-row-host-read",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/sandboxes/use-sandbox-row-host-read")
    >()),
    useSandboxRowHostRead: (summary: SandboxSummary) => ({
      nothingRunning: live.unanswered.has(summary.id)
        ? null
        : live.nothingRunning.has(summary.id),
    }),
  }),
);
vi.mock("@/stores/tabs/use-system-tab-modal", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/stores/tabs/use-system-tab-modal")
  >()),
  useSystemTabModalActions: () => ({ openSettings: live.openSettings }),
}));

afterEach(() => {
  cleanup();
  resetSandboxesPage();
  live.list = { data: { sandboxes: [] }, isError: false };
  live.configurations = null;
  live.nothingRunning = new Set();
  live.unanswered = new Set();
  live.openSettings.mockReset();
});

const REPORT = sandboxUsageAnswer(
  { page: { limit: 10, cursor: null, sortBy: "charge" }, sandboxId: null },
  {
    window: { fromAtMs: 0, toAtMs: 1 },
    coverage: "complete",
    sandboxes: [
      {
        sandboxId: "idle",
        settledAmountMc: 1250,
        awakeMinutes: 35,
        suspendedMinutes: 8,
        label: null,
        lifetimeAwakeMinutes: 900,
        days: [],
      },
    ],
  },
);

/** Returns a redraw that reads the mocks again. */
function renderReport(owner: UsageOwnerScope): () => void {
  const queryClient = new QueryClient();
  const report = (): ReactNode => (
    <SandboxUsageSummary
      scope="account"
      summary={REPORT}
      paging={{
        hasMore: false,
        loadingMore: false,
        failed: false,
        onMore: () => undefined,
      }}
      client={null}
      owner={owner}
      windowDays={30}
      timezone="UTC"
      todayDate="1970-01-01"
      selectedSandboxId={null}
      onSelectSandboxId={() => undefined}
      summaryRefreshing={false}
      onRefreshSummary={null}
      unavailableRetry={null}
    />
  );
  const view = render(report(), {
    wrapper: (props: { readonly children: ReactNode }): ReactNode => (
      <QueryClientProvider client={queryClient}>
        {props.children}
      </QueryClientProvider>
    ),
  });
  return () => view.rerender(report());
}

function listSandboxes(sandboxes: SandboxSummary[]): void {
  live.list = { data: { sandboxes }, isError: false };
}

function figure(testId: string): string {
  return screen.getByTestId(testId).textContent;
}

describe("resolveOwnerLiveSandboxes", () => {
  const sandboxes = [
    PERSONAL_IDLE,
    PERSONAL_ENVIRONMENT,
    TEAM_ROW,
    sandboxSummaryFixture({
      id: "shared",
      createdBy: { userId: "someone", displayName: "Someone" },
    }),
  ];
  const ids = (owner: UsageOwnerScope, complete: boolean) => {
    const resolved = resolveOwnerLiveSandboxes({
      owner,
      sandboxes,
      configurations: configurations(complete),
    });
    return resolved === null
      ? null
      : {
          ids: resolved.rows.map((row) => row.id),
          configuration: resolved.configuration,
        };
  };

  it.each([
    {
      name: "the caller's own payer once every team has answered",
      owner: { kind: "mine" } as const,
      complete: true,
      expected: {
        ids: ["idle", "mine-env"],
        configuration: { kind: "personal" },
      },
    },
    {
      name: "a team's environment before every team has answered",
      owner: { kind: "environment", environmentId: "env-a" } as const,
      complete: false,
      expected: {
        ids: ["team-row"],
        configuration: { kind: "team", teamId: "team-a" },
      },
    },
    {
      name: "the Personal environment (including legacy null-environment rows like Settings › Sandboxes)",
      owner: { kind: "environment", environmentId: "env-me" } as const,
      complete: true,
      expected: {
        ids: ["idle", "mine-env"],
        configuration: { kind: "personal" },
      },
    },
  ])("answers for $name", ({ owner, complete, expected }) => {
    expect(ids(owner, complete)).toEqual(expected);
  });

  it.each([
    {
      name: "no environment",
      owner: { kind: "none" } as const,
      complete: true,
    },
    {
      name: "the caller's own payer while a team is unread",
      owner: { kind: "mine" } as const,
      complete: false,
    },
    {
      name: "the Personal environment while a team is unread",
      owner: { kind: "environment", environmentId: "env-me" } as const,
      complete: false,
    },
    {
      name: "an environment it does not know",
      owner: { kind: "environment", environmentId: "env-gone" } as const,
      complete: true,
    },
  ])("cannot answer for $name", ({ owner, complete }) => {
    expect(ids(owner, complete)).toBeNull();
  });

  it("cannot answer without the list", () => {
    expect(
      resolveOwnerLiveSandboxes({
        owner: { kind: "mine" },
        sandboxes: null,
        configurations: configurations(true),
      }),
    ).toBeNull();
  });
});

describe("Usage sandbox live figures", () => {
  it("draws four figures and reviews the idle sandboxes on the Sandboxes page", async () => {
    live.configurations = configurations(true);
    listSandboxes([PERSONAL_IDLE, PERSONAL_BUSY, PERSONAL_ASLEEP, TEAM_ROW]);
    live.nothingRunning = new Set(["idle"]);
    const user = userEvent.setup();
    renderReport({ kind: "mine" });

    expect(figure("usage-sandboxes-charged")).toBe("$1.25");
    expect(figure("usage-sandboxes-count")).toBe("1");
    expect(figure("usage-sandboxes-awake")).toBe("2of 3");
    await waitFor(() => expect(figure("usage-sandboxes-idle")).toBe("1Review"));
    await user.click(screen.getByTestId("usage-sandboxes-review"));

    expect(useSandboxesPageStore.getState().requestedConfiguration).toEqual({
      kind: "filter",
      configuration: { kind: "personal" },
      filter: { ...SANDBOX_ROW_FILTER_NONE, nothingRunning: true },
    });
    expect(live.openSettings).toHaveBeenCalledExactlyOnceWith({
      section: "sandboxes",
      resetToGeneral: false,
      tab: null,
      draft: null,
      hostId: null,
    });
  });

  it("offers no Review when every awake sandbox has something running", () => {
    live.configurations = configurations(true);
    listSandboxes([PERSONAL_BUSY]);
    renderReport({ kind: "mine" });

    expect(figure("usage-sandboxes-awake")).toBe("1of 1");
    expect(figure("usage-sandboxes-idle")).toBe("0");
    expect(screen.queryByTestId("usage-sandboxes-review")).toBeNull();
  });

  it.each([
    {
      why: "the sandbox list failed to load",
      owner: { kind: "mine" } as const,
      isError: true,
    },
    {
      why: "the list cannot answer for the owner",
      owner: { kind: "none" } as const,
      isError: false,
    },
  ])("omits both live figures when $why", ({ owner, isError }) => {
    live.configurations = configurations(true);
    live.list = { data: { sandboxes: [PERSONAL_IDLE] }, isError };
    renderReport(owner);

    expect(figure("usage-sandboxes-charged")).toBe("$1.25");
    expect(screen.queryByTestId("usage-sandboxes-awake")).toBeNull();
    expect(screen.queryByTestId("usage-sandboxes-idle")).toBeNull();
  });

  it("keeps the focused row's button while the live figures appear and go", () => {
    const alpha = sandboxSummaryFixture({ id: "idle", displayName: "Alpha" });
    live.configurations = configurations(false);
    listSandboxes([alpha]);
    const redraw = renderReport({ kind: "mine" });
    const button = screen.getByRole("button", { name: "Alpha" });
    button.focus();
    expect(screen.queryByTestId("usage-sandboxes-awake")).toBeNull();

    live.configurations = configurations(true);
    redraw();
    expect(figure("usage-sandboxes-awake")).toBe("1of 1");
    expect(document.activeElement).toBe(button);

    live.list = { ...live.list, isError: true };
    redraw();
    expect(screen.queryByTestId("usage-sandboxes-awake")).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it("withholds the idle count until every awake sandbox has answered", () => {
    // Fresh row objects, so each probe reads its mocked answer again.
    const listAgain = (): void =>
      listSandboxes(
        [PERSONAL_IDLE, PERSONAL_BUSY, PERSONAL_ASLEEP].map((row) => ({
          ...row,
        })),
      );
    const expectUnanswered = (): void => {
      expect(figure("usage-sandboxes-awake")).toBe("2of 3");
      expect(figure("usage-sandboxes-idle")).toBe("—");
      expect(screen.queryByTestId("usage-sandboxes-review")).toBeNull();
    };
    live.configurations = configurations(true);
    live.unanswered = new Set(["idle", "busy"]);
    listAgain();
    const redraw = renderReport({ kind: "mine" });
    expectUnanswered();

    live.unanswered = new Set(["busy"]);
    live.nothingRunning = new Set(["idle"]);
    listAgain();
    redraw();
    expectUnanswered();

    live.unanswered = new Set();
    live.nothingRunning = new Set();
    listAgain();
    redraw();
    expect(figure("usage-sandboxes-idle")).toBe("0");
    expect(screen.queryByTestId("usage-sandboxes-review")).toBeNull();

    live.nothingRunning = new Set(["idle"]);
    listAgain();
    redraw();
    expect(figure("usage-sandboxes-idle")).toBe("1Review");
    expect(screen.getByTestId("usage-sandboxes-review")).toBeDefined();
  });

  it("counts no idle sandbox without waiting when none is awake", () => {
    live.configurations = configurations(true);
    live.unanswered = new Set(["asleep"]);
    listSandboxes([PERSONAL_ASLEEP]);
    renderReport({ kind: "mine" });

    expect(figure("usage-sandboxes-awake")).toBe("0of 1");
    expect(figure("usage-sandboxes-idle")).toBe("0");
  });
});
