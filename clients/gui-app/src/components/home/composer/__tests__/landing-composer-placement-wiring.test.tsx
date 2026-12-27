import {
  act,
  cleanup,
  render as renderComponent,
  screen,
  type RenderResult,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComposerBodyProps } from "@/components/home/composer/composer-body";
import { LANDING_COMPOSER_EDITOR_CLASSNAME } from "@/components/home/composer/composer-editor-classnames";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import { createComposerEditorIncarnation } from "@/lib/composer/composer-editor-incarnation";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { LandingPlacementTarget } from "@/lib/composer/landing-placement";
import type { WorktreeIntent } from "@traycer/protocol/host/worktree-schemas";
import {
  readStagedWorktreeIntent,
  stagedWorktreeIntentRevision,
  useWorktreeIntentStagingStore,
  type WorktreeStagingKey,
} from "@/stores/worktree/worktree-intent-staging-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import { landingDraftOwnSurfaceKey } from "@/stores/host/surface-host-selection-store";
import { LandingComposer } from "@/components/home/composer/landing-composer";

/**
 * The landing composer must hand its actions the FROZEN
 * submit target, not the mutable read one.
 *
 * `useComposerPlacement` freezing the client is worthless if the composer
 * passes the other target - and that swap is a one-word edit with no type
 * error, because both fields are `LandingPlacementTarget`. Nothing else in the
 * suite notices it: every single-RPC path behaves identically, and only a
 * derivation move between two awaits of the terminal chain tells them apart.
 * So the wiring itself is what gets pinned here.
 */

const DIRTY_CONTENT: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "hi" }] }],
};

const READ_TARGET: LandingPlacementTarget = {
  resolvedHostId: "host-a",
  client: null,
  hostLabel: "read-client-target",
  isPinned: false,
  namedHostDead: false,
};

const SUBMIT_TARGET: LandingPlacementTarget = {
  resolvedHostId: "host-a",
  client: null,
  hostLabel: "frozen-submit-target",
  isPinned: false,
  namedHostDead: false,
};

/** A per-machine choice: exactly the state G4 must not carry across hosts. */
const STAGED_INTENT: WorktreeIntent = {
  entries: [
    {
      kind: "local",
      workspacePath: "/repo",
      repoIdentifier: null,
      isPrimary: true,
    },
  ],
};

const PREVIOUS_HOST_SLOT: WorktreeStagingKey = {
  surface: "landing",
  hostId: "host-a",
  draftId: null,
};

// The composer's mutable READ target, for the §54-notice suite below: the
// `useComposerPlacement` mock reads this on every call, so mutating it and
// forcing a re-render is how a test presents a DIFFERENT resolved host to an
// already-mounted composer. A plain top-level `let` (not `vi.hoisted`, unlike
// `testState`) because it is assigned from `READ_TARGET`, itself a `const`
// declared below the imports - referencing it from a `vi.hoisted` factory
// (which runs hoisted above every other module-level statement) would hit the
// TDZ. Safe here because `vi.mock` factories are only ever CALLED lazily, at
// the point React first invokes the mocked hook - long after this module's
// top-level code, including this assignment, has finished running.
let landingTarget: LandingPlacementTarget = READ_TARGET;

