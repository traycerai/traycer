import { WindowReloadProvider } from "@/components/layout/bridges/window-reload-provider";
import { CallController } from "@/components/layout/voice/call-controller";
import { PendingSandboxSendsDriver } from "@/components/sandboxes/pending-sandbox-sends-driver";
import { ThemeEditorHost } from "@/components/settings/themes/theme-editor-host";
import { ChatUsageDialog } from "@/components/chat/chat-usage-dialog";
import { RoleChangeNotices } from "@/components/chat-role-change/role-change-notices";
import { PersistentBrowserGuestHost } from "@/components/epic-canvas/browser-guest/persistent-browser-guest-host";
import { AppUpdateToastController } from "@/components/layout/bridges/app-update-toast-controller";
import { MoveInvitationToastController } from "@/components/onboarding/first-task-guide";
import { LoginImportAnnouncementController } from "@/components/layout/bridges/login-import-announcement-controller";
import { SessionImportAnnouncementController } from "@/components/layout/bridges/session-import-announcement-controller";
import { ShareOnXController } from "@/components/share-on-x/share-on-x-controller";
import { DesktopZoomController } from "@/components/layout/bridges/desktop-zoom-controller";
import { HostControllerStatusListener } from "@/components/layout/bridges/host-controller-status-listener";
import { LinkLoginDeepLinkBridge } from "@/components/layout/bridges/link-login-deep-link-bridge";
import { WebhookLinkBridge } from "@/components/layout/bridges/webhook-link-bridge";
import { RunnerHostBridges } from "@/components/layout/bridges/runner-host-bridges";
import { WorktreeDeleteProgressToastBridge } from "@/components/layout/bridges/worktree-delete-progress-toast-bridge";
import { SessionImportProgressToastBridge } from "@/components/layout/bridges/session-import-progress-toast-bridge";
import { ReportIssueDialogHost } from "@/components/layout/dialogs/report-issue-dialog-host";
import { HostRuntimeBootFallback } from "@/components/host/host-runtime-boot-fallback";
import { RootErrorBoundary } from "@/components/errors/root-error-boundary";
import { DoorClearStatusRead } from "@/components/host/door-clear-status-read";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  HostCompatibilityProvider,
  HostRuntimeProvider,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import { HostStreamProvider } from "@/lib/host/stream-runtime";
