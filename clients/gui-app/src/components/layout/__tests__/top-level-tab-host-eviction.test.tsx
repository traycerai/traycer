/**
 * What opening a sixth tab does to the tab the retention cap evicts. The press
 * that opens the new task decides the eviction, but the evicted tab's teardown
 * (its surface, its hosted chat) must not run inside that press: it follows the
 * first frame after the press is committed. Everything that could observe the
 * evicted tab in between sees it already gone.
 *
 * Drives the real `TopLevelTabHost`, `StableTileSurfaceHost`, tab, canvas and
 * draft stores, tile membership and environment registry, epic parking and the
 * real new-task command. Fakes only the epic surface's body, the hosted chat's
 * body and the landing composer's editor, and the router.
 */
import { use, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { UseNavigateResult } from "@tanstack/react-router";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { TopLevelTabHost } from "@/components/layout/top-level-tab-host";
import {
  registerNewTaskTarget,
  startNewTask,
} from "@/components/task-bots/new-conversation-actions";
import { HOSTED_TILE_INSTANCE_ID_ATTRIBUTE } from "@/components/epic-canvas/surface-host/hosted-tile-dom";
import {
  getTileSurfaceEnvironment,
  publishTileSurfaceEnvironment,
  resetTileSurfaceEnvironmentRegistryForTesting,
  type ReadyTileSurfaceEnvironment,
} from "@/components/epic-canvas/surface-host/tile-surface-environment-registry";
import {
  getTileSurfaceMembership,
  resetTileSurfaceMembershipForTesting,
} from "@/components/epic-canvas/surface-host/tile-surface-membership";
import { buildSyntheticTileSurfaceEnvironment } from "@/components/epic-canvas/surface-host/__tests__/synthetic-tile-surface-fixture";
import {
  actPastEvictionFrameAndTask,
  restoreDocumentVisibility,
  setDocumentVisibility,
} from "@/components/epic-canvas/surface-host/__tests__/evicted-surface-hold-fixture";
import { usePaneActivationFocusIntent } from "@/components/epic-canvas/pane-activation";
import {
  PaneSurfaceActivityContext,
  usePaneFocusProbe,
  usePanePortalContainer,
  usePaneVisible,
} from "@/components/epic-tabs/pane-visibility-context";
import { useSurfaceActivity } from "@/components/home/composer/surface-activity-hooks";
import { __resetEpicParkingForTests } from "@/lib/epics/epic-parking";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { registerComposerFocus } from "@/lib/composer/composer-focus-registry";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";
import { resetPrimaryFocusCoordinatorForTests } from "@/lib/focus/primary-focus-coordinator";
import { PrimaryFocusCoordinatorProvider } from "@/lib/focus/primary-focus-coordinator-provider";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import {
  __resetAgentActivityStoreForTests,
  __setAgentActivityPlaneAnsweringForTests,
} from "@/stores/agent-activity-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  pane,
  TEST_HOST_ID,
} from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { useLandingPanelStore } from "@/stores/home/landing-panel-store";
import { textDocument } from "@/stores/home/__tests__/sending-draft-fixture";
import { useTabsStore } from "@/stores/tabs/store";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";
import type { TabRef } from "@/stores/tabs/types";

const stableTileSurfaceHostTestState = vi.hoisted(() => ({ enabled: true }));
const hostedSurfaceBodyTestState = vi.hoisted(() => ({
  render: null as
    | ((environment: ReadyTileSurfaceEnvironment) => ReactNode)
    | null,
}));
const epicSurfaceExtraTestState = vi.hoisted(() => ({
  render: null as ((tabId: string) => ReactNode) | null,
}));
const parkTestState = vi.hoisted(() => ({ afterMs: 5 * 60 * 1000 }));

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    useRouterState: (options: {
      readonly select?: (state: {
        readonly location: {
          readonly pathname: string;
          readonly search: Record<string, unknown>;
        };
      }) => unknown;
    }) => options.select?.({ location: { pathname: "/", search: {} } }) ?? "/",
  };
});

vi.mock(
  "@/components/epic-canvas/surface-host/stable-tile-surface-host-switch",
  () => ({
    get STABLE_TILE_SURFACE_HOST_ENABLED() {
      return stableTileSurfaceHostTestState.enabled;
    },
  }),
);