const testState = vi.hoisted(() => ({
  editorClassName: null as string | null,
  bodySubmit: null as (() => void) | null,
  installEditor: null as (() => void) | null,
  snapshot: null as (() => void) | null,
  ingesting: false,
  createPending: false,
  pasteDisabled: false,
  /** The `pathsReachTarget` the composer handed `useLandingComposerPaste`. */
  pastePathsReachTarget: null as boolean | null,
  resolvingPaths: false,
  runPendingImageJob: null as
    | ((job: (signal: AbortSignal) => Promise<void>) => void)
    | null,
  /** The target `useLandingComposerActions` was actually constructed with. */
  actionsTarget: null as { readonly hostLabel: string } | null,
  /** The host picked on the Start page, or `null` while the rule answers. */
  pickedHostId: null as string | null,
  /** The hosts the directory has a row for. */
  listedHostIds: new Set<string>(),
  // `pin.isPinned` varies INDEPENDENTLY of `followsEffective` - a deposed pin
  // is the case where both are `true` at once (the pin survives death;
  // `honoredSelection` going null is what makes it follow). Fixed `true` by
  // default so the deposed-pin arm below is the realistic shape, not a case
  // `isPinned` would never actually take.
  composerIsPinned: true,
  namedDraftHostId: null as string | null,
  poolUnavailable: false,
  poolAvailabilityReads: [] as Array<string | null>,
  placementInputs: [] as Array<string | null>,
  /**
   * The placement refusal `useLandingComposerActions().submit` hands back - `null`
   * for a create that goes through, `{message}` for a submit-time refusal.
   * Real refusal DERIVATION (`resolveLandingPlacement`) has its own unit
   * suite; this file only needs to pin that the composer's `hostNotice` slot
   * reacts correctly to whatever `actions.submit` returns.
   */
  submitRefusal: null as { readonly message: string } | null,
  /** Every argument object `LandingComposer` handed `useComposerPickerItems`. */
  pickerCalls: [] as Array<{
    readonly harnessId: string;
    readonly profileId: string | null;
    readonly isActive: boolean;
    readonly agentSkills: object | null;
  }>,
  /** The real zustand store behind the mocked `useComposerToolbarStore`. */
  toolbarStore: null as {
    readonly setState: (patch: {
      readonly selection: {
        readonly harnessId: string;
        readonly modelSlug: string;
        readonly profileId: string | null;
      };
    }) => void;
  } | null,
}));

vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { hostOptionsFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  const options = hostOptionsFixture({ hosts: [] });
  return { useHostOptions: () => options };
});

// The G4 toast, mocked so these tests assert the composer's decision to fire
// it (and with what label) rather than sonner's internals.
const toastMocks = vi.hoisted(() => ({
  toastRepointedStagingReset: vi.fn<(hostLabel: string) => void>(),
}));
vi.mock("@/lib/composer/repointed-staging-toast", () => ({
  toastRepointedStagingReset: toastMocks.toastRepointedStagingReset,
}));

vi.mock("@/components/home/composer/composer-body", async () => {
  const React = await import("react");
  return {
    ComposerBody: (props: ComposerBodyProps) => {
      testState.editorClassName = props.editorClassName;
      testState.bodySubmit = props.onSubmit;
      testState.installEditor = () => {
        props.editorRef.current = editorHandle();
      };
      // Drives `handleDocumentChange` so a §54-notice test can make
      // `hasSubmittableContent` true without a real editor mount - the same
      // seam `landing-composer-submit-gate.test.tsx` uses.
      testState.snapshot = () => {
        props.onDocumentChange(DIRTY_CONTENT, { from: 1, to: 1 });
      };
      // Renders `topBanner` for real (unlike every other prop here) so the
      // G4 tests below can assert on `ComposerHostNotice`'s actual DOM output
      // instead of reaching into component-internal state.
      return React.createElement("div", null, props.topBanner);
    },
  };
});

vi.mock("@/hooks/host/use-composer-placement", () => ({
  useComposerPlacement: (namedHostId: string | null) => {
    testState.placementInputs.push(namedHostId);
    return {
      pin: {
        selection: testState.pickedHostId,
        setSelection: () => undefined,
        resolvedHostId: landingTarget.resolvedHostId,
        readResolvedHostId: () => landingTarget.resolvedHostId,
        isPinned: testState.composerIsPinned,
        latchOnFirstUse: () => undefined,
      },
      // Read fresh on every call (not captured once) so a test can mutate
      // `landingTarget` and force a re-render to present a different resolved
      // host to an already-mounted composer - see the §54-notice suite below.
      target: landingTarget,
      submitTarget: SUBMIT_TARGET,
      hostLabelFor: () => "Studio Mac",
      followsEffective: false,
      nothingCanTake: false,
      named: false,
      placedByRule: false,
    };
  },
}));

vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: (hostId: string | null) =>
    hostId !== null && testState.listedHostIds.has(hostId) ? { hostId } : null,
}));

vi.mock("@/hooks/host/use-pool-computer-unavailable", () => ({
  usePoolComputerUnavailable: (hostId: string | null) => {
    testState.poolAvailabilityReads.push(hostId);
    return testState.poolUnavailable;
  },
}));