import { SessionImportRunController } from "@/components/session-import/session-import-run-controller";
import {
  HostReadinessControllerProvider,
  HostScopeReady,
} from "@/components/layout/host-readiness-controller";
import { queryClient } from "@/lib/query-client";
import { readDesktopWindowId } from "@/lib/windows/desktop-window-id";
import { EpicSessionLifecycleBridge } from "@/providers/auth-lifecycle-bridge";
import { HeldLandingSendsDriver } from "@/providers/held-landing-sends-driver";
import { AuthSessionExpiredToastBridge } from "@/providers/auth-session-expired-toast-bridge";
import { VoiceAvailabilityLifecycleBridge } from "@/providers/voice-availability-lifecycle-bridge";
import { TeamHostInstallTokenLifecycleBridge } from "@/providers/team-host-install-token-lifecycle-bridge";
import { HostTrustAlertBridge } from "@/providers/host-trust-alert-bridge";
import { MobileStripFormScope } from "@/components/layout/tabs/mobile-strip-form-scope";
import { CommandPaletteProvider } from "@/providers/command-palette-provider";
import { HostCredentialProvisionProvider } from "@/providers/host-credential-provision-provider";
import { SettingsEnvironmentPickPersistLifecycleBridge } from "@/providers/settings-environment-pick-persist-lifecycle-bridge";
import { AccountPreferencesGate } from "@/providers/account-preferences-gate";
import { EpicCanvasPersistLifecycleBridge } from "@/providers/epic-canvas-persist-lifecycle-bridge";
import { AppDataPersonMount } from "@/providers/app-data-person-mount";
import { ViewReplicaLifecycleMount } from "@/providers/view-replica-lifecycle-mount";
import { HistoryLocalContributionMount } from "@/providers/history-local-contribution-mount";
import { AppLocalNotificationsPersistLifecycleBridge } from "@/providers/app-local-notifications-persist-lifecycle-bridge";
import { ReadingPositionPersistLifecycleBridge } from "@/providers/reading-position-persist-lifecycle-bridge";
import { LandingTerminalPersistLifecycleBridge } from "@/providers/landing-terminal-persist-lifecycle-bridge";
import { LandingTerminalTombstoneRecoveryBridge } from "@/providers/landing-terminal-tombstone-recovery-bridge";
import { EpicTabExistenceReconciler } from "@/providers/epic-tab-existence-reconciler";
import { PoolSessionMount } from "@/providers/pool-session-mount";
import { ChatServingWitnessProvider } from "@/providers/chat-serving-witness-provider";
import { CloudDraftChangesMount } from "@/providers/cloud-draft-changes-mount";
import { EnvironmentArmScopeMount } from "@/providers/environment-arm-scope-mount";
import { UnifiedConnectorConnectMount } from "@/components/settings/environment/unified-connector-connect-mount";
import { EpicSessionControllerBridge } from "@/providers/epic-session-controller-bridge";
import { HarnessCatalogPrefetcher } from "@/providers/harness-catalog-prefetcher";
import { HistoryPruneProvider } from "@/providers/history-prune-provider";
import { KeybindingProvider } from "@/providers/keybinding-provider";
import { NotificationsSessionProvider } from "@/providers/notifications-session-provider";
import { ChatRecordsStreamMount } from "@/providers/chat-records-stream-mount";
import { WorktreeChangedStreamMount } from "@/providers/worktree-changed-stream-mount";
import { LandingDraftMirrorMount } from "@/hooks/drafts/use-landing-draft-mirror";
import { AccountSettingsSyncMount } from "@/hooks/account-settings/use-account-settings-sync";
import { CloudDraftCopiesMount } from "@/hooks/drafts/use-cloud-draft-copies";
import { PoolDraftsIngestMount } from "@/hooks/drafts/use-pool-drafts";
import {
  ProfileUsageRetirementsMount,
  ProvidersChangedDefaultHostMount,
  ProvidersChangedStreamMount,
} from "@/providers/providers-changed-stream-mount";
import { OpeningIntentStreams } from "@/providers/opening-intent-streams";
import { CloudRecoveryDoorbellMount } from "@/providers/cloud-recovery-doorbell-mount";
import { RateLimitPollProvider } from "@/providers/rate-limit-poll-provider";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { SupportContextRegistryBridge } from "@/providers/support-context-registry-bridge";
import { SupportEnvironmentBridge } from "@/providers/support-environment-bridge";
import { SupportRotationsRead } from "@/providers/support-rotations-read";
import { ThemeProvider } from "@/providers/theme-provider";
import { WindowsBridgeAuthSessionBridge } from "@/providers/windows-bridge-auth-session";
import { WindowsBridgeProvider } from "@/providers/windows-bridge-provider";
import { AppTelemetryBridge } from "@/providers/app-telemetry-bridge";
import { withStartupNavigationIntent } from "@/lib/host/startup-navigation-intent";
import { createAppRouter, type AppRouter } from "@/router";
import { useStartPageShown } from "@/hooks/host/use-start-page-shown";
import { useStartupDraftProtection } from "@/lib/composer/startup-draft";
// Side-effect import: installs the WCO → `.wco` class bridge at module
// load (mirrors `theme-applier.ts`). The class drives the `wco:`
// Tailwind variant so titlebar insets toggle on fullscreen.
import "@/lib/window-controls-overlay";
import { installCaretRest } from "@/lib/dom/caret-rest";
import { readNewTaskHost } from "@/lib/composer/new-bot-account-facts";
import { installNewTaskHostReader } from "@/lib/composer/new-task-host-reader";
import { installOpenSelection } from "@/lib/perf/open-selection";
import { startMainThreadBlockProbe } from "@/lib/perf/main-thread-block-probe";
import { markStartupFirstPaint } from "@/lib/perf/startup-marks";
import { appLogger, describeLogError } from "@/lib/logger";

// Surface renderer main-thread stalls (Long Tasks) so slow-feeling RPCs caused
// by a busy main thread are visible directly. Gated to dev / opt-in.
startMainThreadBlockProbe();
markStartupFirstPaint();
installNewTaskHostReader(readNewTaskHost);
import { QueryClientProvider } from "@tanstack/react-query";
import { LaunchCoverExit } from "@/lib/launch/launch-cover";
import { LaunchRouter } from "@/components/host/launch-router";
import type { RemoteHostFetcher } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import { LazyMotion, domMax } from "motion/react";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  type ReactNode,
} from "react";

const ReactQueryDevtools = import.meta.env.DEV
  ? lazy(() =>
      import("@tanstack/react-query-devtools").then((module) => ({
        default: module.ReactQueryDevtools,
      })),
    )
  : null;

