import "./index.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import {
  DESKTOP_RETENTION_PROFILE,
  hostRpcRegistry,
  initializeWindowLineage,
  setHostRepairVersion,
  setArtifactPages,
  setArtifactSharingDogfoodEnvironment,
  setHostedSignIn,
  isPhoneOrTabletBrowser,
  MOBILE_RETENTION_PROFILE,
  setRetentionProfile,
  analyticsPlatform,
  preloadDraftSurfaceProvider,
  preloadEpicSurface,
  preloadLandingDraftSurface,
  rememberLastComputer,
  setWebApp,
  startBrowserKeyboardInset,
  TraycerApp,
  WorkerSandboxArtifacts,
  useKeybindingStore,
} from "@traycer-clients/gui-app";
import { installBrowserProof } from "@traycer-clients/shared/auth/web-session/browser-proof";
import type { DevHostRegistrySource } from "@traycer-clients/shared/host-client/dev-host-discovery";
import type { FleetHostRow } from "@traycer-clients/shared/host-client/in-page-runner-host";
import type { RemoteHostFetcher } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { DevHost } from "@traycer-clients/shared/platform/dev-host";
import { readTaskAddress } from "@traycer-clients/shared/task-address";
import { startCrashReports } from "./crash-reports";
import { installHostKeyPins } from "./host-key-pins";
import { keepNextReleaseReady } from "./next-release";
import { guardRestoredPage } from "./restored-page";
import { WebRunnerHost } from "./web-runner-host";

export async function startApp(): Promise<void> {
  const config = __TRAYCER_WEB_CONFIG__;
  // Everything here runs before the first render.
  setWebApp(true);
  setArtifactSharingDogfoodEnvironment(config.environment);
  initializeWindowLineage(false);

  // Before anything talks to the sign-in server. Only the website's own address
  // has the sign-in page beside it.
  const hosted = window.location.origin === config.webAppOrigin;
  setHostedSignIn(hosted);
  // Only that address's sign-out removes it.
  if (hosted) rememberLastComputer();
  installBrowserProof({
    authnBaseUrl: config.authnBaseUrl,
    serverBaseUrl: config.serverBaseUrl,
    unboundSignIn: hosted ? "refuse" : "allow",
  });

  // Phone browsers: the mark the style sheet's touch rules hang on, a phone's
  // memory limits, and room for the on-screen keyboard.
  document.documentElement.dataset.webApp = "";
  setRetentionProfile(
    isPhoneOrTabletBrowser()
      ? MOBILE_RETENTION_PROFILE
      : DESKTOP_RETENTION_PROFILE,
  );
  startBrowserKeyboardInset();
  guardRestoredPage();

  // The store took desktop's shortcuts when its file loaded, before
  // `setWebApp`. Read again, a key with nothing saved gets the website's.
  void useKeybindingStore.persist.rehydrate();

  startCrashReports(config, analyticsPlatform());

  setHostRepairVersion(config.hostRepairVersion);
  // In this order: the bridge reads the site when it is made.
  setArtifactPages(config.artifactPages);
  const sandboxArtifacts =
    config.artifactPages === null ? null : new WorkerSandboxArtifacts();

  const dev =
    __TRAYCER_WEB_CONFIG__.devHost === null
      ? null
      : await devDiscovery(__TRAYCER_WEB_CONFIG__.devHost, () => host);
  // Before the host exists: it reads the computer list as it is built.
  const hostKeyPins = await installHostKeyPins();
  const host: WebRunnerHost = new WebRunnerHost({
    signInUrl: config.signInUrl,
    webAppBaseUrl: hosted ? config.webAppOrigin : null,
    authnBaseUrl: config.authnBaseUrl,
    serverBaseUrl: config.serverBaseUrl,
    relayBaseUrl: config.relayBaseUrl,
    poolBaseUrl: config.poolBaseUrl,
    fleetHostIds: dev?.fleetHostIds ?? null,
    staging: config.environment === "staging",
    hostKeyPins,
    sandboxArtifacts,
  });

  const container = document.getElementById("root");
  if (container === null) {
    throw new Error("#root element not found in index.html");
  }
  createRoot(container).render(
    <StrictMode>
      <TraycerApp
        runnerHost={host}
        registry={hostRpcRegistry}
        // `null` hands discovery to gui-app's own fetcher, the account's
        // registry list read through `WebRunnerHost.listRegisteredHosts`.
        remoteFetcher={dev?.remoteFetcher ?? null}
      />
    </StrictMode>,
  );
  preloadFirstScreen();
  // A phone may pay for its data, and seldom keeps a page for half an hour.
  if (!isPhoneOrTabletBrowser()) keepNextReleaseReady();
}

/**
 * Fetches the code of the screen the address names while the sign-in is still
 * being checked. A failed load is shown by the screen that needed it.
 */
function preloadFirstScreen(): void {
  const loads =
    readTaskAddress(location.pathname) === null
      ? [preloadLandingDraftSurface(), preloadDraftSurfaceProvider()]
      : [preloadEpicSurface()];
  void Promise.allSettled(loads);
}

interface DevDiscovery {
  readonly fleetHostIds: () => Promise<readonly FleetHostRow[] | null>;
  readonly remoteFetcher: RemoteHostFetcher;
}

/**
 * The dev stack's loopback host, added to the account's own list in both the
 * directory and the selection fleet. Loaded only by a dev build.
 */
async function devDiscovery(
  devHost: DevHost,
  runnerHost: () => WebRunnerHost,
): Promise<DevDiscovery> {
  const discovery =
    await import("@traycer-clients/shared/host-client/dev-host-discovery");
  const fetchDevHost = discovery.buildDevHostFetcher(devHost);
  const registry: DevHostRegistrySource = {
    signIn: async () => {
      const stored = await runnerHost().tokenStore.get();
      return stored === null
        ? null
        : { bearerToken: stored.token, accountId: stored.user.id };
    },
    listRegisteredHosts: (token) => runnerHost().listRegisteredHosts(token),
    relayBaseUrl: __TRAYCER_WEB_CONFIG__.relayBaseUrl,
    // One memory for the directory's and the fleet's reads, so a failed read
    // answers the same last good rows to both.
    memory: discovery.createDevHostRegistryMemory(),
  };
  return {
    fleetHostIds: async () =>
      discovery.fleetRowsOf(
        await discovery.readDevHostDiscovery(fetchDevHost, registry),
      ),
    remoteFetcher: discovery.buildDevHostDiscovery(fetchDevHost, registry),
  };
}