vi.mock("@/components/home/hooks/use-landing-composer-actions", () => ({
  useLandingComposerActions: (target: { readonly hostLabel: string }) => {
    testState.actionsTarget = target;
    return {
      submit: () => testState.submitRefusal,
      admitIntroDraft: () => null,
    };
  },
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
    createDraft: vi.fn(() => "draft-for-test"),
    // handleSnapshot's unbound-create branch now calls createDraftWithId
    // (reusing a pre-minted pendingCreateId when present) rather than
    // createDraft directly.
    createDraftWithId: vi.fn(() => "draft-for-test"),
    restoreDraftWorkspaceForHost: vi.fn(),
    settleDraftPlacement: vi.fn(),
    setDraftContent: vi.fn(),
  };
  // A store API, not just a selector hook: the landing composer also reads
  // it through `useStoreWithEqualityFn` (its returned sandbox).
  const useLandingDraftStore = Object.assign(
    (selector: (value: typeof state) => unknown) => selector(state),
    { getState: () => state, subscribe: () => () => undefined },
  );
  return {
    useLandingDraftStore,
    // No draft in this suite was opened for a host.
    useLandingDraftNamedHostId: () => testState.namedDraftHostId,
    // Off desktop no draft holds an account-scoped run selection.
    useLandingDraftRunSelection: () => null,
  };
});