// Evaluation-only canvas fixture seeding. The guard is statically analysable
// and the module is reached ONLY through this dynamic import, so a production
// build eliminates both the branch and the module - which is checked by
// grepping the built artifact for `SEED_FIXTURE_SENTINEL`, after first proving
// the grep can find it on a build where the seeder is deliberately retained.
// A runtime flag would leave the seeder present-but-dormant, and dormancy is a
// claim about invocation that has to be re-proven for every path ever added.
// `import.meta.env.MODE !== "test"` keeps it out of Vitest, where `DEV` is also
// true: a module-scope floating import there pulls the canvas and landing-draft
// stores in asynchronously, mid-test, for no benefit. The `DEV` conjunct is what
// the production build eliminates on, so narrowing does not weaken the bundle
// exclusion - proven separately by the sentinel grep with a positive control.
if (import.meta.env.DEV && import.meta.env.MODE !== "test") {
  void import("@/dev/seed-canvas-fixture")
    .then((module) => {
      module.installSeedFixtureBridge();
    })
    .catch((error: unknown) => {
      // Never let an eval-only harness surface as an unhandled rejection.
      appLogger.warn("[seed-fixture] bridge install failed", {
        error: describeLogError(error),
      });
    });
}

export interface TraycerAppProps {
  readonly runnerHost: IRunnerHost;
  readonly registry: HostRpcRegistry;
  /**
   * Remote-host fetcher forwarded into the GUI-owned
   * `HostDirectoryService`. Production shells pass `null` so the shared
   * stubbed `fetchRemoteHosts` is used; the dev runner
   * (`gui-app-dev`) injects a custom fetcher so zero/one/many scenario
   * fixtures drive the mounted picker/list without depending on the
   * removed `IRunnerHost.remoteHosts` surface.
   */
  readonly remoteFetcher: RemoteHostFetcher | null;
  readonly initialRoute?: string | null;
  /**
   * Dev-runner / test injection seam for the host messenger.
   *
   * Production shells (desktop, mobile) omit this prop so
   * `HostRuntimeProvider` falls back to a real `WsRpcClient`. The
   * `gui-app-dev` harness and shared tests pass a factory that returns a
   * `MockHostMessenger`, which lets the GUI exercise the signed-in
   * `/epics` path without a real host on the other end of a WebSocket.
   */
  readonly messengerFactory?: MessengerFactory<HostRpcRegistry> | null;
}

/**
 * Public shell-agnostic entry point for the Traycer GUI.
 *
 * Mounts the documented provider stack - outer to inner -
 *   RunnerHostProvider → QueryClientProvider → ThemeProvider →
 *   TooltipProvider → HostRuntimeProvider → HostCompatibilityProvider →
 *   auth-scoped lifecycle providers → RunnerHostBridges →
 *   HostReadinessControllerProvider → RouterProvider → Toaster.
 *
 * Concrete shells (Electron, Capacitor, gui-app-dev preview) construct a
 * `IRunnerHost` at bootstrap and pass it alongside the shared
 * `hostRpcRegistry`. The shell owns the React root and the renderer
 * entry - this component is a plain React element.
 */