// A test sets how long a hidden epic waits before it parks, so a park can fall
// before or after the frame that follows an eviction.
vi.mock("@/stores/replica-memory/retention-profile", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/stores/replica-memory/retention-profile")
    >();
  return {
    ...actual,
    get PARK_HIDDEN_EPIC_AFTER_MS() {
      return parkTestState.afterMs;
    },
  };
});

vi.mock(
  "@/components/epic-canvas/surface-host/hosted-chat-surface-body",
  () => ({
    renderHostedChatSurfaceBody: (environment: ReadyTileSurfaceEnvironment) =>
      hostedSurfaceBodyTestState.render?.(environment) ?? null,
  }),
);

vi.mock("@/components/epic-tabs/epic-surface", async () => {
  const React = await import("react");
  const { usePaneVisible: useVisible } =
    await import("@/components/epic-tabs/pane-visibility-context");
  const { setEpicSurfaceVisibility: reportVisibility } =
    await import("@/lib/browser-view/tiles/surface-host-opened-tab");

  function MockEpicSurface(props: {
    readonly epicId: string;
    readonly tabId: string;
  }) {
    const visible = useVisible();
    React.useLayoutEffect(() => {
      reportVisibility(props.epicId, props.tabId, visible);
      return () => reportVisibility(props.epicId, props.tabId, false);
    }, [props.epicId, props.tabId, visible]);
    return (
      <div data-testid={`epic-surface-content-${props.tabId}`}>
        <input
          aria-label={`Action ${props.tabId}`}
          data-testid={`epic-surface-body-${props.tabId}`}
          defaultValue={props.tabId}
        />
        {epicSurfaceExtraTestState.render?.(props.tabId)}
      </div>
    );
  }

  return { EpicSurface: MockEpicSurface };
});

vi.mock("@/components/home/home-hero", () => ({ HomeHero: () => <div /> }));
vi.mock("@/components/home/host-update-banner", () => ({
  HostUpdateBanner: () => null,
}));
vi.mock("@/components/onboarding/first-task-guide", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/components/onboarding/first-task-guide")
    >();
  return { ...actual, FirstTaskLandingGuide: () => null };
});
vi.mock("@/components/home/landing-appearance-wallpaper", () => ({
  LandingAppearanceWallpaper: () => null,
}));
vi.mock("@/components/epics/epics-list-panel", () => ({
  EpicsListPanel: () => null,
}));
vi.mock("@/components/home/current-tasks-section", () => ({
  CurrentTasksSection: () => null,
}));
vi.mock(
  "@/components/home/host-workspace-selector/host-workspace-selector",
  () => ({ HostWorkspaceSelector: () => null }),
);
vi.mock(
  "@/components/home/terminal-panel/landing-terminal-gesture-provider",
  () => ({
    LandingTerminalGestureProvider: (props: { readonly children: ReactNode }) =>
      props.children,
  }),
);
vi.mock("@/components/home/terminal-panel/landing-terminal-panel", () => ({
  LandingTerminalPanel: () => null,
}));

/** The landing composer's editor: a field whose text is the draft's content. */
vi.mock("@/components/home/composer/landing-composer", () => ({
  LandingComposer: (props: { readonly draftId: string | null }) => {
    const active = useSurfaceActivity();
    const isPaneFocusedNow = usePaneFocusProbe();
    const ref = useRef<HTMLTextAreaElement | null>(null);
    const text = useLandingDraftStore((state) => {
      const content = state.drafts.find(
        (draft) => draft.id === props.draftId,
      )?.content;
      return content === undefined
        ? ""
        : extractPlainTextFromComposerJSONContent(content);
    });
    useLayoutEffect(() => {
      const element = ref.current;
      if (element === null) return;
      return registerComposerFocus(
        `eviction-${props.draftId ?? "unbound"}`,
        {
          focus: () => element.focus(),
          containsActiveElement: (activeElement) => activeElement === element,
          isEligible: () => element.isConnected,
        },
        active,
        isPaneFocusedNow,
      );
    }, [active, isPaneFocusedNow, props.draftId]);
    return (
      <textarea
        ref={ref}
        aria-label={`Composer ${props.draftId}`}
        value={text}
        onChange={(event) => {
          if (props.draftId === null) return;
          useLandingDraftStore
            .getState()
            .setDraftContent(
              props.draftId,
              textDocument(event.target.value),
              null,
            );
        }}
      />
    );
  },
}));

