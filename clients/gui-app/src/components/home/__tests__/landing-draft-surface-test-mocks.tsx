/**
 * The modules `LandingDraftSurface` reads, answered for a suite that renders
 * the real surface over a recording `LandingComposer`. Imported first by each
 * such suite, before anything that loads the surface, so the mocks are in
 * place when it loads. What a case sets and reads is `surfaceMocks`.
 */
import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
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
 */
export type ComposerCommit = {
  readonly draftId: string | null;
  readonly pendingCreateId: string | null;
  /** `LandingDraftSurface` uses `draftId ?? pendingDraftId` as the React key. */
  readonly effectiveKey: string | null;
  readonly instanceId: number;
  readonly phase: "mount" | "commit" | "unmount";
};

export const surfaceMocks = {
  systemModalOpen: false,
  composerCommits: [] as ComposerCommit[],
  nextInstanceId: 0,
  tabActivity: { visible: true, focused: true },
  delayComposerRegistration: false,
  /** The wallpaper layer's mount lifecycle, which is all that is observable of it. */
  appearanceEvents: [] as Array<"mount" | "unmount">,
};

vi.mock("@/components/layout/tab-surface-activity-hooks", () => ({
  useTabSurfaceActivity: () => surfaceMocks.tabActivity,
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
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
        search: surfaceMocks.systemModalOpen ? { historyOverlay: true } : {},
      },
    }),
}));

vi.mock("@/lib/host", () => ({
  useHostBinding: () => null,
  useHostClient: () => null,
  useOptionalHostClient: () => null,
}));

vi.mock("@/lib/host/runtime", () => ({
  useHostBinding: () => null,
  useHostClient: () => null,
  getHostBindingSnapshot: () => null,
}));

vi.mock("@/components/task-bots/intro-conversation", () => ({
  NewFactoryHero: () => <div data-testid="intro-draft-hero" />,
}));

vi.mock("@/components/home/home-hero", () => ({
  HomeHero: () => <div data-testid="home-hero" />,
}));

vi.mock("@/components/home/current-tasks-section", () => ({
  CurrentTasksSection: () => <div data-testid="current-tasks-section" />,
}));

vi.mock("@/components/home/composer/landing-composer", () => ({
  LandingComposer: (props: {
    draftId: string | null;
    pendingCreateId: string | null;
    workspaceControls: ReactNode;
  }) => {
    // The real composer reads surface activity from context; the mock mirrors
    // that so the gating stays observable.
    const activityEnabled = useSurfaceActivity();
    const paneActivationFocusIntent = usePaneActivationFocusIntent();
    const composerRef = useRef<HTMLButtonElement | null>(null);
    const delayComposerRegistration = surfaceMocks.delayComposerRegistration;
    const draftId = props.draftId;
    const pendingCreateId = props.pendingCreateId;
    const effectiveKey = draftId ?? pendingCreateId;
    const instanceIdRef = useRef<number | null>(null);
    if (instanceIdRef.current === null) {
      surfaceMocks.nextInstanceId += 1;
      instanceIdRef.current = surfaceMocks.nextInstanceId;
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
          isEligible: () =>
            composer.isConnected &&
            composer.closest('[aria-hidden="true"], [inert]') === null,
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
        // gesture, so the installed mobile app never takes focus from it.
        !isMobileApp() &&
        !paneActivationFocusIntent.shouldYieldAutoFocus() &&
        (focusScope === null ||
          document.activeElement === null ||
          !focusScope.contains(document.activeElement))
      ) {
        focusActiveComposer();
      }
    }, [activityEnabled, delayComposerRegistration, paneActivationFocusIntent]);

    // Instance lifetime (keyed remounts): one entry per React key identity.
    useLayoutEffect(() => {
      surfaceMocks.composerCommits.push({
        draftId: null,
        pendingCreateId: null,
        effectiveKey: null,
        instanceId,
        phase: "mount",
      });
      return () => {
        surfaceMocks.composerCommits.push({
          draftId: null,
          pendingCreateId: null,
          effectiveKey: null,
          instanceId,
          phase: "unmount",
        });
      };
    }, [instanceId]);

    // Every committed prop snapshot (catches a stale key frame that reuses the
    // same React instance when the React key has not changed yet).
    useLayoutEffect(() => {
      surfaceMocks.composerCommits.push({
        draftId,
        pendingCreateId,
        effectiveKey,
        instanceId,
        phase: "commit",
      });
    });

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
        <button ref={composerRef} type="button" data-testid="landing-submit">
          Submit
        </button>
        <button
          type="button"
          data-testid="landing-change-twice"
          onClick={handlePromptChangeTwice}
        >
          Change Twice
        </button>
        {props.workspaceControls}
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
  HostUpdateBanner: () => null,
}));

vi.mock("@/components/onboarding/first-task-guide", () => ({
  FirstTaskLandingGuide: () => null,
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

vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({
    openSettings: vi.fn(),
    openHistory: vi.fn(),
    close: vi.fn(),
    setSection: vi.fn(),
  }),
}));

vi.mock("@/components/home/landing-appearance-wallpaper", () => ({
  LandingAppearanceWallpaper: () => {
    useLayoutEffect(() => {
      surfaceMocks.appearanceEvents.push("mount");
      return () => {
        surfaceMocks.appearanceEvents.push("unmount");
      };
    }, []);
    return <div data-testid="appearance-wallpaper-stub" />;
  },
}));

function jsonContentForPrompt(prompt: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: prompt }] }],
  };
}
