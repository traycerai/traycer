import type {
  HostLifecycleView,
  IHostLifecycleHost,
  IPushPermissionHost,
} from "@traycer-clients/shared/platform/runner-host";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";
import type { FeatureSettingsBridge } from "@/lib/desktop-feature-settings";
import type { SettingsAvailabilityContext } from "@/lib/settings/settings-availability";
import type { SettingsSectionId } from "@/lib/settings-sections";
import type {
  DesktopAppUpdateSnapshot,
  DesktopAppUpdatesBridge,
  DesktopZoomBridge,
} from "@/lib/windows/types";

/**
 * Every shell each anchored section's panel is mounted in by the fixture
 * executor (`settings-search-fixtures.test.tsx`), which runs the DOM contract
 * (`assertSettingsSearchTargets`) for each one.
 *
 * Data only — no panel is imported here — so the index test can check the
 * registry itself: every section with an anchored entry must be listed, and
 * every anchored entry must be available in at least one of its section's
 * shells. Without the second rule, an entry whose gate no listed shell turns
 * on would only ever be asserted ABSENT, which a missing row passes too.
 *
 * Each context turns on one gate at a time — every bridge absent, each bridge
 * alone, mobile and not — so an entry left always-available while its row is
 * gated fails the shell whose gate is off.
 */
export interface SettingsSearchFixtureShell {
  readonly name: string;
  readonly context: SettingsAvailabilityContext;
}

export interface SettingsSearchFixture {
  readonly section: SettingsSectionId;
  /**
   * The host-scope state the executor mounts a host-scoped section under.
   * `"connecting"` is the state where `HostScopeGate` withholds a page's body,
   * so only an element OUTSIDE the gate can be asserted to land; `null` means
   * the section is not host-scoped, or its panel needs no scope to render.
   */
  readonly hostScope: "connecting" | null;
  readonly shells: ReadonlyArray<SettingsSearchFixtureShell>;
}

const FEATURE_SETTINGS: FeatureSettingsBridge = {
  get: () => Promise.resolve({ agentFeedback: true }),
  setAgentFeedbackEnabled: (enabled: boolean) =>
    Promise.resolve({ agentFeedback: enabled }),
};

const DESKTOP_ZOOM: DesktopZoomBridge = {
  ladder: [90, 100, 110],
  get: () => Promise.resolve(100),
  set: (percent: number) => Promise.resolve(percent),
  stepIn: () => Promise.resolve(110),
  stepOut: () => Promise.resolve(90),
  reset: () => Promise.resolve(100),
  onChange: () => ({ dispose: () => undefined }),
};

const IDLE_DESKTOP_APP_SNAPSHOT: DesktopAppUpdateSnapshot = {
  sequence: 0,
  status: "idle",
  currentVersion: "",
  allowPrerelease: false,
  latestVersion: null,
  latestCompatibilityEpoch: null,
  downloadProgress: null,
  installBlockedReason: null,
  installGuidance: null,
  installInFlight: false,
  errorMessage: null,
  lastCheckedAt: null,
  lastCheckIntent: null,
};

const DESKTOP_APP_UPDATES: DesktopAppUpdatesBridge = {
  getSnapshot: () => Promise.resolve(IDLE_DESKTOP_APP_SNAPSHOT),
  checkForUpdates: () => Promise.resolve(IDLE_DESKTOP_APP_SNAPSHOT),
  setAllowPrerelease: () =>
    Promise.resolve({
      outcome: "unchanged",
      snapshot: IDLE_DESKTOP_APP_SNAPSHOT,
    }),
  downloadUpdate: () => Promise.resolve(IDLE_DESKTOP_APP_SNAPSHOT),
  installUpdate: () => Promise.resolve(IDLE_DESKTOP_APP_SNAPSHOT),
  resolveCompatRecovery: () =>
    Promise.resolve({
      route: "manual",
      rcCandidateVersion: null,
      stagedVersion: null,
    }),
  onChange: () => ({ dispose: () => undefined }),
};

const PUSH_PERMISSION: IPushPermissionHost = {
  get: () => Promise.resolve("granted"),
  getRegistrationState: () => "registered",
  retryRegistration: () => Promise.resolve(),
  request: () => Promise.resolve("granted"),
  openSettings: () => Promise.resolve(),
  getMutedSeverities: (_userId) => Promise.resolve([]),
  setMutedSeverities: (_userId, _set) => Promise.resolve(),
  onChange: () => ({ dispose: () => undefined }),
};

const SYSTEM_SETTINGS = { open: () => Promise.resolve() };

const HOST_LIFECYCLE_VIEW: HostLifecycleView = {
  desired: { mode: "background", rev: 0, updatedBy: null, updatedAt: null },
  applied: {
    localHostCapability: "managed",
    supervisor: "enforcing",
    admittedAs: null,
  },
  pending: "none",
};

