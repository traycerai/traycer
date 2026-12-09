import {
  fetchEnvironmentTransport,
  type EnvironmentTransport,
  type EnvironmentTransportAnswer,
  type EnvironmentTransportRequest,
} from "@traycer-clients/shared/environment/environment-cloud";
import type { EnvironmentDirectoryResult } from "@traycer-clients/shared/host-client/environment-directory";
import {
  createHostTokenSource,
  createMemoryHostTokenPersistence,
  type HostTokenSource,
} from "@traycer-clients/shared/auth/host-token-source";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import { AuthService } from "@/lib/auth/auth-service";
import type { SelectionAuthorityClient } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import {
  createInProcessSelectionAuthority,
  inertLocalHostOutageSignal,
  InMemoryAuthorityIdentitySource,
  InMemoryHostFleetSource,
  InMemoryPreferredHostStore,
  unavailableLocalHostEnsurePort,
} from "@traycer-clients/shared/host-selection/in-process-selection-authority";
import {
  createIncrementingIncarnationIds,
  silentAuthorityLog,
  type AuthorityClock,
} from "@traycer-clients/shared/host-selection/selection-authority-engine";

export interface FakeEnvironmentCloudAuthOptions {
  readonly listEnvironments: () => Promise<EnvironmentDirectoryResult>;
  readonly transport: EnvironmentTransport;
}

export interface FakeEnvironmentCloudServicesOptions extends FakeEnvironmentCloudAuthOptions {
  readonly runnerHostOverrides: Partial<IRunnerHost>;
}

export interface FakeEnvironmentCloudServices {
  readonly auth: AuthService;
  readonly runnerHost: IRunnerHost;
}

export function createFakeEnvironmentCloudServices(
  options: FakeEnvironmentCloudServicesOptions,
): FakeEnvironmentCloudServices {
  const runnerHost = createFakeRunnerHost({
    ...options.runnerHostOverrides,
    listEnvironments: () => options.listEnvironments(),
    environmentTransport: options.transport,
  });
  const auth = new AuthService({ runnerHost });
  auth.listEnvironments = () => runnerHost.listEnvironments("test-bearer");
  auth.environmentCloud = () => ({
    authnBaseUrl: runnerHost.authnBaseUrl,
    bearer: {
      kind: "cloud",
      getBearerToken: () => "test-bearer",
    },
    transport: runnerHost.environmentTransport,
    onOriginSignIn: () => true,
  });
  return { auth, runnerHost };
}

export function createFakeEnvironmentCloudAuth(
  options: FakeEnvironmentCloudAuthOptions,
): AuthService {
  return createFakeEnvironmentCloudServices({
    ...options,
    runnerHostOverrides: {},
  }).auth;
}

export function createFakeEnvironmentCloudTransport(options: {
  readonly environments: () => readonly EnvironmentDescriptorV11[];
  readonly onRequest?: (
    request: EnvironmentTransportRequest,
  ) =>
    | EnvironmentTransportAnswer
    | null
    | Promise<EnvironmentTransportAnswer | null>;
}): EnvironmentTransport {
  return async (request) => {
    const customAnswer = await options.onRequest?.(request);
    if (customAnswer !== null && customAnswer !== undefined) {
      return customAnswer;
    }
    return (
      answerEnvironmentHostRead(request, options.environments()) ??
      answerEnvironmentGetRead(request) ?? { status: 404, text: "{}" }
    );
  };
}

function answerEnvironmentHostRead(
  request: EnvironmentTransportRequest,
  environments: readonly EnvironmentDescriptorV11[],
): EnvironmentTransportAnswer | null {
  const url = new URL(request.url);
  const route =
    /\/api\/v3\/environments\/([^/]+)\/(hosts|members|review)$/u.exec(
      url.pathname,
    );
  if (route === null) return null;

  const environmentId = decodeURIComponent(route[1]);
  const row = environments.find(
    (environment) => environment.environmentId === environmentId,
  );
  switch (route[2]) {
    case "hosts":
      return jsonEnvironmentAnswer({
        hosts: url.searchParams.has("include")
          ? []
          : Array.from({ length: row?.hostCount ?? 0 }, () => ({
              purgePending: false,
            })),
      });
    case "members":
      if (row === undefined || row.providerHandle === null) {
        return { status: 404, text: "{}" };
      }
      return jsonEnvironmentAnswer({
        viewer: { effectiveRole: row.effectiveRole },
      });
    case "review":
      return jsonEnvironmentAnswer({ review: null });
    default:
      return null;
  }
}