vi.mock("@/stores/composer/composer-run-settings-store", () => {
  const state = {
    globalLastRunSettings: null,
    setGlobalRunSettings: vi.fn(),
    // The imperative draft-mint path (`handleDocumentChange`) reads this
    // directly off `getState()`, not through the selector hook below - the
    // §54-notice suite exercises that path (it types content), which
    // `landing-composer-submit-gate.test.tsx` already required this for.
    getGlobalRunSettings: () => null,
  };
  const selectGlobalLastRunSettings = () => null;
  const useComposerRunSettingsStore = Object.assign(
    (selector: (value: typeof state) => unknown) => selector(state),
    { getState: () => state },
  );
  return {
    useComposerRunSettingsStore,
    selectGlobalLastRunSettings,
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

vi.mock("@/components/home/hooks/use-composer-toolbar-store", async () => {
  const { createStore } = await import("zustand/vanilla");
  interface ToolbarMockState {
    readonly accountChosen: boolean;
    readonly defaultAccount: {
      readonly harnessId: string;
      readonly profileId: string;
    } | null;
    readonly setAccountChosen: (chosen: boolean) => void;
    readonly setDefaultAccount: (
      account: {
        readonly harnessId: string;
        readonly profileId: string;
      } | null,
    ) => void;
    readonly selectedModel: null;
    readonly values: {
      readonly selection: {
        readonly harnessId: string;
        readonly modelSlug: string;
        readonly profileId: string | null;
      };
    };
    readonly selection: {
      readonly harnessId: string;
      readonly modelSlug: string;
      readonly profileId: string | null;
    };
    readonly permission: string;
    readonly reasoning: string;
    readonly serviceTier: string;
    readonly agentMode: string;
    readonly catalog: {
      readonly hostId: string | null;
      readonly harnesses: readonly unknown[] | undefined;
      readonly modelsLoaded: boolean;
    };
  }
  const toolbarStore = createStore<ToolbarMockState>((set, get) => ({
    accountChosen: false,
    defaultAccount: null,
    setAccountChosen: (chosen) => {
      const state = get();
      const rawSelection = state.values.selection;
      const account = state.defaultAccount;
      const defaultApplies =
        !chosen &&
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
        account !== null &&
        state.selection.profileId === account.profileId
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
    setDefaultAccount: (account) => {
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
    selectedModel: null,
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
    permission: "supervised",
    reasoning: "medium",
    serviceTier: "",
    agentMode: "regular",
  }));
  testState.toolbarStore = toolbarStore;
  return { useComposerToolbarStore: () => toolbarStore };
});

vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({
    fileDrops: {
      resolveDroppedFilePaths: () => Promise.resolve([]),
      copyDroppedFilePaths: (paths: readonly string[]) =>
        Promise.resolve(paths),
    },
  }),
}));

/** This renderer's own host id, which the composer compares its placement host with. */
const localHost = vi.hoisted(() => ({ id: null as string | null }));
vi.mock("@/hooks/host/use-reactive-local-host-id", () => ({
  useReactiveLocalHostId: () => localHost.id,
}));

vi.mock("@/hooks/composer/use-landing-composer-paste", async (importActual) => {
  const actual =
    await importActual<
      typeof import("@/hooks/composer/use-landing-composer-paste")
    >();
  return {
    ...actual,
    useLandingComposerPaste: (params: {
      readonly disabled: boolean;
      readonly pathsReachTarget: boolean;
    }) => {
      testState.pasteDisabled = params.disabled;
      testState.pastePathsReachTarget = params.pathsReachTarget;
      // Mirror runPendingImageJob → isIngestingImages so submit gating covers
      // the in-place paste path (not the deleted attach-at-anchor path).
      const runPendingImageJob = (
        job: (signal: AbortSignal) => Promise<void>,
      ) => {
        testState.ingesting = true;
        const controller = new AbortController();
        void job(controller.signal).finally(() => {
          testState.ingesting = false;
        });
      };
      testState.runPendingImageJob = runPendingImageJob;
      return {
        onPaste: vi.fn(),
        onDrop: vi.fn(),
        onDragOver: vi.fn(),
        onDragEnter: vi.fn(),
        onDragLeave: vi.fn(),
        attachImageFiles: vi.fn(),
        runPendingImageJob,
        isDraggingFiles: false,
        dragOverlayVariant: null,
        isIngestingImages: testState.ingesting,
        isResolvingFilePaths: testState.resolvingPaths,
      };
    },
  };
});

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
  useSurfaceActivity: () => true,
}));
vi.mock("@/components/chat/composer/picker/use-composer-picker-items", () => ({
  useComposerPickerItems: (params: {
    readonly harnessId: string;
    readonly profileId: string | null;
    readonly isActive: boolean;
    readonly agentSkills: object | null;
  }) => {
    testState.pickerCalls.push({
      agentSkills: params.agentSkills,
      harnessId: params.harnessId,
      profileId: params.profileId,
      isActive: params.isActive,
    });
  },
}));
vi.mock("@/hooks/composer/use-workspace-mention-roots", () => ({
  useLandingComposerMentionRoots: () => [],
  useLandingRunWorkingDirectory: () => null,
}));
vi.mock("@/hooks/providers/use-provider-pack-gate", () => ({
  // Same treatment as `use-composer-dictation` above: a host-backed readiness
  // hook stubbed to its "nothing to report" answer so these gate tests stay
  // about the gate they name. `blocked: false` is also the hook's real
  // fail-open answer before `providers.list` resolves.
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
  useEpicCreateForClient: () => ({ isPending: testState.createPending }),
}));
// Nothing is staged in this suite: the staged send takes no submit.
vi.mock(
  "@/components/composer/use-staged-sandbox-send",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/composer/use-staged-sandbox-send")
      >();
    return {
      useStagedSandboxSend: () => ({
        intercept: () => false,
        preparation: null,
        line: null,
      }),
      useStagedSandboxHandoff: () => undefined,
      useOpenLandingStagedTerminal: () => vi.fn(),
      stagedHandoffRetryBusy: actual.stagedHandoffRetryBusy,
    };
  },
);
vi.mock("@/lib/host", () => ({
  useHostBinding: () => null,
  useHostClient: () => null,
  // The SPINE, a separate export.
  useHostRuntimeClient: () => null,
}));
vi.mock(
  "@/components/chat/composer/use-profile-rate-limit-switch-prompt",
  () => ({
    useProfileRateLimitSwitchPrompt: () => ({
      kind: "hidden",
      dismiss: vi.fn(),
    }),
  }),
);
vi.mock("@/hooks/providers/use-refresh-providers-list-on-turn", () => ({
  useRefreshProvidersListOnTurn: () => undefined,
}));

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
  testState.actionsTarget = null;
  testState.editorClassName = null;
  testState.bodySubmit = null;
  testState.installEditor = null;
  testState.snapshot = null;
  testState.pickedHostId = null;
  testState.listedHostIds = new Set();
  useStagedSandboxStore.setState({ bySurface: {} });
  testState.composerIsPinned = true;
  testState.namedDraftHostId = null;
  testState.poolUnavailable = false;
  testState.poolAvailabilityReads = [];
  testState.placementInputs = [];
  testState.submitRefusal = null;
  testState.pickerCalls = [];
  testState.pastePathsReachTarget = null;
  localHost.id = null;
  testState.toolbarStore?.setState({
    selection: {
      harnessId: "claude",
      modelSlug: "claude-sonnet",
      profileId: null,
    },
  });
  landingTarget = READ_TARGET;
  useWorktreeIntentStagingStore.getState().resetForTests();
  toastMocks.toastRepointedStagingReset.mockReset();
});