const HOST_LIFECYCLE: IHostLifecycleHost = {
  get: () => Promise.resolve(HOST_LIFECYCLE_VIEW),
  set: () => Promise.resolve({ kind: "applied", view: HOST_LIFECYCLE_VIEW }),
  onChange: () => ({ dispose: () => undefined }),
  quit: null,
};

const BASE_HOST = createFakeRunnerHost({});

function notificationsHost(options: {
  readonly system: boolean;
  readonly push: boolean;
}): SettingsAvailabilityContext {
  return {
    runnerHost: createFakeRunnerHost({
      pushPermission: options.push ? PUSH_PERMISSION : null,
      notifications: {
        ...BASE_HOST.notifications,
        systemSettings: options.system ? SYSTEM_SETTINGS : null,
      },
    }),
    featureSettings: null,
    mobileApp: false,
    webApp: false,
    phoneLayout: false,
    soundtrackOffered: false,
    soundtrackRecordingOffered: false,
    soundtrackOn: false,
    tracyOn: true,
  };
}

const NO_BRIDGES: SettingsAvailabilityContext = {
  runnerHost: null,
  featureSettings: null,
  mobileApp: false,
  webApp: false,
  phoneLayout: false,
  soundtrackOffered: false,
  soundtrackRecordingOffered: false,
  soundtrackOn: false,
  tracyOn: true,
};

