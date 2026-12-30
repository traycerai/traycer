import {
  cleanup,
  render as renderComponent,
  screen,
  type RenderResult,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import { createStore } from "zustand/vanilla";
import type { ReactElement, ReactNode } from "react";
import type { ProviderProfile } from "@traycer/protocol/host/provider-schemas";
import type { ModelOption } from "@/components/home/data/landing-options";
import type {
  ProfileRateLimitDestination,
  ProfileRateLimitSwitchPrompt,
} from "@/components/chat/composer/use-profile-rate-limit-switch-prompt";

import { LandingComposer } from "../landing-composer";

interface CapturedPromptArgs {
  readonly harnessId: unknown;
  readonly profileId: unknown;
  readonly selectedModel: ModelOption | null;
  readonly active: unknown;
  readonly client: unknown;
}

interface CapturedBannerProps {
  readonly runTargetHostId: string | null;
  readonly probeTarget: ProfileRateLimitDestination | null;
  readonly affectedChatCount: number;
  readonly onSwitchProfile: (profileId: string | null) => void;
  readonly onSwitchProfileForTask: (profileId: string | null) => void;
  readonly onDismiss: () => void;
}

const testState = vi.hoisted<{
  prompt: ProfileRateLimitSwitchPrompt;
  promptArgs: CapturedPromptArgs | null;
  bannerProps: CapturedBannerProps | null;
  commitProfileSelection: Mock;
  surfaceActive: boolean;
  seededModel: ModelOption;
}>(() => ({
  prompt: { kind: "hidden", dismiss: vi.fn() },
  promptArgs: null as CapturedPromptArgs | null,
  bannerProps: null as CapturedBannerProps | null,
  commitProfileSelection: vi.fn(),
  surfaceActive: true,
  seededModel: {
    harnessId: "claude",
    slug: "claude-sonnet",
    label: "Sonnet",
    description: null,
    contextWindow: null,
    maxOutputTokens: null,
    defaultReasoningEffort: null,
    supportedReasoningEfforts: [],
    defaultServiceTier: null,
    supportedServiceTiers: [],
    metadata: {},
  },
}));

vi.mock("@/hooks/sandboxes/use-sandbox-default-agent", () => ({
  useSandboxDefaultAgent: () => null,
}));
vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { hostOptionsFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  const options = hostOptionsFixture({ hosts: [] });
  return { useHostOptions: () => options };
});
vi.mock("@/hooks/providers/use-provider-pack-gate", () => ({
  // Host-backed readiness hook, stubbed to its fail-open answer - the same
  // treatment this suite already gives every other host-dependent hook. It
  // renders `LandingComposer`, which now consults the managed-pack gate.
  useProviderPackGateForClient: () => ({
    blocked: false,
    hint: null,
    preparing: null,
  }),
}));

vi.mock("@/components/chat/composer/use-profile-eligibility-gate", () => ({
  useProfileEligibilityGate: () => ({
    disabled: false,
    profileLabel: null,
    enablePending: false,
    enableProfile: vi.fn(),
  }),
}));

vi.mock("@/components/home/composer/composer-body", async () => {
  const React = await import("react");
  return {
    ComposerBody: (props: { topBanner: ReactNode }) =>
      React.createElement(
        "div",
        { "data-testid": "composer-body" },
        props.topBanner,
      ),
  };
});

vi.mock(
  "@/components/chat/composer/use-profile-rate-limit-switch-prompt",
  () => ({
    useProfileRateLimitSwitchPrompt: (args: CapturedPromptArgs) => {
      testState.promptArgs = args;
      return testState.prompt;
    },
  }),
);

vi.mock(
  "@/components/chat/composer/profile-rate-limit-switch-banner",
  async () => {
    const React = await import("react");
    return {
      ProfileRateLimitSwitchBanner: (props: CapturedBannerProps) => {
        testState.bannerProps = props;
        return React.createElement("div", {
          "data-testid": "rate-limit-banner",
        });
      },
    };
  },
);

vi.mock("@/stores/composer/commit-selection", () => ({
  commitProfileSelection: (...args: Array<unknown>): void => {
    testState.commitProfileSelection(...args);
  },
}));

vi.mock("@/hooks/providers/use-refresh-providers-list-on-turn", () => ({
  useRefreshProvidersListOnTurn: vi.fn(),
}));

vi.mock("@/stores/settings/settings-store", () => {
  const state = {};
  return {
    useSettingsStore: (selector: (value: typeof state) => unknown) =>
      selector(state),
  };
});