function editorHandle(): ComposerPromptEditorHandle {
  const editorIncarnation = createComposerEditorIncarnation();
  return {
    isReady: () => true,
    getEditorIncarnation: () => editorIncarnation,
    hasFocus: () => false,
    focus: () => undefined,
    focusAtEnd: () => undefined,
    getJSON: () => DIRTY_CONTENT,
    isEmpty: () => false,
    clear: () => undefined,
    setContent: () => undefined,
    syncContent: () => undefined,
    projectHostDraft: () => true,
    resetContent: () => undefined,
    insertFileAttachment: () => false,
    settleFileAttachment: () => false,
    insertImageAttachments: () => undefined,
    insertMentionAttachment: () => false,
    beginPathInsertion: () => null,
    rewriteImageAttachmentHashById: () => false,
    removeImageAttachmentById: () => undefined,
    insertDictatedText: () => undefined,
    insertPlainText: () => undefined,
    draftGeneration: () => 0,
    dismissActiveSuggestion: () => false,
  };
}

describe("landing composer placement wiring", () => {
  it("keeps a named-host landing draft on its box while that host is offline and when it becomes ready", () => {
    testState.namedDraftHostId = "computer-a";
    testState.poolUnavailable = true;
    landingTarget = { ...READ_TARGET, resolvedHostId: "computer-a" };

    const view = render(
      <LandingComposer
        draftId="named-draft"
        pendingCreateId="pending-1"
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );

    expect(testState.poolAvailabilityReads).toContain("computer-a");
    expect(testState.editorClassName).toBe(LANDING_COMPOSER_EDITOR_CLASSNAME);
    expect(
      screen.queryByRole("button", { name: "Start a sandbox" }),
    ).toBeNull();

    testState.poolUnavailable = false;
    view.rerender(
      <LandingComposer
        draftId="named-draft"
        pendingCreateId="pending-1"
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );

    expect(testState.editorClassName).toBe(LANDING_COMPOSER_EDITOR_CLASSNAME);
    expect(testState.placementInputs).toContain("computer-a");
  });

  it("constructs its actions with the FROZEN submit target", () => {
    render(
      <LandingComposer
        draftId={null}
        pendingCreateId="pending-1"
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );

    // Identity, not shape: the two targets differ only in their client, so an
    // equality check on fields would pass for either one.
    expect(testState.actionsTarget).toBe(SUBMIT_TARGET);
    expect(testState.actionsTarget).not.toBe(READ_TARGET);
  });

  it("passes only the shared landing editor classname", () => {
    render(
      <LandingComposer
        draftId={null}
        pendingCreateId="pending-1"
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );

    expect(testState.editorClassName).toBe(LANDING_COMPOSER_EDITOR_CLASSNAME);
  });
});

describe("landing composer forwards the selected toolbar profile to the picker hooks", () => {
  it("hands useComposerPickerItems the toolbar store's profile and follows an A -> B selection change", () => {
    testState.toolbarStore?.setState({
      selection: {
        harnessId: "claude",
        modelSlug: "claude-sonnet",
        profileId: "profile-a",
      },
    });
    render(
      <LandingComposer
        draftId={null}
        pendingCreateId="pending-1"
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );

    const last = () => testState.pickerCalls.at(-1);
    expect(last()).toMatchObject({
      harnessId: "claude",
      profileId: "profile-a",
    });
    // A render that forwarded no profile (or null) must not have happened.
    expect(
      testState.pickerCalls.every((call) => call.profileId === "profile-a"),
    ).toBe(true);

    act(() => {
      testState.toolbarStore?.setState({
        selection: {
          harnessId: "claude",
          modelSlug: "claude-sonnet",
          profileId: "profile-b",
        },
      });
    });

    expect(last()).toMatchObject({
      harnessId: "claude",
      profileId: "profile-b",
    });
  });
});

