/**
 * The modules `<HomePage />` reads, answered for a suite that renders it with
 * the real `LandingDraftSurface` over a recording `LandingComposer`. Imported
 * first by each such suite, before anything that loads the page, so the
 * mocks are in place when it loads. What a case sets and reads is
 * `homeMocks`.
 */
import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import { createComposerEditorIncarnation } from "@/lib/composer/composer-editor-incarnation";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import { useLandingComposerActions } from "@/components/home/hooks/use-landing-composer-actions";
import type { LandingPlacementTarget } from "@/lib/composer/landing-placement";
import { useHostClient } from "@/lib/host";
import { useSurfaceActivity } from "@/components/home/composer/surface-activity-hooks";
import {
  focusActiveComposer,
  registerComposerFocus,
} from "@/lib/composer/composer-focus-registry";
import { registerTerminalFocus } from "@/lib/terminals/terminal-focus-registry";
import { isMobileApp } from "@/lib/mobile-app";
import { usePaneActivationFocusIntent } from "@/components/epic-canvas/pane-activation";

/**
 * Commit-level observation of the mocked LandingComposer's mount identity.
 * `useLayoutEffect` runs after each committed render (before paint / before
 * passive effects), so a passive-effect pending rotation leaves a detectable
 * intermediate commit that a render-phase rotation never produces.
 *
 * The null-draft pre-minted-key rotation this verifies is implemented one
 * level down, in `LandingDraftSurface` (`HomePage` only sets up
 * `DraftSurfaceProvider` and does not itself pre-mint anything). `HomePage`
 * renders the real, unmocked `LandingDraftSurface`, so rendering `<HomePage />`
 * here still exercises that guarantee end-to-end against this mocked
 * `LandingComposer`.
 */
export type ComposerCommit = {
  readonly draftId: string | null;
  readonly pendingCreateId: string | null;
  /** `LandingDraftSurface` uses `draftId ?? pendingDraftId` as the React key. */
  readonly effectiveKey: string | null;
  readonly instanceId: number;
  readonly phase: "mount" | "commit" | "unmount";
};

export const homeMocks = {
  navigate: vi.fn(),
  openSettings: vi.fn(),
  openHistory: vi.fn(),
  systemModalOpen: false,
  request: vi.fn<(method: string, payload: unknown) => Promise<unknown>>(),
  getActiveHostId: vi.fn(() => "host-home"),
  getRequestContextUserId: vi.fn<() => string | null>(() => "user-home"),
  // The directory's LOCAL host id - the machine typing, deliberately distinct
  // from `getActiveHostId` (the target host the chat is created on).
  getLocalHostId: vi.fn<() => string | null>(() => "host-local-typing"),
  getActiveHost: vi.fn(() => ({
    hostId: "host-home",
    label: "Local",
    kind: "local",
    websocketUrl: "ws://127.0.0.1:4917/rpc",
    version: "0.0.0-test",
    transportDialability: "dialable",
  })),
  composerCommits: [] as ComposerCommit[],
  nextInstanceId: 0,
  isMobile: false,
  tabActivity: { visible: true, focused: true },
  delayComposerRegistration: false,
  /**
   * Real appearance hooks/RPCs are out of scope for this suite (they need
   * their own host-fixture work) - stub the whole child so only its mount
   * lifecycle is observable, matching how `home-hero`/`landing-composer`
   * above are already stubbed rather than left real.
   */
  appearanceEvents: [] as Array<"mount" | "unmount">,
};

// Drive the viewport branch directly. jsdom reports a desktop width, so this
// only makes the default explicit - the phone case flips it per test.
vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => homeMocks.isMobile,
  isMobileViewport: () => homeMocks.isMobile,
}));

vi.mock("@/components/layout/tab-surface-activity-hooks", () => ({
  useTabSurfaceActivity: () => homeMocks.tabActivity,
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => homeMocks.navigate,
  useRouter: () => ({ state: { location: { pathname: "/" } } }),
  useRouterState: ({
    select,
  }: {
    select: (state: {
      location: { search: Record<string, unknown> };
    }) => unknown;
  }) =>
    select({
      location: {
        search: homeMocks.systemModalOpen ? { historyOverlay: true } : {},
      },
    }),
}));

