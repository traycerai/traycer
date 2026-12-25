import { cleanup, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SETTINGS_SEARCH_FIXTURES,
  type SettingsSearchFixtureSection,
} from "@/components/settings/__tests__/settings-search-fixture-registry";
import {
  assertSettingsSearchTargets,
  assertSettingsSearchTargetsByNavigation,
} from "@/components/settings/__tests__/settings-search-targets";
import { hostScopeFixture } from "@/components/settings/host-scope/host-scope-fixture";
import { AppDiagnosticsSettingsPanel } from "@/components/settings/panels/app-diagnostics-settings-panel";
import { AppNotificationsSettingsPanel } from "@/components/settings/panels/app-notifications-settings-panel";
import { AlertsSettingsPanel } from "@/components/settings/panels/alerts-settings-panel";
import { AppearanceSettingsPanel } from "@/components/settings/panels/appearance-settings-panel";
import { BrowserSettingsPanel } from "@/components/settings/panels/browser-settings-panel";
import { GeneralSettingsPanel } from "@/components/settings/panels/general-settings-panel";
import { GettingStartedSettingsPanel } from "@/components/settings/panels/getting-started-settings-panel";
import { HostsPage } from "@/components/settings/hosts/hosts-page";
import { LAYOUT_REGION_ENTRIES } from "@/components/layout-editor/layout-search.definitions";
import { LAYOUT_REGION_LIST } from "@/components/layout-editor/regions/region-facts";
import { OpeningBehaviorPanel } from "@/components/settings/panels/opening-behavior-panel";
import { PermissionsSettingsPanel } from "@/components/settings/panels/permissions-settings-panel";
import { SandboxesSettingsPanel } from "@/components/settings/environment/sandboxes-page-slot";
import { useSettingsAvailabilityContext } from "@/hooks/settings/use-settings-availability-context";
import type { RecordingSaveChannel } from "@/lib/soundtrack/recording";
import { setMobileApp, setPhoneLayoutOnly } from "@/lib/mobile-app";
import type { SettingsAvailabilityContext } from "@/lib/settings/settings-availability";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { HostRuntimeTestProvider } from "@/lib/host/__tests__/host-runtime-test-provider";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { useAppearancePageStore } from "@/stores/settings/appearance-page-store";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";
import { useSettingsStore } from "@/stores/settings/settings-store";

// Layout's provider list is read through the WATCHED host's scope. It carries
// no anchors - the set exists only for providers a host has reported - so the
// contract needs the page mounted, not connected, and resolving a real scope
// would need a whole host runtime for content this test never asserts. Mocked
// at the same boundary the panel's own suite uses.
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => null,
  useOptionalHostClient: () => null,
}));

vi.mock("@/hooks/epics/use-cloud-epic-tasks-query", () => ({
  useCloudEpicTasksQuery: () => ({ tasks: [] }),
}));

// The query options stay real: Sandboxes observes the signed-in user with them.
vi.mock("@/hooks/auth/use-auth-user-query", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/auth/use-auth-user-query")
  >()),
  useAuthUser: () => ({ data: null }),
}));

vi.mock("@/lib/sandboxes/staged-sandbox-in-window", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/lib/sandboxes/staged-sandbox-in-window")
    >();
  return {
    ...actual,
    useStagedSandboxInThisWindow: () => null,
  };
});

// This computer and where its settings stand: the move card's own boundary.
// This anchor-only suite mounts no host runtime, so the window has no computer
// of its own and the move card has nothing to report.
vi.mock("@/components/settings/move/this-computer", () => ({
  useThisComputer: () => ({
    hostId: null,
    hostName: "this computer",
    client: null,
  }),
}));
vi.mock("@/components/settings/move/use-this-computers-move", () => ({
  useThisComputersMove: () => "unknown",
}));

vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => () => Promise.resolve(),
}));

// The host Overview re-provides a scoped STREAM binding for its import and
// migration rows, and the real hook reads the auth service of a host runtime
// this executor does not stand up. Under a connecting scope there is nothing
// to bind anyway - `null` is what the real hook answers there too - and the
// rows that ride the stream are withheld until the host is usable.
vi.mock("@/components/settings/host-scope/use-scoped-stream-binding", () => ({
  useScopedStreamBinding: () => null,
}));

vi.mock("@/hooks/rate-limits/use-rate-limit-host-scope", () => ({
  useRateLimitResolveHostScope: () => ({
    scope: hostScopeFixture({}),
    hasExplicitPick: false,
  }),
}));