describe("landing composer names no chat to the picker hooks", () => {
  it("asks for no agent's skills, a start page being in no task", () => {
    render(
      <LandingComposer
        draftId={null}
        pendingCreateId="pending-1"
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );

    expect(testState.pickerCalls.at(-1)?.agentSkills).toBeNull();
  });
});

describe("landing composer G4 re-point", () => {
  it("keeps older host picks when the first effective host appears for a mounted draft", () => {
    landingTarget = { ...READ_TARGET, resolvedHostId: null };
    const draftId = "draft-1";
    const savedHostSlot = { ...PREVIOUS_HOST_SLOT, draftId };
    const olderHostSlot = { ...PREVIOUS_HOST_SLOT, hostId: "host-z", draftId };
    const unresolvedHostSlot = {
      ...PREVIOUS_HOST_SLOT,
      hostId: null,
      draftId,
    };
    const view = render(
      <LandingComposer
        draftId={draftId}
        pendingCreateId="pending-1"
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );

    // Seed the saved-draft picks while this following composer still has no
    // effective host.
    const staging = useWorktreeIntentStagingStore.getState();
    staging.setIntent(savedHostSlot, STAGED_INTENT);
    staging.setIntent(olderHostSlot, STAGED_INTENT);
    staging.setIntent(unresolvedHostSlot, STAGED_INTENT);

    landingTarget = { ...READ_TARGET, resolvedHostId: "host-b" };
    view.rerender(
      <LandingComposer
        draftId={draftId}
        pendingCreateId="pending-1"
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );
    expect(readStagedWorktreeIntent(savedHostSlot)).toEqual(STAGED_INTENT);
    expect(readStagedWorktreeIntent(olderHostSlot)).toEqual(STAGED_INTENT);
    expect(readStagedWorktreeIntent(unresolvedHostSlot)).toEqual(STAGED_INTENT);
    expect(toastMocks.toastRepointedStagingReset).not.toHaveBeenCalled();
  });

  function mountOn(hostId: string, draftId: string | null) {
    landingTarget = { ...READ_TARGET, resolvedHostId: hostId };
    // A new element per render: React skips one it has already drawn.
    const element = () => (
      <LandingComposer
        draftId={draftId}
        pendingCreateId="pending-1"
        initialSettings={null}
        workspaceControls={() => null}
      />
    );
    const view = render(element());
    return {
      moveTo: (next: string) => {
        landingTarget = { ...READ_TARGET, resolvedHostId: next };
        act(() => {
          view.rerender(element());
        });
      },
    };
  }

  it("clears only the departed host's pick when the rule moves the composer, and says so once", () => {
    const draftId = "draft-1";
    const previousHostSlot = { ...PREVIOUS_HOST_SLOT, draftId };
    const nextHostSlot = { ...PREVIOUS_HOST_SLOT, hostId: "host-b", draftId };
    const olderHostSlot = { ...PREVIOUS_HOST_SLOT, hostId: "host-z", draftId };
    const staging = useWorktreeIntentStagingStore.getState();
    staging.setIntent(previousHostSlot, STAGED_INTENT);
    staging.setIntent(nextHostSlot, STAGED_INTENT);
    staging.setIntent(olderHostSlot, STAGED_INTENT);
    const page = mountOn("host-a", draftId);

    page.moveTo("host-b");

    expect(readStagedWorktreeIntent(previousHostSlot)).toBeNull();
    expect(readStagedWorktreeIntent(nextHostSlot)).toEqual(STAGED_INTENT);
    expect(readStagedWorktreeIntent(olderHostSlot)).toEqual(STAGED_INTENT);
    expect(toastMocks.toastRepointedStagingReset).toHaveBeenCalledTimes(1);
    expect(toastMocks.toastRepointedStagingReset).toHaveBeenCalledWith(
      "Studio Mac",
    );
    // The inline notice slot is `refused`-only now; a re-point is a toast.
    expect(screen.queryByTestId("composer-host-notice")).toBeNull();
  });

  it("stays silent when an automatic move finds nothing staged", () => {
    const revision = stagedWorktreeIntentRevision(PREVIOUS_HOST_SLOT);
    const page = mountOn("host-a", null);

    page.moveTo("host-b");

    expect(stagedWorktreeIntentRevision(PREVIOUS_HOST_SLOT)).toBe(revision);
    expect(toastMocks.toastRepointedStagingReset).not.toHaveBeenCalled();
  });

  it("keeps what each host has staged when the person picks another host", () => {
    useWorktreeIntentStagingStore
      .getState()
      .setIntent(PREVIOUS_HOST_SLOT, STAGED_INTENT);
    const page = mountOn("host-a", null);

    testState.pickedHostId = "host-b";
    page.moveTo("host-b");

    expect(readStagedWorktreeIntent(PREVIOUS_HOST_SLOT)).toEqual(STAGED_INTENT);
    expect(toastMocks.toastRepointedStagingReset).not.toHaveBeenCalled();
  });
});