const PANE_ID = "p1";
const PARKING_OFF_MS = 5 * 60 * 1000;

/** Five tabs visited oldest first, then one never visited. */
const VISITED: ReadonlyArray<TabRef> = Array.from({ length: 5 }, (_v, i) => ({
  kind: "epic" as const,
  id: `e${i}`,
}));
const UNVISITED: TabRef = { kind: "epic", id: "e5" };
const OLDEST = VISITED[0];
const SECOND_OLDEST = VISITED[1];

const chatOf = (ref: TabRef): string => `chat-${ref.id}`;

/** The text an evicted chat's composer holds, kept per hosted chat. */
const chatComposerTexts = new Map<string, string>();

function HostedChatBody(props: {
  readonly environment: ReadyTileSurfaceEnvironment;
}): ReactNode {
  const { instanceId } = props.environment.identity;
  return (
    <textarea
      aria-label={`Chat draft ${instanceId}`}
      defaultValue={chatComposerTexts.get(instanceId) ?? ""}
      onChange={(event) => {
        chatComposerTexts.set(instanceId, event.target.value);
      }}
    />
  );
}

/** Mirrors `TileSurfaceSlot`: this epic surface's hosted chat, published live. */
function EpicChatPublisher(props: { readonly viewTabId: string }): ReactNode {
  const [base] = useState(() =>
    buildSyntheticTileSurfaceEnvironment(`chat-${props.viewTabId}`, {}),
  );
  const topLevelVisible = usePaneVisible();
  const topLevelFocused = use(PaneSurfaceActivityContext).focused;
  const isPaneFocusedNow = usePaneFocusProbe();
  const panePortalContainer = usePanePortalContainer();
  const focusIntent = usePaneActivationFocusIntent();
  useLayoutEffect(() => {
    publishTileSurfaceEnvironment({
      ...base,
      identity: { ...base.identity, epicId: props.viewTabId },
      placement: {
        epicId: props.viewTabId,
        viewTabId: props.viewTabId,
        paneId: PANE_ID,
        hostId: TEST_HOST_ID,
      },
      presentation: { topLevelVisible, topLevelFocused },
      canvasActivity: { tabSelected: true, canvasPaneActive: true },
      paneActivation: { focusIntent },
      services: { ...base.services, isPaneFocusedNow, panePortalContainer },
    });
  }, [
    base,
    focusIntent,
    isPaneFocusedNow,
    panePortalContainer,
    props.viewTabId,
    topLevelFocused,
    topLevelVisible,
  ]);
  return null;
}

function activate(ref: TabRef): void {
  useTabsStore.setState((state) => ({
    ...state,
    items: state.stripOrder.map((candidate) => ({
      kind: "tab" as const,
      id: `tab:${candidate.kind}:${candidate.id}`,
      ref: candidate,
    })),
    activeItemId: `tab:${ref.kind}:${ref.id}`,
  }));
}

function surfaceOf(ref: TabRef): HTMLElement | null {
  return screen.queryByTestId(`top-level-surface-${ref.kind}-${ref.id}`);
}

function hostedRecordOf(ref: TabRef): Element | null {
  return document.querySelector(
    `[${HOSTED_TILE_INSTANCE_ID_ATTRIBUTE}="${chatOf(ref)}"]`,
  );
}

function bodyOf(ref: TabRef): HTMLElement | null {
  return screen.queryByTestId(`epic-surface-body-${ref.id}`);
}

/** The surface, its hosted chat, its membership and its environment are all gone. */
function expectEvicted(ref: TabRef): void {
  expect(surfaceOf(ref)).toBeNull();
  expect(bodyOf(ref)).toBeNull();
  expect(hostedRecordOf(ref)).toBeNull();
  expect(getTileSurfaceMembership().has(chatOf(ref))).toBe(false);
  expect(getTileSurfaceEnvironment(chatOf(ref))).toBeNull();
}

function newDraftId(): string {
  const { drafts } = useLandingDraftStore.getState();
  if (drafts.length !== 1) throw new Error("expected exactly one open draft");
  return drafts[0].id;
}

