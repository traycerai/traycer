/**
 * A text-only box (`TextOnlyBoxGate`) is not the active composer: its toolbar
 * does not register as the focused one for the palette, and its model picker
 * does not register for the model-picker chord. The real toolbar store and
 * model picker are mounted under the gate; the host reads are answered at
 * their hooks.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import type { ReactNode } from "react";
import type {
  HarnessOption,
  ModelOption,
} from "@/components/home/data/landing-options";
import { ALL_PERMISSION_MODES } from "@traycer/protocol/persistence/epic/foundation";

interface QueryActivity {
  readonly enabled: boolean;
  readonly subscribed: boolean;
}

interface MockHostClient {
  getActiveHostId(): string | null;
  getActiveHost(): { readonly websocketUrl: string | null } | null;
}

const HOST_ID = "host-a";

const CLAUDE: HarnessOption = {
  id: "claude",
  label: "Claude",
  enabled: true,
  available: true,
  error: null,
  modes: ["gui"],
  requiresApiKey: false,
  supportedPermissionModes: [...ALL_PERMISSION_MODES],
  nativeAutoJudge: false,
  availabilityPending: false,
  sandboxCredentialMode: "placeholder",
  sandboxCredentialNote: null,
};

const SONNET: ModelOption = {
  harnessId: "claude",
  slug: "sonnet",
  label: "sonnet",
  description: null,
  contextWindow: null,
  maxOutputTokens: null,
  defaultReasoningEffort: null,
  supportedReasoningEfforts: [],
  defaultServiceTier: null,
  supportedServiceTiers: [],
  deprecationNotice: null,
  metadata: {},
};

vi.mock("@/hooks/sandboxes/use-on-team-sandbox", () => ({
  useHostOwnerTeamId: (): string | null => null,
  useSandboxHostConfiguration: (): null => null,
}));
vi.mock("@/hooks/providers/use-resolved-seeded-profile-id", () => ({
  useResolvedSeededProfileId: (_harnessId: string, profileId: string | null) =>
    profileId,
}));
vi.mock("@/hooks/sandboxes/use-sandbox-traycer-models-query", () => ({
  useSandboxTraycerModels: () => ({
    data: undefined,
    isPending: false,
    error: null,
  }),
}));
vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({
    openSettings: vi.fn(),
    openHistory: vi.fn(),
    close: vi.fn(),
    setSection: vi.fn(),
  }),
}));
vi.mock("@/hooks/rate-limits/use-profile-usage-comparison", () => ({
  useProfileUsageComparison: (args: {
    readonly runTargetHostId: string | null;
  }) => ({ hostId: args.runTargetHostId, isReady: true, entries: new Map() }),
}));
vi.mock("@/hooks/providers/use-providers-ensure-pack-mutation", () => ({
  useProvidersEnsurePackForClient: () => ({ mutate: vi.fn() }),
}));
vi.mock("@/hooks/providers/use-providers-list-query", () => ({
  useProvidersList: () => ({
    data: { providers: [] },
    isPending: false,
    isError: false,
    isFetching: false,
  }),
  useProvidersListForClient: () => ({
    data: { providers: [] },
    isPending: false,
    isError: false,
    error: null,
    isFetching: false,
  }),
}));
vi.mock("@/hooks/providers/use-providers-set-profile-enabled-mutation", () => ({
  useProviderProfileEnablementPending: () => () => false,
  useProvidersSetProfileEnabledForClient: () => ({
    mutate: vi.fn(),
    isPending: false,
  }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null): MockHostClient => ({
    getActiveHostId: () => hostId ?? "default",
    getActiveHost: () => ({ websocketUrl: "ws://127.0.0.1:59998/stream" }),
  }),
}));
vi.mock("@/hooks/host/use-reactive-host-readiness", () => ({
  useReactiveHostReadiness: (client: MockHostClient | null) => {
    const hostId = client?.getActiveHostId() ?? null;
    return {
      hostId,
      requestContextUserId: "user-1",
      isReady: hostId !== null,
      hasRpcEndpoint: true,
      canExecute: hostId !== null,
    };
  },
}));
vi.mock("@/hooks/agent/use-host-reachability", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/agent/use-host-reachability")
  >()),
  useHostReachability: (hostId: string) => ({
    status: "reachable",
    hostLabel: hostId,
    unavailability: null,
    basis: "directory",
    hostKind: "local",
  }),
}));
vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => "local",
}));
vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({
    data: [
      {
        hostId: "local",
        kind: "local",
        label: "Local host",
        transportDialability: "dialable",
        websocketUrl: "ws://127.0.0.1:0",
      },
    ],
  }),
}));
vi.mock("@/hooks/harnesses/use-gui-harness-catalog", () => ({
  harnessCatalogEntryNeedsRefresh: () => true,
  useGuiHarnessesQueryForClient: (
    client: MockHostClient | null,
    activity: QueryActivity,
  ) => ({
    data:
      client !== null && activity.enabled ? { harnesses: [CLAUDE] } : undefined,
    isPending: false,
    isError: false,
    error: null,
  }),
  useGuiHarnessModelsQueryForClient: (
    client: MockHostClient | null,
    harnessId: string,
    _workingDirectory: string | null,
    activity: QueryActivity,
  ) => ({
    data:
      client !== null && activity.enabled
        ? { harnessId, models: [SONNET] }
        : undefined,
    isPending: false,
    isError: false,
    error: null,
    refetch: () => Promise.resolve({ data: undefined }),
  }),
  useGuiHarnessCommandsQuery: (
    _client: unknown,
    harnessId: string,
    _workingDirectories: ReadonlyArray<string>,
    activity: QueryActivity,
  ) => ({
    data: activity.enabled ? { harnessId, commands: [] } : undefined,
    isPending: false,
    error: null,
    refetch: () => Promise.resolve({ data: undefined }),
  }),
  useGuiHarnessCatalogForClient: (
    client: MockHostClient | null,
    _workingDirectory: string | null,
    activity: QueryActivity,
  ) => ({
    harnesses:
      client !== null && activity.enabled
        ? [
            {
              ...CLAUDE,
              models: [SONNET],
              modelsLoading: false,
              modelsError: null,
            },
          ]
        : [],
    harnessesLoading: false,
    harnessesError: null,
    modelsLoading: false,
  }),
  useRefreshHarnessCatalogForClient: () => () => Promise.resolve(),
}));

import { HarnessModelPicker } from "@/components/home/pickers/harness-model-picker";
import { useComposerToolbarStore } from "@/components/home/hooks/use-composer-toolbar-store";
import { SurfaceActivityProvider } from "@/components/home/composer/surface-activity-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import { fallbackSeedSource } from "@/lib/composer/composer-seed-source";
import {
  getActiveModelPicker,
  resetActiveModelPickerForTests,
  toggleActiveModelPicker,
} from "@/lib/commands/active-model-picker-registry";
import {
  getFocusedComposerControls,
  resetFocusedComposerControlsForTests,
} from "@/lib/commands/composer-controls-registry";
import { resetPaneActivationFocusIntentsForTests } from "@/components/epic-canvas/pane-activation";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";
import { TextOnlyBoxGate } from "../text-only-box";

const PICK = {
  ultracode: false,
  harnessId: "claude",
  model: "sonnet",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
} as const;

/** The chat tile's toolbar: its own store, registered as the focused composer, under the real picker. */
function ChatToolbar(): ReactNode {
  const store = useComposerToolbarStore(
    "chat-tile",
    fallbackSeedSource(PICK, null),
    null,
    {
      hostClient: null,
      hostId: HOST_ID,
      chatLineCarriesAutoMode: null,
      ultracodeCarried: false,
      stagedSurfaceKey: null,
      sendsToRestingSandbox: false,
    },
  );
  return (
    <HarnessModelPicker
      withUltracode={false}
      labelDisplay="responsive"
      store={store}
      maxModeContext={{ kind: "none" }}
      withServiceTier={false}
      withReasoning
      disabled={false}
      registerActivation
      createProfileHostId={null}
      runTargetHostId={HOST_ID}
      profileAdmission={null}
      terminalLoginSurface={null}
      embedding={null}
    />
  );
}

