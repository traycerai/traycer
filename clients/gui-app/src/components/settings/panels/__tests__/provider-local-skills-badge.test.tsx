import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProviderSkill } from "@traycer/protocol/host/provider-native-schemas";
import type { ProviderCliState } from "@traycer/protocol/host/provider-schemas";
import { createFakeRunnerHost } from "@/../__tests__/create-fake-runner-host";
import type { HostHealth } from "@/components/settings/host-scope/host-health";
import {
  hostScopeFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import type { HostScope } from "@/components/settings/host-scope/use-host-scope";
import { apiKeyState } from "@/components/settings/panels/__tests__/provider-api-key-section-fixture";
import { ProviderSkillsTab } from "@/components/settings/panels/provider-skills-tab";
import { ProvidersSettingsPanel } from "@/components/settings/panels/providers-settings-panel";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  PERSONAL_PICK,
  type EnvironmentPick,
} from "@/lib/settings-environment-pages";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useProvidersFocusStore } from "@/stores/settings/providers-focus-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";

const ONLINE_HEALTH: HostHealth = {
  state: "online",
  label: "Online",
  detail: null,
  tone: "live",
};

interface LocalSkillsHarnessState {
  hostScope: HostScope;
  providers: readonly ProviderCliState[];
  skills: readonly ProviderSkill[];
}

function makeClaudeSkillsProvider(): ProviderCliState {
  return {
    ...apiKeyState("claude-code"),
    nativeCapabilities: {
      supportedTabs: ["general", "env", "skills"],
      mcp: null,
      plugins: null,
      skills: {
        actionScopes: {
          list: ["global", "project"],
          add: ["global", "project"],
          create: ["global", "project"],
          import: ["global", "project"],
          remove: ["global", "project"],
        },
      },
      modelProviders: null,
    },
  };
}

function makeSharedAndProviderSkills(): readonly ProviderSkill[] {
  return [
    {
      name: "shared-deploy-check",
      description: "Verifies shared release steps.",
      path: "/Users/dev/.agents/skills/shared-deploy-check/SKILL.md",
      source: "shared",
    },
    {
      name: "claude-specific-lint",
      description: "Runs Claude Code checks.",
      path: "/Users/dev/.claude/skills/claude-specific-lint/SKILL.md",
      source: "provider",
    },
  ];
}

function makeInitialState(): LocalSkillsHarnessState {
  return {
    hostScope: hostScopeFixture({
      hosts: [
        hostScopeOptionFixture({
          hostId: "host-local",
          name: "Local Mac",
          isLocalMachine: true,
          health: ONLINE_HEALTH,
        }),
      ],
      activeHostId: "host-local",
    }),
    providers: [makeClaudeSkillsProvider()],
    skills: makeSharedAndProviderSkills(),
  };
}

let harnessState: LocalSkillsHarnessState = makeInitialState();

const mockState = vi.hoisted(() => ({
  getState: (): LocalSkillsHarnessState => harnessState,
}));

vi.mock("@/lib/host", async () => {
  const actual =
    await vi.importActual<typeof import("@/lib/host")>("@/lib/host");
  return {
    ...actual,
    useHostClient: () => null,
    useHostBinding: () => null,
  };
});

vi.mock("@/lib/host/runtime", async () => {
  const actual =
    await vi.importActual<typeof import("@/lib/host/runtime")>(
      "@/lib/host/runtime",
    );
  return {
    ...actual,
    useHostClient: () => null,
  };
});

vi.mock("@/components/settings/host-scope/use-host-scope", async () => {
  const actual = await vi.importActual<
    typeof import("@/components/settings/host-scope/use-host-scope")
  >("@/components/settings/host-scope/use-host-scope");
  return {
    ...actual,
    usePersonalComputerScope: () => mockState.getState().hostScope,
    useHostScope: () => mockState.getState().hostScope,
    useHostScopeFor: () => mockState.getState().hostScope,
  };
});

vi.mock("@/hooks/providers/use-providers-list-query", async () => {
  const actual = await vi.importActual<
    typeof import("@/hooks/providers/use-providers-list-query")
  >("@/hooks/providers/use-providers-list-query");
  return {
    ...actual,
    useProvidersList: () => ({
      data: { providers: [...mockState.getState().providers] },
      isPending: false,
      isLoading: false,
      isError: false,
      error: null,
      isFetching: false,
      refetch: vi.fn(),
    }),
  };
});

vi.mock("@/hooks/providers/use-providers-skills-list-query", () => ({
  useProvidersSkillsList: () => ({
    data: {
      skills: [...mockState.getState().skills],
      readOnly: false,
    },
    isPending: false,
    isLoading: false,
    isError: false,
    error: null,
    isFetching: false,
    refetch: vi.fn(),
  }),
}));

vi.mock("@/hooks/providers/use-providers-skills-mutate-mutation", () => ({
  useProvidersSkillsMutate: () => ({
    mutate: vi.fn(),
    mutateAsync: vi.fn(),
    isPending: false,
  }),
}));

function setEnvironmentPick(pick: EnvironmentPick): void {
  useSettingsEnvironmentPickStore.getState().setDefaultPick(pick, "host-local");
  useSettingsEnvironmentPickStore.getState().setPick(pick);
}

function renderWithProviders(ui: React.ReactNode): void {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
      mutations: { retry: false },
    },
  });
  const runnerHost = createFakeRunnerHost({});
  render(
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <TooltipProvider>{ui}</TooltipProvider>
      </RunnerHostProvider>
    </QueryClientProvider>,
  );
}

describe("the shared-folder badge on a computer's folder skills", () => {
  beforeEach(() => {
    harnessState = makeInitialState();
    useSettingsEnvironmentPickStore.setState(
      useSettingsEnvironmentPickStore.getInitialState(),
      true,
    );
  });

  afterEach(() => {
    cleanup();
    useSettingsEnvironmentPickStore.setState(
      useSettingsEnvironmentPickStore.getInitialState(),
      true,
    );
    vi.clearAllMocks();
  });

  it("labels shared folder skills Local on a provider's Skills tab under Providers, on a local pick", async () => {
    setEnvironmentPick({
      kind: "local",
      hostId: "host-local",
      hostName: "Local Mac",
    });
    // Opened straight on Skills: the other tabs need a host runtime this file has none of.
    useProvidersFocusStore.getState().setFocusHarnessId("claude");
    useProvidersFocusStore.getState().setFocusTab("skills");

    renderWithProviders(<ProvidersSettingsPanel />);

    expect(await screen.findByText("shared-deploy-check")).not.toBeNull();
    expect(screen.getByText("claude-specific-lint")).not.toBeNull();
    expect(screen.getByText("Local")).not.toBeNull();
    expect(screen.queryByText("Shared")).toBeNull();
  });

  it("labels shared folder skills Shared when active pick is personal or team", async () => {
    const provider = makeClaudeSkillsProvider();

    setEnvironmentPick(PERSONAL_PICK);
    renderWithProviders(
      <ProviderSkillsTab state={provider} accountContext={null} />,
    );
    expect(await screen.findByText("shared-deploy-check")).not.toBeNull();
    expect(screen.getByText("Shared")).not.toBeNull();
    expect(screen.queryByText("Local")).toBeNull();

    cleanup();
    setEnvironmentPick({ kind: "team", environmentId: "env-team" });
    renderWithProviders(
      <ProviderSkillsTab state={provider} accountContext={null} />,
    );
    expect(await screen.findByText("shared-deploy-check")).not.toBeNull();
    expect(screen.getByText("Shared")).not.toBeNull();
    expect(screen.queryByText("Local")).toBeNull();
  });
});