vi.mock("@/lib/host", () => ({
  useHostBinding: () => null,
  useHostClient: () => ({
    request: homeMocks.request,
    // `epic.create` is dispatched with an idempotency key, which only the
    // combined entry point can carry, so a client stub that stops at `request`
    // fails at RUN time on the first create this suite drives.
    requestWithOptions: (method: string, payload: unknown): Promise<unknown> =>
      homeMocks.request(method, payload),
    getActiveHostId: homeMocks.getActiveHostId,
    getActiveHost: homeMocks.getActiveHost,
    getRequestContextUserId: homeMocks.getRequestContextUserId,
  }),
  // The landing surface reads the OPTIONAL client (it renders with no host
  // runtime in the layout suites); null keeps the cloud-drafts section absent
  // here, which is what this page's cases are about.
  useOptionalHostClient: () => null,
}));

/** The composer's resolved placement, pointed at the mocked host. */
function useTestPlacementTarget(): LandingPlacementTarget {
  return {
    resolvedHostId: homeMocks.getActiveHostId(),
    client: useHostClient(),
    hostLabel: "Local",
    isPinned: false,
    namedHostDead: false,
  };
}

vi.mock("@/lib/host/runtime", () => ({
  useHostClient: () => ({
    request: homeMocks.request,
    requestWithOptions: (method: string, payload: unknown): Promise<unknown> =>
      homeMocks.request(method, payload),
    getActiveHostId: homeMocks.getActiveHostId,
    getActiveHost: homeMocks.getActiveHost,
    getRequestContextUserId: homeMocks.getRequestContextUserId,
  }),
  // `landing-draft-store.ts` (real, unmocked) and `use-landing-composer-actions.ts`
  // (also real - invoked through the mocked `LandingComposer`'s `handleClick`)
  // both resolve the per-host workspace-folder bucket through an imperative
  // read, not through a hook. A whole-module mock missing one leaves the
  // import `undefined` and throws on the very first call.
  //
  // `createDraft`'s own host resolution no longer goes through this module at
  // all - it reads `readComposerHostIdSnapshot()` (real, unmocked), which
  // falls through to the app-wide effective host since this suite pins no
  // composer surface. `useSelectionAuthorityStore` below is seeded to the
  // same `TEST_HOST_ID` this mock's `getActiveHostId()` returns, so the two
  // cannot drift apart.
  getHostBindingSnapshot: () => ({
    hostClient: {
      request: homeMocks.request,
      requestWithOptions: (
        method: string,
        payload: unknown,
      ): Promise<unknown> => homeMocks.request(method, payload),
      getActiveHostId: homeMocks.getActiveHostId,
      getActiveHost: homeMocks.getActiveHost,
      getRequestContextUserId: homeMocks.getRequestContextUserId,
    },
    // The create stamps `sentFromHostId` from the directory's local host at
    // submit - see `homeMocks.getLocalHostId` for the default and the
    // sender-host-placement cases below for the assertions.
    directory: { getLocalHostId: homeMocks.getLocalHostId },
  }),
}));

vi.mock("@/hooks/agent/use-create-tui-agent", () => ({
  useCreateTuiAgentForClient: () => ({
    create: () => Promise.resolve(),
    isPending: false,
  }),
}));

vi.mock("@/components/home/home-hero", () => ({
  HomeHero: (props: {
    readonly workspaceFolders: ReadonlyArray<string> | null;
  }) => (
    <div
      data-testid="home-hero"
      data-workspace-folders={props.workspaceFolders?.join("|") ?? "global"}
    />
  ),
}));