function answerEnvironmentGetRead(
  request: EnvironmentTransportRequest,
): EnvironmentTransportAnswer | null {
  if (request.method !== "GET") return null;
  const pathname = new URL(request.url).pathname;
  const responses = [
    ["/items", { items: [] }],
    ["/revision", { revision: 0 }],
    ["/mcp-servers", { servers: [] }],
    ["/secrets/harness-connections", { connections: [] }],
    ["/secrets", { secrets: [], removed: [] }],
  ] as const;
  const match = responses.find(([suffix]) => pathname.endsWith(suffix));
  return match === undefined ? null : jsonEnvironmentAnswer(match[1]);
}

export function jsonEnvironmentAnswer(
  body: unknown,
): EnvironmentTransportAnswer {
  return { status: 200, text: JSON.stringify(body) };
}

/**
 * The engine arms a deadline timer to retry a refused local ensure, and the
 * default authority's port refuses every ensure, so on a real clock the
 * authority would tick every 30 s for as long as its host lives. A suite that
 * drains its fake clock fires that timer and the engine arms the next, so the
 * clock never goes quiet. The fixture's authority arms nothing: its clock
 * reads the wall time and never schedules.
 */
const FIXTURE_AUTHORITY_CLOCK: AuthorityClock = {
  now: () => Date.now(),
  schedule: () => () => {},
};

/**
 * Browser/dev topology (D16): the same in-window authority engine
 * `MockRunnerHost` mounts, seeded with a single usable local host so app-boot
 * suites that render through `HostRuntimeProvider` get a real derivation
 * instead of the always-refused inert double - see the doc comment below.
 */
function createDefaultLocalSelectionAuthority(localHostId: string): {
  readonly client: SelectionAuthorityClient;
  readonly republish: () => void;
} {
  const fleet = new InMemoryHostFleetSource({
    revision: 0,
    identityGeneration: 0,
    localHostId,
    hosts: [
      {
        hostId: localHostId,
        kind: "local" as const,
        teamOwned: false,
        route: "direct",
      },
    ],
  });
  const identity = new InMemoryAuthorityIdentitySource(null);
  const mount = createInProcessSelectionAuthority({
    fleet,
    identity,
    localHostEnsure: unavailableLocalHostEnsurePort,
    localOutage: inertLocalHostOutageSignal,
    preferredStore: new InMemoryPreferredHostStore(),
    clock: FIXTURE_AUTHORITY_CLOCK,
    newIncarnationId: createIncrementingIncarnationIds(),
    log: silentAuthorityLog,
    poolConfigured: false,
  });
  fleet.publish(identity.current().generation, localHostId, [
    {
      hostId: localHostId,
      kind: "local" as const,
      teamOwned: false,
      route: "direct",
    },
  ]);
  return {
    client: mount.client,
    // What a real shell's fleet refresh does when its read succeeds: publish
    // the fleet it read, here the one this authority already serves.
    republish: () => {
      const current = fleet.snapshot();
      fleet.publish(
        current.identityGeneration,
        current.localHostId,
        current.hosts,
      );
    },
  };
}

/**
 * Shared `IRunnerHost` stub base for renderer/bridge-provider tests that need
 * a fully-typed host without the real desktop IPC/HTTP backing. Every field
 * here is a deterministic no-op; pass `overrides` for whatever a given test
 * actually exercises (spies, `hostTray`/`hostManagement` doubles, etc.).
 */
/** A token source that never mints: the fake has no verified sign-in. */
export function inertHostTokenSource(): HostTokenSource {
  return createHostTokenSource({
    persistence: createMemoryHostTokenPersistence(),
    mint: () => Promise.resolve({ kind: "no-sign-in" }),
    signIn: null,
    now: () => 0,
  });
}