export function TraycerApp(props: TraycerAppProps): ReactNode {
  useEffect(installOpenSelection, []);
  useEffect(installCaretRest, []);
  const desktopWindowId = readDesktopWindowId(props.runnerHost);
  const router = useMemo(
    () => createAppRouter(props.initialRoute ?? null, desktopWindowId),
    [desktopWindowId, props.initialRoute],
  );
  // Both escape hatches DECLARE themselves as user intent in history state.
  // They can be taken on a boot surface, before the app or the route bridge
  // exists, and the marker is what stops the desktop's restored-route replay
  // from overwriting them - without it that replay cannot tell a user's
  // navigation from the transient `/` a cold launch redirects to on its own.
  // See `startup-navigation-intent.ts`.
  const configureShell = useCallback(() => {
    void router.navigate({
      to: "/settings/shell",
      state: (previous) => withStartupNavigationIntent(previous, "boot-card"),
    });
  }, [router]);
  // The host-unavailable card's escape hatch. `/settings/host` rather than the
  // settings index: the card is shown when no host can be reached, and that is
  // the page that manages them. Settings bypasses the readiness gate, so this
  // stays reachable from inside a full-screen block.
  const openSettings = useCallback(() => {
    void router.navigate({
      to: "/settings/host",
      state: (previous) => withStartupNavigationIntent(previous, "boot-card"),
    });
  }, [router]);
  // The desktop's "Settings…" (menu, tray, jump list) arriving while the first
  // boot surface is up. Same target and marker as the escape hatch, so an
  // admitted launch opens Settings ▸ Host exactly as before; the added menu
  // marker is what lets a launch that settles signed out reach the quit card
  // instead of the sign-in page (see `SettingsLayout`).
  const openSettingsFromMenu = useCallback(() => {
    void router.navigate({
      to: "/settings/host",
      state: (previous) =>
        withStartupNavigationIntent(previous, "desktop-menu"),
    });
  }, [router]);
  // THE FIRST of a launch's boot surfaces - see `HostRuntimeBootFallback` for
  // why it draws what the gate's covers draw and reserves the header's slot.
  const hostRuntimeFallback = useMemo(
    () => <HostRuntimeBootFallback onMenuOpenSettings={openSettingsFromMenu} />,
    [openSettingsFromMenu],
  );

  return (
    <RunnerHostProvider runnerHost={props.runnerHost}>
      <LaunchCoverExit />
      <PersistentBrowserGuestHost />
      <LazyMotion features={domMax}>
        <WindowsBridgeProvider>
          <AppTelemetryBridge />
          <QueryClientProvider client={queryClient}>
            {/* Lives as long as the cache it writes, above the runtime, the
              readiness gate, the error boundary and the preferences gate: a
              status push is stored while any of them holds the app back, for
              readers that stay mounted there and never read again. */}
            <HostControllerStatusListener />
            <ThemeProvider>
              <TooltipProvider>
                <WindowReloadProvider>
                  <KeybindingProvider router={router}>
                    <DesktopZoomController />
                    <ReportIssueDialogHost />
                    <Toaster />
                    <ThemeEditorHost />
                    {/* A blocked host may leave the runtime on its boot fallback. */}
                    <HeldLandingSendsDriver />
                    <HostRuntimeProvider
                      registry={props.registry}
                      messengerFactory={props.messengerFactory ?? null}
                      invalidator={null}
                      requestId={null}
                      remoteFetcher={props.remoteFetcher}
                      fallback={hostRuntimeFallback}
                    >
                      {/* Above the error boundary and the router: an admission
                        that clears a refusal is heard while the error screen
                        is up, for as long as the runtime lives. */}
                      <DoorClearStatusRead />
                      {/* As far up, so a report opened on the error screen
                        still reads what it sends. */}
                      <SupportRotationsRead />
                      <HostCompatibilityProvider>
                        <AppHostReadinessController
                          router={router}
                          onConfigureShell={configureShell}
                          onOpenSettings={openSettings}
                        >
                          <RootErrorBoundary
                            router={router}
                            hasLocalHost={props.runnerHost.hasLocalHost}
                            crashTelemetry={props.runnerHost.crashTelemetry}
                          >
                            <TraycerAuthenticatedRuntime
                              router={router}
                              launchSurface={hostRuntimeFallback}
                            />
                          </RootErrorBoundary>
                        </AppHostReadinessController>
                      </HostCompatibilityProvider>
                    </HostRuntimeProvider>
                  </KeybindingProvider>
                </WindowReloadProvider>
              </TooltipProvider>
            </ThemeProvider>
            {ReactQueryDevtools === null ? null : (
              <Suspense fallback={null}>
                <ReactQueryDevtools initialIsOpen={false} />
              </Suspense>
            )}
          </QueryClientProvider>
        </WindowsBridgeProvider>
      </LazyMotion>
    </RunnerHostProvider>
  );
}

/**
 * The readiness controller, told whether the window shows its Start page.
 * Its own component, under the windows bridge, because that answer reads the
 * window's hydrated tabs, and a change re-renders only this.
 */
function AppHostReadinessController(props: {
  readonly router: AppRouter;
  readonly onConfigureShell: () => void;
  readonly onOpenSettings: () => void;
  readonly children: ReactNode;
}): ReactNode {
  const startPageShown = useStartPageShown(props.router);
  useStartupDraftProtection(props.router);
  return (
    <HostReadinessControllerProvider
      onConfigureShell={props.onConfigureShell}
      onOpenSettings={props.onOpenSettings}
      startPageShown={startPageShown}
    >
      {props.children}
    </HostReadinessControllerProvider>
  );
}

interface TraycerAuthenticatedRuntimeProps {
  readonly router: AppRouter;
  readonly launchSurface: ReactNode;
}