describe("landing composer tells its draft where it is", () => {
  const draftId = "draft-1";
  const ownKey = landingDraftOwnSurfaceKey(draftId);
  const settle = () => useLandingDraftStore.getState().settleDraftPlacement;

  function mount() {
    const element = () => (
      <LandingComposer
        draftId={draftId}
        pendingCreateId="pending-1"
        initialSettings={null}
        workspaceControls={() => null}
      />
    );
    const view = render(element());
    return { redraw: () => act(() => view.rerender(element())) };
  }

  function stageSandbox(): void {
    act(() => {
      useStagedSandboxStore.getState().stage(ownKey, {
        kind: "new",
        configuration: { kind: "personal" },
        shape: {
          os: "linux",
          cpus: 2,
          memoryMb: 4_096,
          diskMb: 51_200,
          region: "us-east",
          idleMinutes: 30,
          destroyAfterRestingMinutes: 10_080,
        },
        name: "sandbox-test",
        wakeString: null,
      });
    });
  }

  beforeEach(() => {
    vi.mocked(settle()).mockClear();
    testState.listedHostIds = new Set(["host-a"]);
  });

  it("tells it once the host is listed", () => {
    mount();

    expect(settle()).toHaveBeenCalledTimes(1);
    expect(settle()).toHaveBeenCalledWith(draftId, {
      hostId: "host-a",
      byRule: false,
    });
  });

  it("waits while a sandbox is staged on the draft, and tells it when the stage ends", () => {
    stageSandbox();
    mount();
    expect(settle()).not.toHaveBeenCalled();

    act(() => {
      useStagedSandboxStore.getState().clear(ownKey);
    });

    expect(settle()).toHaveBeenCalledTimes(1);
  });

  it("waits while the host has no directory row, and tells it when the row arrives", () => {
    testState.listedHostIds = new Set();
    const page = mount();
    expect(settle()).not.toHaveBeenCalled();

    testState.listedHostIds = new Set(["host-a"]);
    page.redraw();

    expect(settle()).toHaveBeenCalledTimes(1);
  });
});