function draftText(draftId: string): string {
  const content = useLandingDraftStore
    .getState()
    .drafts.find((draft) => draft.id === draftId)?.content;
  return content === undefined
    ? ""
    : extractPlainTextFromComposerJSONContent(content);
}

const neverCommitsNavigate: UseNavigateResult<string> = () =>
  new Promise<void>(() => undefined);

let unregisterNewTaskTarget: (() => void) | null = null;

function resetEverything(): void {
  window.localStorage.clear();
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useLandingDraftStore.setState(useLandingDraftStore.getInitialState(), true);
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useLandingPanelStore.getState().resetForTests();
  tabCommandCoordinator.resetReconciliationForTesting();
  resetTileSurfaceMembershipForTesting();
  resetTileSurfaceEnvironmentRegistryForTesting();
  resetPrimaryFocusCoordinatorForTests();
  __resetTabNavigationControllerForTesting();
  __resetEpicParkingForTests();
  __getOpenEpicRegistryForTests().disposeAll();
  __resetAgentActivityStoreForTests();
  chatComposerTexts.clear();
}

/**
 * Six open tabs: e0..e4 visited in that order (e4 is in front, e0 least
 * recently used) and e5 never visited. `parkAfterMs` is how long a hidden epic
 * waits before it parks. Time does not move while this runs.
 */
function openWindow(parkAfterMs: number): void {
  parkTestState.afterMs = parkAfterMs;
  const refs = [...VISITED, UNVISITED];
  for (const ref of refs) {
    useEpicCanvasStore
      .getState()
      .openEpicTabWithId(ref.id, ref.id, `Epic ${ref.id}`);
  }
  useEpicCanvasStore.setState((state) => ({
    ...state,
    canvasByTabId: {
      ...state.canvasByTabId,
      ...Object.fromEntries(
        refs.map((ref) => [
          ref.id,
          {
            root: pane(PANE_ID, [chatOf(ref)]),
            activePaneId: PANE_ID,
            tilesByInstanceId: {
              [chatOf(ref)]: {
                id: chatOf(ref),
                instanceId: chatOf(ref),
                type: "chat" as const,
                name: `Chat ${ref.id}`,
                hostId: TEST_HOST_ID,
              },
            },
            sizesByGroupId: {},
          },
        ]),
      ),
    },
  }));
  useTabsStore.setState((state) => ({
    ...state,
    stripOrder: refs,
    items: refs.map((ref) => ({
      kind: "tab" as const,
      id: `tab:${ref.kind}:${ref.id}`,
      ref,
    })),
    activeItemId: `tab:${OLDEST.kind}:${OLDEST.id}`,
  }));
  chatComposerTexts.set(chatOf(OLDEST), "the oldest chat's unsent text");
  render(
    <PrimaryFocusCoordinatorProvider>
      <TopLevelTabHost />
    </PrimaryFocusCoordinatorProvider>,
  );
  for (const ref of VISITED.slice(1)) {
    act(() => activate(ref));
  }
  for (const ref of VISITED) {
    expect(surfaceOf(ref)).not.toBeNull();
    expect(hostedRecordOf(ref)).not.toBeNull();
  }
  expect(surfaceOf(UNVISITED)).toBeNull();
}

/** Types `text` a key at a time into whatever holds focus. */
function typeIntoFocusedField(text: string): void {
  for (const character of text) {
    const field = document.activeElement;
    if (!(field instanceof HTMLTextAreaElement)) {
      throw new Error("expected a text field to hold focus");
    }
    fireEvent.keyDown(field, { key: character });
    fireEvent.change(field, { target: { value: field.value + character } });
    fireEvent.keyUp(field, { key: character });
  }
}

/** What the new-task keybinding runs. */
async function pressNewTask(): Promise<void> {
  await act(async () => {
    startNewTask({ replace: false });
    // The draft's surface is a lazily loaded module.
    await Promise.resolve();
  });
}

function pressActivate(ref: TabRef): void {
  act(() => activate(ref));
}

const TIMINGS = [
  { name: "before the frame and task", elapsed: false },
  { name: "after the frame and task", elapsed: true },
] as const;