// Permissions and the host Overview are the executor panels that read a host
// scope: Permissions' tab bar and Modes row sit outside `HostScopeGate`, and
// the Overview's header and tab bar render in every host state, so the
// contract mounts both under a `connecting` scope - the state where every
// host-backed body is withheld - and the fixture's `hostScope` says which
// state to serve. Permissions reads `usePersonalHostScope` (it is an Account
// page now), the Overview reads `useHostScope`, and the checklist reads the
// unscoped fleet through `useHostScopeFor`. All use the same connecting-aware
// factory. Keep the mock self-contained: the real scope and membership reader
// import each other. The ref is set per test.
const hostScopeState = vi.hoisted((): { current: "connecting" | null } => ({
  current: null,
}));
vi.mock("@/components/settings/host-scope/use-host-scope", async () => {
  const { hostScopeFixture: fixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  const useScope = () => ({
    ...fixture(
      hostScopeState.current === "connecting" ? { status: "connecting" } : {},
    ),
    shownFromRow: false,
    waitingPersonalHost: false,
    accountListsAnswered: true,
  });
  // Every panel mounts here without a host runtime. Check the entire mock
  // when a new scope is added, before a panel tries to call it.
  return {
    WINDOW_HOST_SELECTION: {
      scopedHostId: null,
      setScopedHostId: () => undefined,
      defaultsToFirstHost: false,
    },
    useHostScope: useScope,
    usePersonalHostScope: useScope,
    usePersonalComputerScope: useScope,
    useNamedHostScope: useScope,
    useAccountHostScope: useScope,
    useHostScopeFor: useScope,
    useStillLocalHostScope: useScope,
  } satisfies typeof import("@/components/settings/host-scope/use-host-scope");
});

// The Layout panel wraps itself directly in the shared watched-usage read
// (`LayoutUsageProvider`), which resolves a host scope through a real
// `HostRuntimeProvider` this suite never mounts. A pass-through here, mocked
// at the same boundary `layout-settings-panel.test.tsx` uses, keeps the anchor
// rows drawing for real without standing up that scope.
vi.mock(
  "@/components/layout-editor/inspector/provider-limit-windows",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/layout-editor/inspector/provider-limit-windows")
    >()),
    ProviderLimitWindowsReader: (props: {
      readonly children: (limits: {
        windows: ReadonlyArray<never>;
        drawnKeys: ReadonlyArray<never>;
      }) => ReactNode;
    }) => props.children({ windows: [], drawnKeys: [] }),
    LayoutUsageProvider: (props: { readonly children: ReactNode }) =>
      props.children,
  }),
);

// Sounds' host link navigates; nothing here clicks it, but its hook needs a
// router to be CALLED.
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
}));

/**
 * The always-included DOM executor for settings search.
 *
 * It walks the registry — every anchored section, every shell listed for it —
 * mounts that section's panel in that shell, and runs the DOM contract:
 * each anchored entry lands on exactly one unconcealed element where its gate
 * is on and on none where it is off, and every anchor the panel renders is one
 * of that section's indexed anchors. A section's shells live in the registry,
 * not in the panel's own suite, so the index test can check that none is
 * missing (see `settings-search-fixture-registry.ts`).
 */
const MOUNTS: {
  readonly [Section in SettingsSearchFixtureSection]: ReactNode;
} = {
  "getting-started": <GettingStartedSettingsPanel />,
  general: <GeneralSettingsPanel />,
  appearance: <AppearanceSettingsPanel />,
  "opening-behavior": <OpeningBehaviorPanel />,
  permissions: <PermissionsSettingsPanel />,
  browser: <BrowserSettingsPanel />,
  alerts: <AlertsSettingsPanel />,
  "app-notifications": <AppNotificationsSettingsPanel />,
  "app-diagnostics": <AppDiagnosticsSettingsPanel />,
  host: <HostsPage />,
  sandboxes: <SandboxesSettingsPanel />,
};

const executed = new Set<string>();

afterEach(() => {
  cleanup();
  hostScopeState.current = null;
  setMobileApp(false);
  setPhoneLayoutOnly(false);
  (globalThis as { runnerHost?: unknown }).runnerHost = undefined;
  vi.unstubAllEnvs();
  useSettingsStore.setState({ soundtrackEnabled: false });
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
  useSettingsSearchStore.setState({
    query: "",
    pendingReveal: null,
    handoffPending: false,
  });
  useAppearancePageStore.getState().reset();
});

describe("settings search fixtures", () => {
  for (const fixture of SETTINGS_SEARCH_FIXTURES) {
    for (const shell of fixture.shells) {
      it(`${fixture.section} lands every result with ${shell.name}`, () => {
        hostScopeState.current = fixture.hostScope;
        let mounted: SettingsAvailabilityContext | null = null;
        const container = mountInShell(
          shell.context,
          MOUNTS[fixture.section],
          (context) => {
            mounted = context;
          },
          fixture.section === "permissions" || fixture.section === "sandboxes",
        );

        // The context the contract is judged by must be the shell the panel
        // actually resolved, or the zero-target half proves nothing.
        expect(mounted).toEqual(shell.context);
        // Layout and Appearance show only one tab's rows at a time, so their
        // anchors cannot all be judged visible from this one static mount -
        // each is checked after navigating to it, the way a real search
        // result would.
        const assert =
          fixture.section === "appearance"
            ? assertSettingsSearchTargetsByNavigation
            : assertSettingsSearchTargets;
        assert(fixture.section, shell.context, container);
        if (fixture.section === "appearance") {
          assertLayoutRegionMatchesForm(shell.context, container);
        }
        executed.add(`${fixture.section} / ${shell.name}`);
      });
    }
  }

  // Runs last: a loop that skipped a registered shell would otherwise pass by
  // asserting nothing about it.
  it("mounted every registered shell", () => {
    const registered = SETTINGS_SEARCH_FIXTURES.flatMap((fixture) =>
      fixture.shells.map((shell) => `${fixture.section} / ${shell.name}`),
    );
    expect([...executed].sort()).toEqual([...registered].sort());
  });
});