vi.mock("@/components/home/composer/landing-composer", () => ({
  LandingComposer: (props: {
    draftId: string | null;
    pendingCreateId: string | null;
    initialPrompt: string | undefined;
    initialSettings: unknown;
    workspaceControls: ReactNode;
    workspaceSlot: ReactNode;
  }) => {
    // The real composer reads surface activity from context (provided by
    // HomePage); the mock mirrors that so the gating stays observable.
    const activityEnabled = useSurfaceActivity();
    const paneActivationFocusIntent = usePaneActivationFocusIntent();
    const composerRef = useRef<HTMLButtonElement | null>(null);
    const delayComposerRegistration = homeMocks.delayComposerRegistration;
    const actions = useLandingComposerActions(useTestPlacementTarget());
    const draftId = props.draftId;
    const pendingCreateId = props.pendingCreateId;
    const effectiveKey = draftId ?? pendingCreateId;
    const instanceIdRef = useRef<number | null>(null);
    if (instanceIdRef.current === null) {
      homeMocks.nextInstanceId += 1;
      instanceIdRef.current = homeMocks.nextInstanceId;
    }
    const instanceId = instanceIdRef.current;

    useLayoutEffect(() => {
      if (delayComposerRegistration) return;
      const composer = composerRef.current;
      if (composer === null) return;
      return registerComposerFocus(
        `landing-test-${instanceId}`,
        {
          focus: () => composer.focus(),
          containsActiveElement: (activeElement) => activeElement === composer,
          isEligible: () => composer.isConnected,
        },
        activityEnabled,
        () => true,
      );
    }, [activityEnabled, delayComposerRegistration, instanceId]);
    useEffect(() => {
      if (delayComposerRegistration) return;
      const composer = composerRef.current;
      const focusScope =
        composer === null
          ? null
          : composer.closest("[data-primary-focus-scope='true']");
      if (
        activityEnabled &&
        // Mirrors the real editor's own gate: becoming active is not a user
        // gesture, so the installed mobile app never takes focus from it. The
        // mock carries it so a surface-driven focus is the only thing left that
        // could raise the keyboard here.
        !isMobileApp() &&
        !paneActivationFocusIntent.shouldYieldAutoFocus() &&
        (focusScope === null ||
          document.activeElement === null ||
          !focusScope.contains(document.activeElement))
      ) {
        focusActiveComposer();
      }
    }, [activityEnabled, delayComposerRegistration, paneActivationFocusIntent]);

    // Instance lifetime (keyed remounts). `instanceId` is allocated once per
    // React key identity; depend only on it so prop updates do not fake unmounts.
    useLayoutEffect(() => {
      homeMocks.composerCommits.push({
        draftId: null,
        pendingCreateId: null,
        effectiveKey: null,
        instanceId,
        phase: "mount",
      });
      return () => {
        homeMocks.composerCommits.push({
          draftId: null,
          pendingCreateId: null,
          effectiveKey: null,
          instanceId,
          phase: "unmount",
        });
      };
    }, [instanceId]);

    // Every committed prop snapshot (catches a stale key frame that reuses
    // the same React instance when the React key has not changed yet).
    useLayoutEffect(() => {
      homeMocks.composerCommits.push({
        draftId,
        pendingCreateId,
        effectiveKey,
        instanceId,
        phase: "commit",
      });
    });

    const handleClick = (): void => {
      actions.submit({
        draftId,
        editor: editorHandleForPrompt("Plan the GUI migration"),
        slashCatalog: null,
        owner: null,
        teamSandboxHarnessBlocked: false,
        settled: null,
        toolbar: {
          ultracode: false,
          selection: {
            harnessId: "codex",
            modelSlug: "gpt-5-codex",
            profileId: null,
          },
          reasoning: "high",
          serviceTier: "",
          permission: "supervised",
          accountChosen: false,
          profileIdForHistory: undefined,
        },
      });
    };
    const handlePromptChangeTwice = (): void => {
      const exactDraftId =
        draftId ?? useLandingDraftStore.getState().createDraft(null);
      const runtime = draftRuntimeRegistry.getOrHydrate(exactDraftId);
      if (runtime === null) throw new Error("expected keyed draft runtime");
      runtime.setSnapshot(jsonContentForPrompt("first draft"), null);
      runtime.setSnapshot(jsonContentForPrompt("second draft"), null);
      draftRuntimeRegistry.flush(exactDraftId);
    };
    return (
      <div
        data-testid="landing-composer"
        data-activity-enabled={String(activityEnabled)}
        data-draft-id={draftId ?? ""}
        data-pending-create-id={pendingCreateId ?? ""}
        data-effective-key={effectiveKey ?? ""}
        data-instance-id={String(instanceId)}
      >
        <button
          ref={composerRef}
          type="button"
          data-testid="landing-submit"
          onClick={handleClick}
        >
          Submit
        </button>
        <button
          type="button"
          data-testid="landing-change-twice"
          onClick={handlePromptChangeTwice}
        >
          Change Twice
        </button>
        <div data-testid="landing-initial-prompt">
          {props.initialPrompt ?? ""}
        </div>
        {props.workspaceControls}
        {props.workspaceSlot}
      </div>
    );
  },
}));