vi.mock("@/stores/home/landing-draft-store", () => {
  const state = {
    drafts: [],
    setDraftSettings: vi.fn(),
    setDraftAccountFollowsDefault: vi.fn(),
    seedUnseededDraft: vi.fn(() => false),
  };
  // A store API, not just a selector hook: the landing composer also reads
  // it through `useStoreWithEqualityFn` (its returned sandbox).
  const useLandingDraftStore = Object.assign(
    (selector: (value: typeof state) => unknown) => selector(state),
    { getState: () => state, subscribe: () => () => undefined },
  );
  return {
    useLandingDraftStore,
    useLandingSiblingPending: () => false,
    landingSiblingPending: () => false,
    // No draft in this suite was opened for a host.
    useLandingDraftNamedHostId: () => null,
    // Off desktop no draft holds an account-scoped run selection.
    useLandingDraftRunSelection: () => null,
  };
});

vi.mock("@/stores/composer/composer-run-settings-store", () => {
  const state = {
    globalLastRunSettingsByHostId: {},
    legacyGlobalLastRunSettings: null,
    setGlobalRunSettings: vi.fn(),
  };
  return {
    useComposerRunSettingsStore: (selector: (value: typeof state) => unknown) =>
      selector(state),
    // The landing composer reads its seed through this selector; a constant
    // null preserves this suite's "no remembered last-run" premise.
    selectGlobalLastRunSettings: () => null,
    selectLastRunSettingsBeforeAccountPick: () => null,
    selectHostRunSettings: () => null,
  };
});

vi.mock("@/hooks/sandboxes/use-staged-send-sign-in-check", () => ({
  useStagedSendSignInCheck: () => ({
    check: () => null,
    beforeSend: () => Promise.resolve(null),
  }),
}));

vi.mock("@/hooks/providers/use-providers-list-query", () => ({
  useProvidersListForClient: () => ({
    status: "pending",
    data: undefined,
    isStale: true,
    fetchStatus: "idle",
  }),
}));

vi.mock("@/components/home/hooks/use-composer-toolbar-store", () => {
  type ToolbarAccount = {
    readonly harnessId: string;
    readonly profileId: string;
  };
  type ToolbarSelection = {
    readonly harnessId: string;
    readonly modelSlug: string;
    readonly profileId: string | null;
  };
  type ToolbarMockState = {
    readonly accountChosen: boolean;
    readonly defaultAccount: ToolbarAccount | null;
    readonly setAccountChosen: (chosen: boolean) => void;
    readonly setDefaultAccount: (account: ToolbarAccount | null) => void;
    readonly ultracode: boolean;
    readonly selection: ToolbarSelection;
    readonly values: {
      readonly selection: ToolbarSelection;
      readonly ultracode?: boolean;
      readonly permission?: string;
      readonly reasoning?: string;
      readonly serviceTier?: string;
    };
    readonly selectedModel: ModelOption | null;
    readonly permission: string;
    readonly reasoning: string;
    readonly serviceTier: string;
    readonly agentMode: string;
    readonly catalog: {
      readonly hostId?: string | null;
      readonly harnesses: ReadonlyArray<string> | undefined;
      readonly modelsLoaded?: boolean;
      readonly modelsHarnessId?: string;
      readonly modelsProfileId?: string | null;
      readonly models?: ReadonlyArray<never>;
      readonly modelsFailed?: boolean;
    };
  };
  const emptyDefaultAccount: ToolbarAccount | null = null;
  const toolbarStore = createStore<ToolbarMockState>((set, get) => ({
    accountChosen: false,
    defaultAccount: emptyDefaultAccount,
    setAccountChosen: (chosen: boolean) => {
      const state = get();
      const rawSelection = state.values.selection;
      const defaultAccount = state.defaultAccount;
      const defaultApplies =
        !chosen &&
        defaultAccount !== null &&
        rawSelection.profileId === null &&
        rawSelection.harnessId === defaultAccount.harnessId &&
        state.selection.harnessId === defaultAccount.harnessId;
      let presentedSelection = state.selection;
      if (defaultApplies) {
        presentedSelection = {
          ...state.selection,
          profileId: defaultAccount.profileId,
        };
      } else if (
        defaultAccount !== null &&
        state.selection.profileId === defaultAccount.profileId
      ) {
        presentedSelection = {
          ...state.selection,
          profileId: rawSelection.profileId,
        };
      }
      set({
        accountChosen: chosen,
        selection: presentedSelection,
      });
    },
    setDefaultAccount: (
      account: {
        readonly harnessId: string;
        readonly profileId: string;
      } | null,
    ) => {
      const state = get();
      const rawSelection = state.values.selection;
      const defaultApplies =
        !state.accountChosen &&
        account !== null &&
        rawSelection.profileId === null &&
        rawSelection.harnessId === account.harnessId &&
        state.selection.harnessId === account.harnessId;
      let presentedSelection = state.selection;
      if (defaultApplies) {
        presentedSelection = {
          ...state.selection,
          profileId: account.profileId,
        };
      } else if (
        state.defaultAccount !== null &&
        state.selection.profileId === state.defaultAccount.profileId
      ) {
        presentedSelection = {
          ...state.selection,
          profileId: rawSelection.profileId,
        };
      }
      set({
        defaultAccount: account,
        selection: presentedSelection,
      });
    },
    ultracode: false,
    selection: {
      harnessId: "claude",
      modelSlug: "claude-sonnet",
      profileId: null,
    },
    values: {
      selection: {
        harnessId: "claude",
        modelSlug: "claude-sonnet",
        profileId: null,
      },
    },
    // No catalog answered: this suite stages no sandbox to hand off.
    catalog: { hostId: null, harnesses: undefined, modelsLoaded: false },
    selectedModel: testState.seededModel,
    permission: "supervised",
    reasoning: "medium",
    serviceTier: "",
    agentMode: "regular",
  }));
  return { useComposerToolbarStore: () => toolbarStore };
});