// A placement refusal names the placement it refused, so ANY
// change of the RESOLVED host retires it - a derivation move, or the picker
// writing a new pin. Real refusal DERIVATION has its own unit suite
// (`resolveLandingPlacement`); this only pins that the composer's own
// `hostNotice` slot reacts to a resolved-host change, whatever produced the
// refusal it is currently showing.
describe("landing composer clears a refused §54 notice on host change", () => {
  it("clears the notice once the resolved host moves, even to a placement that is itself usable", () => {
    landingTarget = {
      resolvedHostId: "host-b",
      client: null,
      hostLabel: "Build Box",
      isPinned: false,
      namedHostDead: false,
    };
    testState.submitRefusal = { message: "Build Box is not reachable." };
    const view = render(
      <LandingComposer
        draftId={null}
        pendingCreateId="pending-1"
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );
    // Make the content submittable so `handleSubmit` actually reaches
    // `actions.submit` instead of being gated out beforehand.
    testState.snapshot?.();
    view.rerender(
      <LandingComposer
        draftId={null}
        pendingCreateId="pending-1"
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );

    act(() => {
      testState.bodySubmit?.();
    });

    expect(screen.getByTestId("composer-host-notice").textContent).toContain(
      "Build Box is not reachable.",
    );

    // The resolved host moves to a DIFFERENT, itself-usable placement - the
    // point is that the notice clears on the move alone, not on whether the
    // new placement would also refuse.
    landingTarget = {
      resolvedHostId: "host-c",
      client: null,
      hostLabel: "Home Mac",
      isPinned: false,
      namedHostDead: false,
    };
    act(() => {
      view.rerender(
        <LandingComposer
          draftId={null}
          pendingCreateId="pending-1"
          initialSettings={null}
          workspaceControls={() => null}
        />,
      );
    });

    expect(screen.queryByTestId("composer-host-notice")).toBeNull();
  });

  it("P2 FIX - does not resurrect it on the way back: a sticky pin's A -> B -> A round trip leaves the refusal retired", () => {
    // A pin is a preference, not a binding: a surface whose pinned host dies
    // auto-follows and RETURNS when the host is usable again, so A -> B -> A
    // is an ordinary Tuesday rather than a corner case. Holding the refusal
    // beside the host it was raised for and rendering it whenever they match
    // would make that return re-open a stale alert with no submit in between -
    // hiding the notice instead of retiring it.
    landingTarget = {
      resolvedHostId: "host-b",
      client: null,
      hostLabel: "Build Box",
      isPinned: true,
      namedHostDead: false,
    };
    testState.submitRefusal = { message: "Build Box is not reachable." };
    const view = render(
      <LandingComposer
        draftId={null}
        pendingCreateId="pending-1"
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );
    testState.snapshot?.();
    view.rerender(
      <LandingComposer
        draftId={null}
        pendingCreateId="pending-1"
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );
    act(() => {
      testState.bodySubmit?.();
    });
    expect(screen.getByTestId("composer-host-notice").textContent).toContain(
      "Build Box is not reachable.",
    );

    const resolveTo = (hostId: string, hostLabel: string): void => {
      landingTarget = {
        resolvedHostId: hostId,
        client: null,
        hostLabel,
        isPinned: true,
        namedHostDead: false,
      };
      act(() => {
        view.rerender(
          <LandingComposer
            draftId={null}
            pendingCreateId="pending-1"
            initialSettings={null}
            workspaceControls={() => null}
          />,
        );
      });
    };

    // The pinned host goes away and the surface follows `effective`...
    resolveTo("host-c", "Home Mac");
    expect(screen.queryByTestId("composer-host-notice")).toBeNull();

    // ...and then comes back, which is what the pin's stickiness is FOR. The
    // refusal was retired on the first move, so there is nothing left to
    // resurrect.
    resolveTo("host-b", "Build Box");
    expect(screen.queryByTestId("composer-host-notice")).toBeNull();
  });
});

// A typed path means something only where the placement host's files are the
// ones the path names. The paste hook decides from this one flag; what it does
// with each answer is pinned beside it, in `use-landing-composer-paste-remote-files`.
describe("landing composer: do typed paths reach the placement host", () => {
  it.each([
    { local: "host-a", reaches: true, machine: "this machine" },
    { local: "host-elsewhere", reaches: false, machine: "another machine" },
    { local: null, reaches: false, machine: "no local host known" },
  ])(
    "hands its paste $reaches when the placement host is host-a and this renderer is on $machine",
    ({ local, reaches }) => {
      localHost.id = local;
      render(
        <LandingComposer
          draftId={null}
          pendingCreateId="pending-1"
          initialSettings={null}
          workspaceControls={() => null}
        />,
      );

      expect(testState.pastePathsReachTarget).toBe(reaches);
    },
  );

  it("hands its paste false when the placement has no host, even where this renderer knows none either", () => {
    localHost.id = null;
    landingTarget = { ...READ_TARGET, resolvedHostId: null };
    render(
      <LandingComposer
        draftId={null}
        pendingCreateId="pending-1"
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );

    expect(testState.pastePathsReachTarget).toBe(false);
  });

  it("follows the placement when its resolved host moves between machines", () => {
    localHost.id = "host-a";
    const view = render(
      <LandingComposer
        draftId={null}
        pendingCreateId="pending-1"
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );
    expect(testState.pastePathsReachTarget).toBe(true);

    landingTarget = { ...READ_TARGET, resolvedHostId: "host-b" };
    view.rerender(
      <LandingComposer
        draftId={null}
        pendingCreateId="pending-1"
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );

    expect(testState.pastePathsReachTarget).toBe(false);
  });
});