/**
 * The regions search offers for this shell are the regions the form draws.
 * Dividers and provider rows carry `data-sortable-id` too, so only registry
 * region ids count. Access is checked by name: read off its gate alone, both
 * sides of the comparison would move together.
 */
function assertLayoutRegionMatchesForm(
  context: SettingsAvailabilityContext,
  container: HTMLElement,
): void {
  const regionIds = new Set<string>(
    LAYOUT_REGION_LIST.map((region) => region.id),
  );
  const offered = LAYOUT_REGION_ENTRIES.flatMap((entry) =>
    entry.region !== null && entry.availableWhen(context) ? [entry.region] : [],
  );
  const drawn = [
    ...container.querySelectorAll("[data-sortable-id], [data-region-section]"),
  ].flatMap((node) => {
    const id =
      node.getAttribute("data-sortable-id") ??
      node.getAttribute("data-region-section");
    return id !== null && regionIds.has(id) ? [id] : [];
  });
  const drawnIds = [...new Set(drawn)].sort();
  expect(drawnIds).toEqual([...new Set(offered)].sort());
  expect(drawnIds.includes("access")).toBe(!context.phoneLayout);
}

/**
 * Mounts `panel` in exactly the shell `context` describes: its runner host (or
 * none), the window-level feature-settings and recording bridges, the
 * mobile-app flag, whether the phone layout is drawn (the installed app draws it
 * at every width), and whether the build has a soundtrack to play (a development
 * build does) and whether Music is on.
 */
function mountInShell(
  context: SettingsAvailabilityContext,
  panel: ReactNode,
  onContext: (context: SettingsAvailabilityContext) => void,
  needsHostRuntime: boolean,
): HTMLElement {
  setMobileApp(context.mobileApp);
  setPhoneLayoutOnly(context.phoneLayout);
  setWindowBridges(context);
  if (context.soundtrackOffered) vi.stubEnv("MODE", "development");
  useSettingsStore.setState({
    soundtrackEnabled: context.soundtrackOn,
    tracyEnabled: context.tracyOn,
  });
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
      mutations: { retry: false },
    },
  });
  const tree = (
    <>
      <ShellProbe onContext={onContext} />
      {panel}
    </>
  );
  const shellTree =
    context.runnerHost === null ? (
      tree
    ) : (
      <RunnerHostProvider runnerHost={context.runnerHost}>
        {tree}
      </RunnerHostProvider>
    );
  const panelTree = needsHostRuntime ? (
    <HostRuntimeTestProvider>
      <RunnerHostContext.Provider value={context.runnerHost}>
        {shellTree}
      </RunnerHostContext.Provider>
    </HostRuntimeTestProvider>
  ) : (
    shellTree
  );
  return render(
    <QueryClientProvider client={queryClient}>{panelTree}</QueryClientProvider>,
  ).container;
}

function ShellProbe(props: {
  readonly onContext: (context: SettingsAvailabilityContext) => void;
}): ReactNode {
  props.onContext(useSettingsAvailabilityContext());
  return null;
}

const RECORDING_CHANNEL: RecordingSaveChannel = {
  open: () => Promise.resolve({ kind: "refused" }),
  append: () => Promise.resolve({ kind: "ok" }),
  close: () => Promise.resolve({ kind: "ok" }),
  reveal: () => Promise.resolve(false),
  onFinishRequested: () => () => undefined,
};

function setWindowBridges(context: SettingsAvailabilityContext): void {
  const {
    featureSettings,
    soundtrackRecordingOffered,
    soundtrackSetPiecesOffered,
  } = context;
  (globalThis as { runnerHost?: unknown }).runnerHost =
    featureSettings === null &&
    !soundtrackRecordingOffered &&
    !soundtrackSetPiecesOffered
      ? undefined
      : {
          platform: { featureSettings },
          soundtrackRecording: soundtrackRecordingOffered
            ? RECORDING_CHANNEL
            : null,
          ...(soundtrackSetPiecesOffered
            ? {
                soundtrackSourceAvailable: true,
                readSoundtrackSet: () =>
                  Promise.resolve({ kind: "unavailable" as const }),
              }
            : {}),
        };
}