export const SETTINGS_SEARCH_FIXTURES = [
  {
    section: "members",
    hostScope: "connecting",
    shells: [
      {
        name: "a picked team and a host still connecting",
        context: { ...NO_BRIDGES, runnerHost: createFakeRunnerHost({}) },
      },
    ],
  },
  // The checklist's always-on cards (start a task, install) own anchors and
  // render with and without a runner host, which is what these two shells
  // assert. Credits is gated on a staged sandbox, so it contributes to the
  // page rather than owning an anchor.
  {
    section: "getting-started",
    hostScope: null,
    shells: [
      { name: "no runner host", context: NO_BRIDGES },
      {
        name: "a runner host",
        context: { ...NO_BRIDGES, runnerHost: createFakeRunnerHost({}) },
      },
    ],
  },
  // Profile and sign-in is an Account page that reads no host, so its anchors
  // land while one is still connecting. The page reads the runner host for the
  // website's address, hence the one it is mounted with.
  {
    section: "profile",
    hostScope: "connecting",
    shells: [
      {
        name: "a signed-in person and a host still connecting",
        context: { ...NO_BRIDGES, runnerHost: createFakeRunnerHost({}) },
      },
    ],
  },
  {
    section: "general",
    hostScope: null,
    shells: [
      { name: "every bridge absent", context: NO_BRIDGES },
      {
        name: "only the feature-settings bridge",
        context: { ...NO_BRIDGES, featureSettings: FEATURE_SETTINGS },
      },
      {
        name: "the installed mobile app",
        context: { ...NO_BRIDGES, mobileApp: true, phoneLayout: true },
      },
      {
        name: "only the desktop host lifecycle bridge",
        context: {
          ...NO_BRIDGES,
          runnerHost: createFakeRunnerHost({ hostLifecycle: HOST_LIFECYCLE }),
        },
      },
      {
        name: "only the desktop power bridge",
        context: {
          ...NO_BRIDGES,
          runnerHost: Object.assign(createFakeRunnerHost({}), {
            power: { setSleepBlocked: () => Promise.resolve() },
          }),
        },
      },
      {
        name: "only the desktop app-updates bridge",
        context: {
          ...NO_BRIDGES,
          runnerHost: Object.assign(createFakeRunnerHost({}), {
            appUpdates: DESKTOP_APP_UPDATES,
          }),
        },
      },
    ],
  },
  {
    section: "appearance",
    hostScope: null,
    shells: [
      { name: "no runner host", context: NO_BRIDGES },
      {
        name: "a runner host without the zoom bridge",
        context: { ...NO_BRIDGES, runnerHost: createFakeRunnerHost({}) },
      },
      {
        name: "the zoom bridge",
        context: {
          ...NO_BRIDGES,
          runnerHost: createFakeRunnerHost({ zoom: DESKTOP_ZOOM }),
        },
      },
      // The small-screen footer's switch exists wherever the phone layout is
      // drawn. Desktop-only layout rows are absent there, including the
      // installed app, which draws the phone layout at every width.
      {
        name: "a narrow browser tab",
        context: {
          ...NO_BRIDGES,
          runnerHost: createFakeRunnerHost({}),
          phoneLayout: true,
        },
      },
      {
        name: "the installed mobile app",
        context: {
          ...NO_BRIDGES,
          runnerHost: createFakeRunnerHost({}),
          mobileApp: true,
          webApp: false,
          phoneLayout: true,
        },
      },
    ],
  },
  // The Links group hides in the installed mobile app, where every web link
  // opens in the phone's own browser; tile placement renders everywhere.
  {
    section: "opening-behavior",
    hostScope: null,
    shells: [
      { name: "every bridge absent", context: NO_BRIDGES },
      {
        name: "the installed mobile app",
        context: { ...NO_BRIDGES, mobileApp: true, phoneLayout: true },
      },
    ],
  },
  // Every anchored entry on this page (search, browser placement,
  // agent-opened tabs) renders unconditionally; the dev-origins/website-
  // sessions groups are host/data-gated but only `contributesTo: "page"`, so
  // they carry no anchor of their own and need no separate shell to prove.
  {
    section: "browser",
    hostScope: null,
    shells: [{ name: "every bridge absent", context: NO_BRIDGES }],
  },
  {
    section: "alerts",
    hostScope: null,
    shells: [
      {
        name: "every bridge absent",
        context: notificationsHost({ system: false, push: false }),
      },
      {
        name: "only the OS notification-settings bridge",
        context: notificationsHost({ system: true, push: false }),
      },
      {
        name: "the website",
        context: {
          ...NO_BRIDGES,
          webApp: true,
          runnerHost: createFakeRunnerHost({
            notifications: {
              ...BASE_HOST.notifications,
              browserPermission: {
                get: () => Promise.resolve("prompt"),
                request: () => Promise.resolve("granted"),
                onChange: () => ({ dispose: () => undefined }),
              },
            },
          }),
        },
      },
      {
        name: "only the push-permission bridge",
        context: notificationsHost({ system: false, push: true }),
      },
      {
        name: "both bridges",
        context: notificationsHost({ system: true, push: true }),
      },
    ],
  },
  // Sounds: the soundtrack's rows exist only in a build with something to play,
  // and not yet on the phone.
  {
    section: "app-notifications",
    hostScope: null,
    shells: [
      { name: "a build with nothing to play", context: NO_BRIDGES },
      {
        name: "a build with something to play",
        context: { ...NO_BRIDGES, soundtrackOffered: true },
      },
      {
        name: "a build with something to play, with Music on",
        context: { ...NO_BRIDGES, soundtrackOffered: true, soundtrackOn: true },
      },
      {
        name: "a desktop that can save a recording",
        context: {
          ...NO_BRIDGES,
          soundtrackOffered: true,
          soundtrackRecordingOffered: true,
        },
      },
      {
        name: "the installed app, in a build with something to play",
        context: {
          ...NO_BRIDGES,
          mobileApp: true,
          webApp: false,
          phoneLayout: true,
          soundtrackOffered: true,
        },
      },
    ],
  },
  {
    section: "app-diagnostics",
    hostScope: null,
    shells: [
      {
        name: "a runner host with no desktop bridges",
        context: { ...NO_BRIDGES, runnerHost: createFakeRunnerHost({}) },
      },
    ],
  },
  // Permissions is host-scoped, but its tab bar and the Modes tab's app-scoped
  // rows sit outside `HostScopeGate`, so they land while the host is still
  // connecting - the one state where the gated tabs' bodies are withheld.
  {
    section: "permissions",
    hostScope: "connecting",
    shells: [{ name: "a host still connecting", context: NO_BRIDGES }],
  },
  // The Overview is host-scoped too, and its header and tab bar render for
  // every host in every state: each tab body decides for itself what it can
  // show, so the five triggers land while the host is still connecting - the
  // state where no body can read anything. The page reads the runner host for
  // its local-only doctor repairs, hence the one it is mounted with.
  {
    section: "host",
    hostScope: "connecting",
    shells: [
      {
        name: "a host still connecting",
        context: { ...NO_BRIDGES, runnerHost: createFakeRunnerHost({}) },
      },
    ],
  },
  // All three of Sandboxes' tab triggers render in every state of the page's
  // reads, so one shell is enough, and they land with no usable host. The page
  // reads the runner host for the team's usage link, hence the one it is
  // mounted with.
  {
    section: "sandboxes",
    hostScope: "connecting",
    shells: [
      {
        name: "a host still connecting",
        context: { ...NO_BRIDGES, runnerHost: createFakeRunnerHost({}) },
      },
    ],
  },
] as const satisfies ReadonlyArray<SettingsSearchFixture>;

/** The sections the executor must know how to mount. */
export type SettingsSearchFixtureSection =
  (typeof SETTINGS_SEARCH_FIXTURES)[number]["section"];