vi.mock("@/components/home/hooks/use-landing-composer-actions", () => ({
  useLandingComposerActions: () => ({
    submit: vi.fn(),
    admitIntroDraft: () => null,
  }),
}));

vi.mock("@/providers/use-runner-host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/providers/use-runner-host")>()),
  useRunnerHost: () => ({
    fileDrops: {
      resolveDroppedFilePaths: () => Promise.resolve([]),
      copyDroppedFilePaths: (paths: readonly string[]) =>
        Promise.resolve(paths),
    },
  }),
}));

vi.mock("@/hooks/composer/use-landing-composer-paste", () => ({
  useLandingComposerPaste: () => ({
    onPaste: vi.fn(),
    onDrop: vi.fn(),
    onDragOver: vi.fn(),
    onDragEnter: vi.fn(),
    onDragLeave: vi.fn(),
    attachImageFiles: vi.fn(),
    isDraggingFiles: false,
    isIngestingImages: false,
  }),
  pastedComposerImagesToFiles: vi.fn(() => ({ files: [], droppedCount: 0 })),
}));

vi.mock("@/hooks/workspace/use-resolved-workspace-folders-query", () => ({
  useResolvedWorkspaceFolders: () => ({ folders: [], isLoading: false }),
}));

vi.mock("@/components/epic-canvas/renderers/opening-chat-view", () => ({
  OpeningChatView: (props: { readonly status: ReactNode }) => props.status,
}));
vi.mock("@/lib/composer/workspace-composer-availability", () => ({
  deriveFolderlessAllowedWorkspaceAvailability: () => ({
    disabledHint: null,
  }),
  workspaceComposerCanStart: () => true,
}));

vi.mock("@/components/home/composer/surface-activity-hooks", () => ({
  useListActivity: (active: boolean) => ({
    enabled: active,
    subscribed: active,
  }),
  useSurfaceActivity: () => testState.surfaceActive,
}));
vi.mock("@/components/chat/composer/picker/use-composer-picker-items", () => ({
  useComposerPickerItems: () => undefined,
}));
vi.mock("@/hooks/composer/use-workspace-mention-roots", () => ({
  useLandingComposerMentionRoots: () => [],
  useLandingRunWorkingDirectory: () => null,
}));
vi.mock("@/hooks/composer/use-composer-dictation", () => ({
  useComposerDictation: () => ({
    dictationControl: null,
    dictationPreparing: null,
  }),
}));
vi.mock("@/hooks/composer/use-landing-image-fetcher", () => ({
  useLandingImageFetcher: () => vi.fn(),
}));
vi.mock("@/hooks/epic/use-epic-create-mutation", () => ({
  useEpicCreateForClient: () => ({ isPending: false }),
}));
// The composer resolves its placement (pin ?? effective) through this
// one hook. These suites are about paste/gating/banner behaviour, not
// selection derivation, so it is stubbed at that single boundary - the same
// treatment the other host-backed hooks above get.
vi.mock("@/hooks/host/use-composer-placement", () => ({
  useComposerPlacement: () => {
    const target = {
      resolvedHostId: "host-test",
      client: null,
      hostLabel: "Local",
      isPinned: false,
      namedHostDead: false,
    };
    return {
      pin: {
        selection: null,
        setSelection: () => undefined,
        resolvedHostId: "host-test",
        isPinned: false,
        latchOnFirstUse: () => undefined,
      },
      target,
      submitTarget: target,
      hostLabelFor: () => "Local",
    };
  },
}));

// The staged sandbox's send reads the account and the catalogue; this suite
// has no auth runtime.
vi.mock("@/hooks/auth/use-auth-user-query", () => ({
  useAuthUser: () => ({ data: null }),
}));
vi.mock(
  "@/hooks/sandboxes/use-sandbox-catalogue-query",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/sandboxes/use-sandbox-catalogue-query")
    >()),
    useSandboxCatalogue: () => ({ data: null }),
  }),
);
// The setup line prices a resting sandbox from the account's list.
vi.mock("@/hooks/sandboxes/use-sandbox-list-query", () => ({
  useSandboxList: () => ({ data: undefined }),
}));