vi.mock(
  "@/components/home/host-workspace-selector/host-workspace-selector",
  () => ({
    HostWorkspaceSelector: () => <div data-testid="host-workspace-selector" />,
  }),
);

vi.mock("@/components/home/host-update-banner", () => ({
  HostUpdateBanner: () => <div data-testid="host-update-banner-slot" />,
}));
// The Start toast asks which computer this app runs on through the host
// runtime; answer as a shell with no local host, so it shows only the setup
// reminder.
vi.mock("@/components/settings/move/this-computer", () => ({
  useThisComputer: () => ({
    hostId: null,
    hostName: "this computer",
    client: null,
  }),
}));

vi.mock("@/components/home/current-tasks-section", () => ({
  CurrentTasksSection: () => <div data-testid="current-tasks-section" />,
}));

vi.mock("@/components/home/terminal-panel/landing-terminal-panel", () => ({
  LandingTerminalPanel: () => {
    const terminalRef = useRef<HTMLButtonElement | null>(null);
    useLayoutEffect(() => {
      const terminal = terminalRef.current;
      if (terminal === null) return;
      return registerTerminalFocus(
        "landing-terminal-focus-test",
        () => terminal.focus(),
        (activeElement) => activeElement === terminal,
        () => terminal.isConnected,
      );
    }, []);
    return (
      <button
        ref={terminalRef}
        type="button"
        data-testid="landing-terminal-panel-slot"
      >
        Terminal input
      </button>
    );
  },
}));

vi.mock(
  "@/components/home/terminal-panel/landing-terminal-gesture-provider",
  () => ({
    LandingTerminalGestureProvider: (props: { readonly children: ReactNode }) =>
      props.children,
  }),
);

// The Customize-start-page button's only job is the settings funnel, which
// needs a live router this suite deliberately does not build.
vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({
    openSettings: homeMocks.openSettings,
    openHistory: homeMocks.openHistory,
    close: vi.fn(),
    setSection: vi.fn(),
  }),
}));

vi.mock("@/components/home/landing-appearance-wallpaper", () => ({
  LandingAppearanceWallpaper: () => {
    useLayoutEffect(() => {
      homeMocks.appearanceEvents.push("mount");
      return () => {
        homeMocks.appearanceEvents.push("unmount");
      };
    }, []);
    return <div data-testid="appearance-wallpaper-stub" />;
  },
}));

function editorHandleForPrompt(prompt: string): ComposerPromptEditorHandle {
  const content = jsonContentForPrompt(prompt);
  const editorIncarnation = createComposerEditorIncarnation();
  return {
    isReady: () => true,
    getEditorIncarnation: () => editorIncarnation,
    hasFocus: () => false,
    focus: () => undefined,
    focusAtEnd: () => undefined,
    getJSON: () => content,
    isEmpty: () => prompt.length === 0,
    clear: () => undefined,
    setContent: () => undefined,
    syncContent: () => undefined,
    resetContent: () => undefined,
    insertFileAttachment: () => false,
    settleFileAttachment: () => false,
    insertImageAttachments: () => undefined,
    insertMentionAttachment: () => false,
    beginPathInsertion: () => null,
    rewriteImageAttachmentHashById: () => false,
    removeImageAttachmentById: () => undefined,
    insertDictatedText: () => undefined,
    draftGeneration: () => 0,
    dismissActiveSuggestion: () => false,
  };
}

function jsonContentForPrompt(prompt: string): JsonContent {
  if (prompt.length === 0) {
    return { type: "doc", content: [{ type: "paragraph" }] };
  }
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text: prompt }],
      },
    ],
  };
}