function gated(textOnly: boolean): ReactNode {
  return (
    <SurfaceActivityProvider active>
      <TooltipProvider delayDuration={0}>
        <TextOnlyBoxGate textOnly={textOnly}>
          <ChatToolbar />
        </TextOnlyBoxGate>
      </TooltipProvider>
    </SurfaceActivityProvider>
  );
}

beforeEach(() => {
  useComposerHarnessMemoryStore.getState().resetForTests();
});

afterEach(() => {
  cleanup();
  resetActiveModelPickerForTests();
  resetFocusedComposerControlsForTests();
  resetPaneActivationFocusIntentsForTests();
  useComposerHarnessMemoryStore.getState().resetForTests();
});

describe("TextOnlyBoxGate", () => {
  it("keeps its toolbar from registering as the focused composer, and its model picker from taking the chord", () => {
    render(gated(true));

    expect(getFocusedComposerControls()).toBeNull();
    expect(getActiveModelPicker()).toBeNull();
    expect(toggleActiveModelPicker()).toBe(false);
  });

  it("registers both once the box takes more than text, with the same elements mounted", () => {
    const view = render(gated(true));
    expect(getActiveModelPicker()).toBeNull();

    view.rerender(gated(false));

    expect(getFocusedComposerControls()?.kind).toBe("chat-tile");
    expect(getActiveModelPicker()).not.toBeNull();
    expect(toggleActiveModelPicker()).toBe(true);
  });

  it("registers both for a box that was never text-only", () => {
    render(gated(false));

    expect(getFocusedComposerControls()?.kind).toBe("chat-tile");
    expect(toggleActiveModelPicker()).toBe(true);
  });
});