function TraycerAuthenticatedRuntime(props: TraycerAuthenticatedRuntimeProps) {
  return (
    // Above the palette and the Settings modal as well as the shell: all three
    // say whether the strip can collapse, and they must give one answer.
    <MobileStripFormScope>
      <CommandPaletteProvider router={props.router}>
        <SupportContextRegistryBridge router={props.router} />
        <SupportEnvironmentBridge />
        <WindowsBridgeAuthSessionBridge>
          <AuthSessionExpiredToastBridge />
          <VoiceAvailabilityLifecycleBridge />
          <TeamHostInstallTokenLifecycleBridge />
          <HostTrustAlertBridge />
          <HostCredentialProvisionProvider>
            <EpicSessionLifecycleBridge>
              <SettingsEnvironmentPickPersistLifecycleBridge />
              <EpicCanvasPersistLifecycleBridge>
                <LandingTerminalPersistLifecycleBridge>
                  <LandingTerminalTombstoneRecoveryBridge />
                  <EpicSessionControllerBridge />
                  <EpicTabExistenceReconciler />
                  <PoolSessionMount />
                  <PendingSandboxSendsDriver />
                  <CallController />
                  <ViewReplicaLifecycleMount />
                  <AppDataPersonMount />
                  <HistoryLocalContributionMount />
                  <HostStreamProvider>
                    <ProfileUsageRetirementsMount />
                    <PoolDraftsIngestMount />
                    <AccountSettingsSyncMount />
                    <CloudDraftCopiesMount />
                    <CloudDraftChangesMount />
                    <HostScopeReady scope="default-host">
                      <WorktreeChangedStreamMount />
                      <ProvidersChangedDefaultHostMount />
                      <ChatRecordsStreamMount />
                      <LandingDraftMirrorMount />
                    </HostScopeReady>
                    {/* Outside the default-host gate: a read stranded on
                              any host, a remote one included, rings that host's
                              own doorbell. */}
                    <CloudRecoveryDoorbellMount />
                    <OpeningIntentStreams navigate={props.router.navigate} />
                    {/* Outside the default-host gate too: a list read from
                              another computer listens on that computer's
                              own provider changes. */}
                    <ProvidersChangedStreamMount />
                    {/* Above the shell split on purpose: the setup
                              renders through `StandaloneShell`, not `AppShell`, so a
                              mount inside the app shell left the setup's Import button
                              with no run handle to call. This is the lowest node both
                              shells share that still has the host stream. */}
                    <SessionImportRunController />
                    <EnvironmentArmScopeMount />
                    <UnifiedConnectorConnectMount />
                    <AppLocalNotificationsPersistLifecycleBridge>
                      <ReadingPositionPersistLifecycleBridge>
                        <AccountPreferencesGate fallback={props.launchSurface}>
                          <NotificationsSessionProvider
                            navigate={props.router.navigate}
                          >
                            <ChatServingWitnessProvider>
                              <TraycerAppRuntimeSurface
                                router={props.router}
                                launchSurface={props.launchSurface}
                              />
                            </ChatServingWitnessProvider>
                          </NotificationsSessionProvider>
                        </AccountPreferencesGate>
                      </ReadingPositionPersistLifecycleBridge>
                    </AppLocalNotificationsPersistLifecycleBridge>
                  </HostStreamProvider>
                </LandingTerminalPersistLifecycleBridge>
              </EpicCanvasPersistLifecycleBridge>
            </EpicSessionLifecycleBridge>
          </HostCredentialProvisionProvider>
        </WindowsBridgeAuthSessionBridge>
      </CommandPaletteProvider>
    </MobileStripFormScope>
  );
}

interface TraycerAppRuntimeSurfaceProps {
  readonly router: AppRouter;
  readonly launchSurface: ReactNode;
}

function TraycerAppRuntimeSurface(props: TraycerAppRuntimeSurfaceProps) {
  // The host-readiness gate now lives INSIDE the router (around the routed
  // page, in `RootComponent`'s `HostReadyGate`), so `RouterProvider` mounts
  // unconditionally here. That keeps the root-route bridges - the menu command
  // listener and the dialog host - alive while the host is still being set up.
  return (
    <>
      <RunnerHostBridges />
      <AppUpdateToastController />
      <MoveInvitationToastController />
      <LoginImportAnnouncementController />
      <SessionImportAnnouncementController />
      <ShareOnXController />
      <LinkLoginDeepLinkBridge />
      <WebhookLinkBridge />
      <WorktreeDeleteProgressToastBridge />
      <SessionImportProgressToastBridge />
      <HarnessCatalogPrefetcher />
      <RateLimitPollProvider />
      <HistoryPruneProvider router={props.router} />
      <LaunchRouter router={props.router} launchSurface={props.launchSurface} />
      {/*
        Ticket 12's chat cost line: mounted ONCE app-wide (not per-tab) since
        the tab strip's "Usage" context-menu item can target any open chat's
        `hostId`, which may differ from the active host - needs
        `useHostClientForHostId`, so it lives inside `HostRuntimeProvider`
        rather than beside `ReportIssueDialogHost` (which sits outside it).
      */}
      <ChatUsageDialog />
      <RoleChangeNotices />
    </>
  );
}