/** Stores a fresh token for the pair, which `tokens` announces as a change. */
export async function adoptHostToken(
  tokens: HostTokenSource,
  userId: string,
  hostId: string,
): Promise<void> {
  await tokens.adopt(
    userId,
    hostId,
    {
      token: `host-token-${hostId}`,
      expiresAtMs: Date.now() + 3_600_000,
    },
    tokens.era(userId),
    () => true,
  );
}

export async function heldHostTokenSource(
  userId: string,
  hostId: string,
): Promise<HostTokenSource> {
  const tokens = inertHostTokenSource();
  await adoptHostToken(tokens, userId, hostId);
  return tokens;
}

export function createFakeRunnerHost(
  overrides: Partial<IRunnerHost>,
): IRunnerHost {
  const authority = createDefaultLocalSelectionAuthority("fake-local-host");
  const base: IRunnerHost = {
    browserView: null,
    sandboxArtifacts: null,
    hostPageView: null,
    signInUrl: "https://auth.example.invalid/sign-in",
    authnBaseUrl: "https://auth.example.invalid",
    environmentTransport: fetchEnvironmentTransport,
    relayBaseUrl: "wss://relay.example.invalid/attach",
    poolBaseUrl: "",
    hasLocalHost: true,
    sandboxControlUnavailableReason: null,
    canCopyImages: true,
    validateAuthTokenIdentity: () =>
      Promise.resolve({ kind: "rejected" as const }),
    listRegisteredHosts: () =>
      Promise.resolve({ kind: "network-error" as const }),
    // The membership announcement the renderer makes when it observes a fleet
    // change (redesign P1.2 F6). It republishes the default authority's own
    // fleet, so `published` is true of that authority; a test that overrides
    // `selectionAuthority` overrides this with it, exactly as a real shell
    // pairs the two.
    refreshHostFleet: () => {
      authority.republish();
      return Promise.resolve({ kind: "published" as const });
    },
    fleetHoldsListing: () => false,
    // `null` = this shell owns no registry cadence, so a consumer keeps its own
    // timer. The same answer the browser/dev topology gives.
    onRegisteredHostsChange: () => null,
    listUserSessions: () => Promise.resolve({ kind: "network-error" as const }),
    revokeUserSession: () =>
      Promise.resolve({ kind: "network-error" as const }),
    revokeAllSessions: () =>
      Promise.resolve({ kind: "network-error" as const }),
    mintHostCredential: () =>
      Promise.resolve({ kind: "network-error" as const }),
    hostTokens: inertHostTokenSource(),
    requestStepUpChallenge: () =>
      Promise.resolve({ kind: "network-error" as const }),
    verifyStepUpChallenge: () =>
      Promise.resolve({ kind: "network-error" as const }),
    mintLinkLoginCode: () =>
      Promise.resolve({ kind: "network-error" as const }),
    linkLoginStatus: () => Promise.resolve({ kind: "network-error" as const }),
    respondLinkLogin: () => Promise.resolve({ kind: "network-error" as const }),
    linkCodeScanner: null,
    linkLoginDeepLinks: null,
    deviceDescriber: null,
    updateHostVersionPolicy: () =>
      Promise.resolve({ kind: "network-error" as const }),
    readHostOwnership: () => Promise.resolve({ kind: "unauthorized" as const }),
    listTeamComputers: () => Promise.resolve({ kind: "unauthorized" as const }),
    mintTeamComputerInstallToken: () =>
      Promise.resolve({ kind: "unauthorized" as const }),
    releaseTeamComputer: () =>
      Promise.resolve({ kind: "unauthorized" as const }),
    deregisterHostFromAccount: () =>
      Promise.resolve({ kind: "network-error" as const }),
    listSandboxSetupBuilds: () => Promise.resolve({ kind: "route-missing" }),
    readSandboxSetupBuildLog: () => Promise.resolve({ kind: "route-missing" }),
    rebuildSandboxSetup: () => Promise.resolve({ kind: "route-missing" }),
    useSandboxSetupBuild: () => Promise.resolve({ kind: "route-missing" }),
    listSandboxes: () =>
      Promise.resolve({ kind: "network-error" as const, detail: "fake" }),
    listEnvironments: () => Promise.resolve({ kind: "unauthorized" as const }),
    getTeamChatAutoArchive: () =>
      Promise.resolve({ kind: "unauthorized" as const }),
    setTeamChatAutoArchive: () =>
      Promise.resolve({ kind: "unauthorized" as const }),
    saveAutoPolicy: () => Promise.resolve({ kind: "unauthorized" as const }),
    attachTaskEnvironment: () =>
      Promise.resolve({ kind: "unauthorized" as const }),
    getSandboxCost: () => Promise.resolve({ kind: "unauthorized" as const }),
    getSandbox: () => Promise.resolve({ kind: "unauthorized" as const }),
    getSandboxCosts: () =>
      Promise.resolve({ kind: "network-error" as const, detail: "fake" }),
    getSandboxCatalogue: () =>
      Promise.resolve({ kind: "network-error" as const, detail: "fake" }),
    getTraycerModels: () =>
      Promise.resolve({ kind: "network-error" as const, detail: "fake" }),
    createSandbox: () =>
      Promise.resolve({ kind: "network-error" as const, detail: "fake" }),
    destroySandbox: () =>
      Promise.resolve({ kind: "network-error" as const, detail: "fake" }),
    patchSandbox: () =>
      Promise.resolve({ kind: "network-error" as const, detail: "fake" }),
    updateSandboxVersionPolicy: () =>
      Promise.resolve({ kind: "network-error" as const, detail: "fake" }),
    keepSandbox: () =>
      Promise.resolve({ kind: "network-error" as const, detail: "fake" }),
    runSandboxVerb: () =>
      Promise.resolve({ kind: "network-error" as const, detail: "fake" }),
    // As a server without the route answers: no Automations entry anywhere.
    getSandboxAutomation: () =>
      Promise.resolve({
        kind: "ok" as const,
        automation: { available: false, sandbox: null, pods: [] },
      }),
    openSandboxAutomation: () =>
      Promise.resolve({ kind: "network-error" as const, detail: "fake" }),
    readSlackApp: () =>
      Promise.resolve({ kind: "network-error" as const, detail: "fake" }),
    getSlackAppManifest: () =>
      Promise.resolve({ kind: "network-error" as const, detail: "fake" }),
    registerSlackApp: () =>
      Promise.resolve({ kind: "network-error" as const, detail: "fake" }),
    mintSlackAppInstallUrl: () =>
      Promise.resolve({ kind: "network-error" as const, detail: "fake" }),
    disconnectSlackApp: () =>
      Promise.resolve({ kind: "network-error" as const, detail: "fake" }),
    setSlackAppDms: () =>
      Promise.resolve({ kind: "network-error" as const, detail: "fake" }),
    updateBotRunSettings: () =>
      Promise.resolve({ kind: "no_response" as const }),
    updateBotReplyMode: () => Promise.resolve({ kind: "no_response" as const }),
    deleteBot: () => Promise.resolve({ kind: "no_response" as const }),
    getSandboxGrants: () =>
      Promise.resolve({ kind: "network-error" as const, detail: "fake" }),
    getTeamEnvironment: () =>
      Promise.resolve({ kind: "network-error" as const, detail: "fake" }),
    getEnvironmentProviders: () =>
      Promise.resolve({ kind: "network-error" as const, detail: "fake" }),
    replaceEnvironmentApiKey: () =>
      Promise.resolve({ kind: "failed" as const }),
    decideSecretRequest: () =>
      Promise.resolve({ kind: "network-error" as const, detail: "fake" }),
    openExternalLink: () => Promise.resolve(),
    getRegisteredUrlSchemes: () => Promise.resolve([]),
    requestMicrophoneAccess: () => Promise.resolve("granted" as const),
    openMicrophoneSettings: () => Promise.resolve(),
    openFullDiskAccessSettings: () => Promise.resolve(),
    beginAuthAttempt: () => undefined,
    onAuthCallback: () => ({ dispose: () => undefined }),
    deviceFlow: { start: () => Promise.resolve(null) },
    accountCaches: null,
    secureStorage: {
      get: () => Promise.resolve(null),
      set: () => Promise.resolve(),
      delete: () => Promise.resolve(),
    },
    notifications: {
      systemSettings: null,
      show: () => Promise.resolve("presented" as const),
      onForegroundDisplay: () => ({ dispose: () => undefined }),
      onClick: () => ({ dispose: () => undefined }),
    },
    tray: {
      showsEpics: true,
      setEpics: () => Promise.resolve(),
      setIndicator: () => Promise.resolve(),
      onEpicSelected: () => ({ dispose: () => undefined }),
    },
    workspaceFolders: {
      canPickNatively: true,
      pickFolders: () => Promise.resolve([]),
    },
    fileDrops: {
      resolveDroppedFilePaths: () => Promise.resolve([]),
      copyDroppedFilePaths: (paths) => Promise.resolve(paths),
      readNativeClipboardFilePaths: () => Promise.resolve([]),
    },
    fileSave: null,
    tokenStore: {
      getSignInStorageLow: () => Promise.resolve(false),
      subscribeSignInStorageLow: () => ({ dispose: () => undefined }),
      get: () => Promise.resolve(null),
      signIn: () => Promise.resolve("saved" as const),
      rotate: () =>
        Promise.resolve({
          outcome: "deleted" as const,
          pair: null,
          diskPressure: null,
          rejection: null,
        }),
      delete: () => Promise.resolve(),
      deleteIfToken: () => Promise.resolve("kept" as const),
      deleteIfAccount: () => Promise.resolve({ kind: "absent" as const }),
      subscribe: () => ({ dispose: () => undefined }),
      migrateLegacyCredentials: () =>
        Promise.resolve("identity-unknown" as const),
    },
    onLocalHostChange: () => ({ dispose: () => undefined }),
    onLocalHostUnresponsive: (handler) => {
      handler(null);
      return { dispose: () => undefined };
    },
    onSystemResumed: () => ({ dispose: () => undefined }),
    onSystemSuspended: () => ({ dispose: () => undefined }),
    onVoiceTrayAction: () => ({ dispose: () => undefined }),
    onNetworkPathChanged: () => ({ dispose: () => undefined }),
    // Voice is off for a shell with no server behind it: the dormant answers.
    getVoiceAvailability: () =>
      Promise.resolve({
        kind: "ok" as const,
        available: false,
        voiceSelection: null,
      }),
    mintVoiceSession: () => Promise.resolve({ kind: "dormant" as const }),
    endVoiceSession: () =>
      Promise.resolve({ kind: "ok" as const, closedAt: null }),
    setVoiceSessionLive: () => Promise.resolve(),
    setVoiceSessionIndicator: () => Promise.resolve(),
    reportVisibleScreen: () => undefined,
    rememberShownCanvas: () => undefined,
    forgetShownCanvas: () => undefined,
    canvasBoardsBeforePageEnded: () => [],
    clearCanvasBoardsBeforePageEnded: () => undefined,
    requestHostRespawn: () => Promise.resolve({ kind: "restarted" as const }),
    forceRestartUnresponsiveHost: () =>
      Promise.resolve({ kind: "restarted" as const }),
    getLastKnownLocalHostId: () => Promise.resolve(null),
    service: null,
    traycerCli: null,
    migration: null,
    hostManagement: null,
    hostTray: null,
    hostLifecycle: null,
    // A real, attach-able in-window authority by default (D16) - the same
    // topology `MockRunnerHost` mounts - seeded with one usable local host,
    // so a suite that boots through `HostRuntimeProvider`/the selection
    // bridge without caring about selection still gets a real effective
    // host instead of silently binding nothing. A test that wants NO
    // authority (e.g. to assert the detached/superseded UI) passes
    // `createInertSelectionAuthorityClient()` through `overrides` instead.
    selectionAuthority: authority.client,
    zoom: null,
    // Desktop-shaped by default; a phone-shaped test passes its own
    // `pushPermission` double through `overrides`.
    deliveredNotifications: null,
    pushPermission: null,
    // A test of the app icon badge passes its own double through `overrides`.
    appIconBadge: null,
    // A test of on-device dictation passes its own double through
    // `overrides`.
    deviceDictation: null,
    // Likewise: a shell that raises an OS back request passes its own
    // `systemBack` double through `overrides`.
    systemBack: null,
    // The iOS status-bar tap, passed the same way by a test that needs it.
    statusBarTap: null,
  };
  return { ...base, ...overrides };
}
