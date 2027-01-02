import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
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
import { MembersSettingsPanel } from "@/components/settings/environment/members-settings-panel";
import { HostsPage } from "@/components/settings/hosts/hosts-page";
import { LAYOUT_REGION_ENTRIES } from "@/components/layout-editor/layout-search.definitions";
import { LAYOUT_REGION_LIST } from "@/components/layout-editor/regions/region-facts";
import { OpeningBehaviorPanel } from "@/components/settings/panels/opening-behavior-panel";
import { ProfileSettingsPanel } from "@/components/settings/panels/profile-settings-panel";
import { PermissionsSettingsPanel } from "@/components/settings/panels/permissions-settings-panel";
import { SandboxesSettingsPanel } from "@/components/settings/environment/sandboxes-page-slot";
import { useSettingsAvailabilityContext } from "@/hooks/settings/use-settings-availability-context";
import type { RecordingSaveChannel } from "@/lib/soundtrack/recording";
import { sourceBridge } from "@/lib/soundtrack/__tests__/source-bridge";
import { setMobileApp, setPhoneLayoutOnly, setWebApp } from "@/lib/mobile-app";
import type { SettingsAvailabilityContext } from "@/lib/settings/settings-availability";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { HostRuntimeTestProvider } from "@/lib/host/__tests__/host-runtime-test-provider";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useAppearancePageStore } from "@/stores/settings/appearance-page-store";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsStore } from "@/stores/settings/settings-store";

// Layout's provider list is read through the WATCHED host's scope. It carries
// no anchors - the set exists only for providers a host has reported - so the
// contract needs the page mounted, not connected, and resolving a real scope
// would need a whole host runtime for content this test never asserts. Mocked
// at the same boundary the panel's own suite uses.
vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return {
    ...actual,
    useHostClient: () => null,
    useOptionalHostClient: () => null,
    // Profile, the one with a person, mounts no host runtime and asks the auth
    // service only whether this shell can change an email.
    useAuthService: () =>
      authUserState.current === null
        ? actual.useAuthService()
        : { canUpdateUserEmail: () => true },
  };
});

vi.mock("@/hooks/epics/use-cloud-epic-tasks-query", () => ({
  useCloudEpicTasksQuery: () => ({ tasks: [] }),
}));

// Profile draws its Email row only for an answered, signed-in person.
const authUserState = vi.hoisted((): { current: AuthenticatedUser | null } => ({
  current: null,
}));

// The query options stay real: Sandboxes observes the signed-in user with them.
vi.mock("@/hooks/auth/use-auth-user-query", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/auth/use-auth-user-query")
  >()),
  useAuthUser: () => ({ data: authUserState.current }),
  useAuthRereadUser: () => () => Promise.resolve(null),
  useAuthUserWhen: () => ({ data: null }),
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
// Give the move card no computer to report on.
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

// Permissions, Members and Sandboxes mount a host runtime. The connecting
// Overview has no stream binding and withholds import and migration rows.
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
  // Keep the full mock checked as new scopes are added.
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

// Appearance has no host runtime. Bypass the watched usage read so the
// real layout anchors can render without resolving a host scope.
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
  members: <MembersSettingsPanel />,
  profile: <ProfileSettingsPanel />,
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
  authUserState.current = null;
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useSettingsEnvironmentPickStore.getState().setPick(null);
  setMobileApp(false);
  setWebApp(false);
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
        if (fixture.section === "members") {
          useSettingsEnvironmentPickStore.getState().setPick({
            kind: "team",
            environmentId: "env-team",
          });
        }
        if (fixture.section === "profile") {
          const person = createAuthenticatedUserFixture(undefined);
          authUserState.current = person;
          useAuthStore.getState().setSignedIn(
            {
              userId: person.user.id,
              userName: "Ada",
              email: "ada@example.com",
            },
            { userId: person.user.id, username: "ada" },
            [],
          );
        }
        let mounted: SettingsAvailabilityContext | null = null;
        const container = mountInShell(
          shell.context,
          MOUNTS[fixture.section],
          (context) => {
            mounted = context;
          },
          fixture.section === "permissions" ||
            fixture.section === "sandboxes" ||
            fixture.section === "members",
        );

        // The context the contract is judged by must be the shell the panel
        // actually resolved, or the zero-target half proves nothing.
        expect(mounted).toEqual(shell.context);
        // Appearance shows one tab at a time. Navigate to each result before
        // checking its anchor.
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
 * at every width), whether the build has a soundtrack to play (the source
 * bridge says so) and whether Music is on.
 */
function mountInShell(
  context: SettingsAvailabilityContext,
  panel: ReactNode,
  onContext: (context: SettingsAvailabilityContext) => void,
  needsHostRuntime: boolean,
): HTMLElement {
  setMobileApp(context.mobileApp);
  setWebApp(context.webApp);
  setPhoneLayoutOnly(context.phoneLayout);
  setWindowBridges(context);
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
  const { featureSettings, soundtrackOffered, soundtrackRecordingOffered } =
    context;
  (globalThis as { runnerHost?: unknown }).runnerHost =
    featureSettings === null &&
    !soundtrackOffered &&
    !soundtrackRecordingOffered
      ? undefined
      : {
          platform: { featureSettings },
          soundtrackRecording: soundtrackRecordingOffered
            ? RECORDING_CHANNEL
            : null,
          ...(soundtrackOffered ? sourceBridge(null) : {}),
        };
}