vi.mock("@/lib/host", () => ({
  useHostBinding: () => null,
  useHostClient: () => null,
  // The staged send's terminal launcher reads the new host's row.
  useHostDirectory: () => ({
    findById: () => null,
    onChange: () => ({ dispose: () => undefined }),
  }),
  // The SPINE, a separate export.
  useHostRuntimeClient: () => null,
}));

function profile(
  profileId: string,
  kind: "ambient" | "managed",
): ProviderProfile {
  return {
    profileId,
    enabled: true,
    kind,
    authType: "oauth",
    label: profileId,
    auth: {
      status: "authenticated",
      badgeText: null,
      label: null,
      detail: null,
    },
    identity: null,
    usageUpdatedAt: null,
    rateLimitStatus: "near_limit",
    rateLimitLimitedScopes: null,
    duplicateOfProfileId: null,
    accentColor: null,
    ambientDriftNotice: null,
  };
}

function renderLandingComposer(): RenderResult {
  return render(
    <LandingComposer
      draftId={null}
      pendingCreateId={null}
      initialSettings={null}
      workspaceControls={() => null}
    />,
  );
}

// `useDraftAuthorityControl` no longer claims anything (the fork rule is a
// synchronous local re-key, no host RPC) - the Query client here is kept
// for the other host-RPC hooks `LandingComposer` still uses. Shadows RTL's
// `render` so each case below keeps reading as a plain render.
function render(ui: ReactElement): RenderResult {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return renderComponent(ui, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    ),
  });
}

afterEach(() => {
  cleanup();
  testState.prompt = { kind: "hidden", dismiss: vi.fn() };
  testState.promptArgs = null;
  testState.bannerProps = null;
  testState.commitProfileSelection.mockClear();
  testState.surfaceActive = true;
});

describe("LandingComposer rate-limit banner wiring", () => {
  it("mounts nothing while the shared prompt hook reports hidden", () => {
    renderLandingComposer();
    expect(screen.queryByTestId("rate-limit-banner")).toBeNull();
  });

  it("mounts the banner flush above the composer with full state parity minus the task checkbox", () => {
    const current = profile("profile-a", "managed");
    const other = profile("profile-b", "managed");
    const dismiss = vi.fn();
    testState.prompt = {
      kind: "visible",
      warningKey: "warning-key-1",
      providerId: "claude-code",
      severity: "near_limit",
      limitedFamilies: [],
      current,
      profiles: [current, other],
      destinations: [
        { profile: other, profileId: "profile-b", selectable: true },
      ],
      primaryTarget: {
        profile: other,
        profileId: "profile-b",
        selectable: true,
      },
      probeTarget: null,
      dismiss,
    };

    renderLandingComposer();

    expect(screen.getByTestId("rate-limit-banner")).toBeTruthy();
    const bannerProps = testState.bannerProps;
    if (bannerProps === null) throw new Error("expected banner props");
    // Task-wide checkbox is never wired: affectedChatCount is fixed at 0.
    expect(bannerProps.affectedChatCount).toBe(0);
    // Landing has no tab, but it does have a PLACEMENT: the
    // usage sidecar / R-key refresh must resolve to the composer's own
    // resolved host - the machine the turn will run on - not to whichever
    // host the window happens to be bound to.
    expect(bannerProps.runTargetHostId).toBe("host-test");
    expect(bannerProps.probeTarget).toBeNull();

    bannerProps.onSwitchProfile("profile-b");
    expect(testState.commitProfileSelection).toHaveBeenCalledTimes(1);
    expect(testState.commitProfileSelection.mock.calls[0][1]).toBe("profile-b");

    // Never wired to anything that could switch other chats/tasks.
    expect(() => bannerProps.onSwitchProfileForTask("profile-b")).not.toThrow();
    expect(testState.commitProfileSelection).toHaveBeenCalledTimes(1);

    bannerProps.onDismiss();
    expect(dismiss).toHaveBeenCalledTimes(1);
  });

  it("scopes the prompt hook to the landing toolbar's live selection and default-host client", () => {
    renderLandingComposer();
    const args = testState.promptArgs;
    if (args === null) throw new Error("expected prompt args");
    expect(args.harnessId).toBe("claude");
    expect(args.profileId).toBeNull();
    expect(args.selectedModel).toBe(testState.seededModel);
    expect(args.client).toBeNull();
    expect(args.active).toBe(true);
  });

  it("deactivates the prompt hook when the landing surface is not active", () => {
    testState.surfaceActive = false;
    renderLandingComposer();
    expect(testState.promptArgs?.active).toBe(false);
  });
});