describe("opening a sixth tab evicts the least recently used one", () => {
  beforeAll(async () => {
    await Promise.all([
      import("@/components/home/landing-draft-surface"),
      import("@/providers/draft-surface-provider"),
    ]);
  });

  beforeEach(() => {
    vi.useFakeTimers({ now: 0 });
    resetEverything();
    __setAgentActivityPlaneAnsweringForTests();
    stableTileSurfaceHostTestState.enabled = true;
    epicSurfaceExtraTestState.render = (tabId) => (
      <EpicChatPublisher viewTabId={tabId} />
    );
    hostedSurfaceBodyTestState.render = (environment) => (
      <HostedChatBody environment={environment} />
    );
    unregisterNewTaskTarget = registerNewTaskTarget({
      navigate: neverCommitsNavigate,
    });
  });

  afterEach(() => {
    cleanup();
    unregisterNewTaskTarget?.();
    unregisterNewTaskTarget = null;
    restoreDocumentVisibility();
    epicSurfaceExtraTestState.render = null;
    hostedSurfaceBodyTestState.render = null;
    parkTestState.afterMs = PARKING_OFF_MS;
    resetEverything();
    vi.useRealTimers();
  });

  it("does not run the evicted tab's teardown inside the press, and runs it after the next frame", async () => {
    openWindow(PARKING_OFF_MS);
    const surface = surfaceOf(OLDEST);
    const record = hostedRecordOf(OLDEST);
    const environment = getTileSurfaceEnvironment(chatOf(OLDEST));
    expect(surface?.dataset.visible).toBe("false");
    expect(environment).not.toBeNull();

    await pressNewTask();

    // The press has committed: the new task is in front, and the tab it
    // evicted is the same DOM, hidden as it was.
    expect(surfaceOf(newDraftRef())?.dataset.visible).toBe("true");
    expect(surfaceOf(OLDEST)).toBe(surface);
    expect(surface?.dataset.visible).toBe("false");
    expect(surface?.getAttribute("aria-hidden")).toBe("true");
    expect(hostedRecordOf(OLDEST)).toBe(record);
    expect(record?.getAttribute("aria-hidden")).toBe("true");
    expect(getTileSurfaceMembership().has(chatOf(OLDEST))).toBe(true);
    expect(getTileSurfaceEnvironment(chatOf(OLDEST))).toBe(environment);
    expect(surfaceOf(SECOND_OLDEST)).not.toBeNull();

    actPastEvictionFrameAndTask();

    expectEvicted(OLDEST);
    expect(surfaceOf(SECOND_OLDEST)).not.toBeNull();
    expect(surfaceOf(newDraftRef())?.dataset.visible).toBe("true");
  });

  describe.each(TIMINGS)("the event comes $name", ({ elapsed }) => {
    function whenEventHappens(event: () => void): void {
      if (elapsed) actPastEvictionFrameAndTask();
      event();
    }

    it("mounts the evicted tab fresh when it is activated again", async () => {
      openWindow(PARKING_OFF_MS);
      const surface = surfaceOf(OLDEST);
      const body = bodyOf(OLDEST);
      const record = hostedRecordOf(OLDEST);
      const environment = getTileSurfaceEnvironment(chatOf(OLDEST));
      await pressNewTask();

      whenEventHappens(() => pressActivate(OLDEST));

      const freshSurface = surfaceOf(OLDEST);
      expect(freshSurface).not.toBeNull();
      expect(freshSurface).not.toBe(surface);
      expect(freshSurface?.dataset.visible).toBe("true");
      expect(bodyOf(OLDEST)).not.toBe(body);
      expect(hostedRecordOf(OLDEST)).not.toBeNull();
      expect(hostedRecordOf(OLDEST)).not.toBe(record);
      expect(surface?.isConnected).toBe(false);
      expect(record?.isConnected).toBe(false);
      const republished = getTileSurfaceEnvironment(chatOf(OLDEST));
      expect(republished).not.toBeNull();
      expect(republished).not.toBe(environment);
      expect(getTileSurfaceMembership().has(chatOf(OLDEST))).toBe(true);

      actPastEvictionFrameAndTask();

      expect(surfaceOf(OLDEST)).toBe(freshSurface);
      expect(hostedRecordOf(OLDEST)).not.toBeNull();
    });

    it("drops the first evicted tab at once when a second eviction follows", async () => {
      openWindow(PARKING_OFF_MS);
      await pressNewTask();

      whenEventHappens(() => pressActivate(UNVISITED));

      expectEvicted(OLDEST);
      expect(surfaceOf(UNVISITED)?.dataset.visible).toBe("true");

      actPastEvictionFrameAndTask();

      expectEvicted(OLDEST);
      expectEvicted(SECOND_OLDEST);
      expect(surfaceOf(UNVISITED)?.dataset.visible).toBe("true");
      expect(surfaceOf(newDraftRef())).not.toBeNull();
    });

    it("drops the evicted tab's chat at once when its epic parks", async () => {
      // The epic parks 5 ms after it was hidden, ahead of the next frame, or
      // 40 ms after it, behind the frame and the task.
      openWindow(elapsed ? 40 : 5);
      await pressNewTask();

      whenEventHappens(() => {
        act(() => {
          vi.advanceTimersByTime(elapsed ? 23 : 5);
        });
      });

      expect(getTileSurfaceMembership().has(chatOf(OLDEST))).toBe(false);
      expect(getTileSurfaceEnvironment(chatOf(OLDEST))).toBeNull();
      expect(hostedRecordOf(OLDEST)).toBeNull();

      actPastEvictionFrameAndTask();

      expectEvicted(OLDEST);
    });

    it("unmounts the evicted tab at once when it is closed", async () => {
      openWindow(PARKING_OFF_MS);
      await pressNewTask();

      whenEventHappens(() => {
        act(() => useEpicCanvasStore.getState().closeTab(OLDEST.id));
      });

      expectEvicted(OLDEST);

      actPastEvictionFrameAndTask();

      expectEvicted(OLDEST);
      expect(surfaceOf(newDraftRef())?.dataset.visible).toBe("true");
    });

    it("unmounts the evicted tab at once when the page is going away", async () => {
      openWindow(PARKING_OFF_MS);
      await pressNewTask();

      whenEventHappens(() => {
        act(() => {
          window.dispatchEvent(new Event("pagehide"));
        });
      });

      expectEvicted(OLDEST);

      actPastEvictionFrameAndTask();

      expectEvicted(OLDEST);
    });
  });

  describe("the document is hidden", () => {
    it("unmounts the evicted tab in the press itself when the press happens while hidden", async () => {
      openWindow(PARKING_OFF_MS);

      act(() => setDocumentVisibility("hidden"));
      await pressNewTask();

      expectEvicted(OLDEST);
      expect(surfaceOf(newDraftRef())?.dataset.visible).toBe("true");
    });

    it.each(TIMINGS)(
      "unmounts the evicted tab at once when the document hides $name",
      async ({ elapsed }) => {
        openWindow(PARKING_OFF_MS);
        await pressNewTask();
        if (elapsed) actPastEvictionFrameAndTask();

        act(() => setDocumentVisibility("hidden"));

        expectEvicted(OLDEST);

        actPastEvictionFrameAndTask();

        expectEvicted(OLDEST);
      },
    );
  });

  describe("the new task takes the keys", () => {
    it("lands focus in the new task's composer in the press, and keeps it after the deferred task", async () => {
      openWindow(PARKING_OFF_MS);

      await pressNewTask();

      const composer = screen.getByRole("textbox", {
        name: `Composer ${newDraftId()}`,
      });
      expect(document.activeElement).toBe(composer);

      actPastEvictionFrameAndTask();

      expect(document.activeElement).toBe(composer);
    });

    it("writes letters typed right after the press into the new task's draft and not into the evicted chat's", async () => {
      openWindow(PARKING_OFF_MS);
      const evictedField = screen.getByRole("textbox", {
        name: `Chat draft ${chatOf(OLDEST)}`,
        hidden: true,
      });
      expect((evictedField as HTMLTextAreaElement).value).toBe(
        "the oldest chat's unsent text",
      );

      await pressNewTask();
      typeIntoFocusedField("hello");
      actPastEvictionFrameAndTask();

      expect(draftText(newDraftId())).toBe("hello");
      expect(chatComposerTexts.get(chatOf(OLDEST))).toBe(
        "the oldest chat's unsent text",
      );
      expect(
        screen.getByRole("textbox", { name: `Composer ${newDraftId()}` }),
      ).toBe(document.activeElement);
    });
  });
});

function newDraftRef(): TabRef {
  return { kind: "draft", id: newDraftId() };
}
