import { OnePlanMoveDialog } from "@/components/settings/move/one-plan/one-plan-move-dialog";
import { MoveProgressDialog } from "@/components/settings/move/move-progress-dialog";
import { SampleSceneProvider } from "@/components/sample-workspace/sample-scene-provider";
import { OrganizationProvider } from "@/hooks/organization/organization-provider";
import { useEffect, type ReactNode } from "react";
import { Outlet, useRouterState } from "@tanstack/react-router";
import { HostTrayCommandListener } from "@/components/layout/bridges/host-tray-command-listener";
import { HostUnresponsivePrompt } from "@/components/layout/bridges/host-unresponsive-prompt";
import { ConnectorLinkBridge } from "@/components/layout/bridges/connector-link-bridge";
import { HostLifecycleAnalyticsBridge } from "@/components/layout/bridges/host-lifecycle-analytics-bridge";
import { HostQuitDecisionBridge } from "@/components/layout/bridges/host-quit-decision-bridge";
import { DesktopDialogHost } from "@/components/layout/dialogs/desktop-dialog-host";
import { SandboxPageRequestHost } from "@/components/hosts/sandbox-page-request-host";
import { HostReadyGate } from "@/components/layout/host-ready-gate";
import { GATE_BYPASS_PATH_PREFIX } from "@/lib/host/gate-bypass-path";
import { readActiveEpicIdFromPath, readDraftIdFromPath } from "@/lib/routes";
import { HostScopeReady } from "@/components/layout/host-readiness-controller";
import { AppShell } from "@/components/layout/app-shell";
import { CallOutcomeNotice } from "@/components/layout/voice/call-outcome-notice";
import { DiffWorkerPoolProvider } from "@/components/diff-worker-pool-provider";
import { useStatusBarTapScrollToTop } from "@/components/layout/shell/use-status-bar-tap-scroll-to-top";
import { DesktopMenuHeader } from "@/components/layout/header/desktop-menu-header";
import { useDesktopMenuBarActive } from "@/components/layout/header/use-desktop-menu-bar-active";
import { MenuCommandListener } from "@/components/layout/bridges/menu-command-listener";
import { ChatSessionWakeRetryController } from "@/components/layout/bridges/chat-session-wake-retry-controller";
import { PreventSleepController } from "@/components/layout/bridges/prevent-sleep-controller";
import {
  SoundtrackSignalsBridge,
  SoundtrackWarmupBridge,
} from "@/components/layout/bridges/soundtrack-signals-bridge";
import { NotificationEmissionController } from "@/components/layout/bridges/notification-emission-controller";
import { NotificationFocusBridge } from "@/components/layout/bridges/notification-focus-bridge";
import { OffersBehindSettingsBridge } from "@/components/layout/bridges/offers-behind-settings-bridge";
import { useAppIconBadge } from "@/hooks/notifications/use-app-icon-badge";
import { useSkillReviewReader } from "@/hooks/skill-store/use-skill-review-reader";
import { useDeliveredNotificationsFeedTrigger } from "@/hooks/notifications/use-delivered-notifications-feed-trigger";
import { SystemTabModalHost } from "@/components/layout/dialogs/system-tab-modal-host";
import { BotOverSettings } from "@/components/settings/environment/bot-over-settings";
import { SweepReviewDialogHost } from "@/components/epics/sweep-review-dialog-host";
import { A2aReviewQueueDialogHost } from "@/components/a2a-review/a2a-review-queue-dialog";
import { ChatSearchDialogHost } from "@/components/chat-search/chat-search-dialog-host";
import { NotificationsMobileSheet } from "@/components/notifications/notifications-mobile-sheet";
import { WindowHostModalHost } from "@/components/layout/dialogs/window-host-modal-host";
import { ConnectorAppLinkHost } from "@/components/connector-app-link-host";
import { LocalStoreRepairDialogHost } from "@/components/local-store/local-store-repair-dialog-host";
import { TabNavigationRouteBridge } from "@/components/layout/bridges/tab-navigation-route-bridge";
import { TracyTabCloser } from "@/components/layout/bridges/tracy-tab-closer";
import { StartupKeysBridge } from "@/components/layout/bridges/startup-keys-bridge";
import { TrayOpenEpicBridge } from "@/components/layout/bridges/tray-open-epic-bridge";
import { QuitInterceptBridge } from "@/components/layout/bridges/quit-intercept-bridge";
import { ProviderProfileAddFlowHost } from "@/components/providers/provider-profile-add-flow-host";
import { EpicAccessCoordinator } from "@/providers/epic-access-coordinator";
import { TeamRemovalTileCloser } from "@/providers/team-removal-tile-closer";
import { FirstTaskImportBridge } from "@/components/onboarding/first-task-guide";
import { EnvironmentSheetsHost } from "@/components/settings/move/environment-sheets-host";
import { TaskMoveDialogHost } from "@/components/task-move/task-move-dialog";
import { TabDetachOwner } from "@/components/layout/tabs/tab-detach-owner";
import { AuthLandingPage } from "@/components/auth/auth-landing-page";
import { HostedSignInGate } from "@/components/auth/hosted-sign-in-gate";
import { hostedSignIn } from "@/lib/auth/hosted-sign-in";
import {
  useShellLocalPlaneAdmission,
  type ShellAdmissionRefusal,
} from "@/hooks/auth/use-shell-local-plane-admission";
import { HostBootSurface } from "@/components/host/host-boot-surface";
import { useTourWaitsForAccount } from "@/hooks/account-settings/use-account-settings-sync";
import { accountUserId, useAuthStore } from "@/stores/auth/auth-store";
import { useOnboardingDue } from "@/stores/onboarding/onboarding-store";
import { leaveWhatsNew } from "@/stores/onboarding/whats-new-progress-store";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import {
  useWhatsNewEndsWithApp,
  useWhatsNewLaunch,
  type WhatsNewLaunch,
} from "@/hooks/whats-new/use-whats-new-launch";
import {
  useWhatsNewByHand,
  useWhatsNewTold,
} from "@/hooks/whats-new/use-whats-new-by-hand";
import { WhatsNewTour } from "@/components/whats-new/whats-new-tour";
import { WhatsNewWait } from "@/components/whats-new/whats-new-wait";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { VisibleScreenPublisher } from "@/components/layout/bridges/visible-screen-publisher";
import { standaloneScreenOf } from "@/lib/visible-screen";
import { releaseTaskPageWarmUp } from "@/lib/warm-route-chunks";

/** Keep one quit listener through startup, sign-in and host changes. A
 * restored tab may have unsaved typing before any host has answered. */
export function RootHostGate({ children }: { readonly children: ReactNode }) {
  return (
    <>
      <QuitInterceptBridge />
      <HostReadyGate>{children}</HostReadyGate>
    </>
  );
}

export function RootComponent() {
  const authStatus = useAuthStore((state) => state.status);
  const onboardingDue = useOnboardingDue();
  const isOnboardingRoute = useRouterState({
    select: (state) => state.location.pathname === "/onboarding",
  });
  // The ONE routing-aware computation the window narrator consumes, so the
  // modal itself stays router-free (and mountable in host-lifecycle trees that
  // have no router). Same prefix the readiness gate bypasses on: `/settings`
  // works without a running host, and the narrator's own "Open settings"
  // action is what sends people there.
  const isHostIndependentRoute = useRouterState({
    select: (state) =>
      state.location.pathname.startsWith(GATE_BYPASS_PATH_PREFIX),
  });
  const isTaskOrStartPage = useRouterState({
    select: ({ location: { pathname } }) =>
      readDraftIdFromPath(pathname) !== null ||
      readActiveEpicIdFromPath(pathname) !== null,
  });
  // A signed-in user who hasn't finished the setup gets it on any route, in the
  // tour (`WhatsNewTour`). Deliberately `signed-in` and not `admitsLocalPlane`:
  // the setup is account-backed, so an unverified session has no business
  // starting it (and a user with no stored credentials at all is `signed-out`,
  // never `unverified`, so nobody loses their setup to this).
  const showOnboarding = authStatus === "signed-in" && onboardingDue;
  // Sign-in and the tour render bare, without the app shell. This is the
  // structural half of renderer admission - `RootLandingPage` decides what the
  // route BODY renders, this decides whether the shell exists around it at all
  // - so it reads the SAME predicate, which admits `unverified` for the same
  // reason and refuses it on a shell with no local host (see
  // `admitsLocalPlaneOnShell`).
  const admission = useShellLocalPlaneAdmission();
  const inSetup = showOnboarding || isOnboardingRoute;
  // Asked before the setup, which is part of the tour for whoever gets both,
  // and before the app is first drawn. Settings opens in front of it: whoever
  // launches there came for that.
  const whatsNew = useWhatsNewLaunch({
    admitted: admission.admitted,
    busy: isHostIndependentRoute,
  });
  const isStandalone = !admission.admitted || inSetup || whatsNew !== "none";
  useWhatsNewEndsWithApp(!isStandalone);
  // The iOS status-bar tap scrolls whatever is in front back to its top. Here
  // rather than in AppShell so sign-in and the tour, which render without it,
  // answer too, and outside HostReadyGate like the bridges below. Self-gated
  // on the shell capability, so every other shell attaches nothing.
  useStatusBarTapScrollToTop();

  return (
    <>
      {/* Host-independent chrome: these are the ONLY surfaces pulled outside
          HostReadyGate so they keep working while the page is gated on host
          readiness (the "Setting up Traycer Host…" screen). The menu command
          listener routes native menu items; the dialog host renders
          host-independent About/Logs dialogs; notification emission drains
          app-local persisted rows; the wake-retry bridge revives
          terminally-closed warm chat sessions (it must live OUTSIDE the gate:
          a wake pulse arriving while the gate shows its fallback would
          otherwise find no listener and never be replayed, leaving the warm
          session dead after the host comes back). Always-mounted shell
          bridges like these remain available while any individual surface
          projects its own readiness fallback. All only depend on the
          runner host + auth + local stores/registries, which are available
          without a ready host. */}
      <MenuCommandListener />
      <HostTrayCommandListener />
      {/* Offers a force restart while the shell reports this machine's host
          alive but not responding; outside the gate, which a wedged host
          keeps closed. */}
      <HostUnresponsivePrompt />
      <DesktopDialogHost />
      <SandboxPageRequestHost />
      {/* The host quit modal: on every route, signed in or not, so a quit is
          always answered in-window rather than by main's native prompt. */}
      <HostQuitDecisionBridge />
      {/* Reports a lifecycle mode once it is written (main's change push),
          whoever wrote it; see `HostLifecycleModeSetAnalytics`. */}
      <HostLifecycleAnalyticsBridge />
      <NotificationEmissionController />
      <AppIconBadgePublisher />
      {/* The bell's skill reads, once per window and with no computer: a
          person reviews their teams' skills whether or not one runs. */}
      <SkillReviewReader />
      <VisibleScreenPublisher
        standalone={standaloneScreenOf(
          inSetup || whatsNew === "tour",
          admission.admitted,
        )}
      />
      <DeliveredNotificationsFeedTrigger />
      {/* This is the permanent route -> layout authority. It must observe
          commits while HostReadyGate swaps its children; only materialization
          is hydration-gated inside the controller.

          It does NOT exist during the first boot surface (`HostRuntimeProvider`
          renders its fallback above `RouterProvider`), so it cannot observe a
          navigation made there - the desktop's "Settings…" command is exactly
          that. That navigation survives anyway because it DECLARES
          itself in history state and this bridge reads the marker off the
          CURRENT location at hydration; see `startup-navigation-intent.ts`.
          Mounting this earlier is not the fix and was measured to cost more
          than it buys: from up there it also sees the transient `/` that a cold
          launch redirects ITSELF to (`requireSignedIn` fires while stored
          tokens are still validating), which is not user intent. */}
      {admission.admitted ? <TabNavigationRouteBridge /> : null}
      <StartupKeysBridge admitted={admission.admitted} />
      {/* The window narrator (D10). It MUST be outside HostReadyGate: the gate
          replaces its children during cold start, so a modal mounted inside it
          could never narrate the cold start it exists for. Signed-in only -
          which is also what resets its "this window has been served" latch,
          since signing out unmounts it. */}
      {admission.admitted ? (
        <WindowHostModalHost
          bypassed={isHostIndependentRoute}
          taskOrStartPage={isTaskOrStartPage}
        />
      ) : null}
      {/* The local-store repair. Mounted BESIDE the window narrator rather
          than inside any composer: it answers a refused `epic.create`, and the
          population it exists for is a user with no openable epic - the only
          other route to the rebind hangs off `SnapshotErrorBanner`, which
          requires opening an epic that fails to load. Signed-in only, like its
          neighbour; an unadmitted shell has no create to refuse. */}
      {admission.admitted ? <LocalStoreRepairDialogHost /> : null}
      {/* Signed-in and past onboarding only: a link that comes earlier stays
          in the shell until the app can read the ticket or open Settings.
          Beside the gate, because neither place it opens needs a computer. */}
      {authStatus === "signed-in" && !inSetup ? <ConnectorAppLinkHost /> : null}
      <ChatSessionWakeRetryController />
      {/* Outside the gate: a call can end while the gate covers the page. */}
      {admission.admitted ? <CallOutcomeNotice /> : null}
      {/* Everything host-dependent stays BEHIND the gate, preserving the exact
          mount timing it had when the gate wrapped the whole RouterProvider -
          these bridges + the page only mount once the host is reachable (or the
          route is a /settings bypass). One controller (`HostScopeReady`) now
          owns readiness subscriptions for the bridges below: the shell and
          top-level host are always mounted, and host-dependent bridges opt
          into their declared default-host scope rather than each creating its
          own route gate. */}
      {/* A move has to keep observing even when the only host disappears. */}
      <MoveProgressDialog />
      {isStandalone ? null : <OnePlanMoveDialog />}
      <RootHostGate>
        <OrganizationProvider>
          <FirstTaskImportBridge />
          <OffersBehindSettingsBridge />
          <ConnectorLinkBridge />
          <HostScopeReady scope="default-host">
            <PreventSleepController />
            <SoundtrackSignalsBridge />
            <SoundtrackWarmupBridge />
            <TrayOpenEpicBridge />
            <NotificationFocusBridge />
            <EpicAccessCoordinator />
            <TeamRemovalTileCloser />
            <ProviderProfileAddFlowHost />
          </HostScopeReady>
          {/* One diff worker pool for everything in the window that can draw
              a diff: the shell, and the dialogs mounted beside it rather than
              inside it, Settings among them. Its readiness is module state,
              so a diff out of the provider's reach would see the pool ready
              and never receive it. */}
          <DiffWorkerPoolProvider>
            <RootSurface
              showOnboarding={showOnboarding}
              whatsNew={whatsNew}
              isStandalone={isStandalone}
              admissionRefusal={admission.refusal}
            />
            {isStandalone ? null : (
              <>
                <TracyTabCloser />
                <SystemTabModalHost />
                <BotOverSettings />
                <ChatSearchDialogHost />
                <SweepReviewDialogHost />
                <A2aReviewQueueDialogHost />
                {/* The retrospective and move sheets. Here rather than in
                    Settings: the retrospective sheet opens by itself once on
                    the first launch after the update, whatever the window
                    shows. */}
                <EnvironmentSheetsHost />
                <TaskMoveDialogHost />
                {/* Mobile-only full-screen notifications surface (renders null on
                  desktop, where the header bell + popover are used instead). */}
                <NotificationsMobileSheet />
                <WhatsNewOverApp />
              </>
            )}
          </DiffWorkerPoolProvider>
        </OrganizationProvider>
      </RootHostGate>
    </>
  );
}

/** Its own component so a count change re-renders this and not the root. */
function AppIconBadgePublisher(): null {
  useAppIconBadge();
  return null;
}

function SkillReviewReader(): null {
  useSkillReviewReader();
  return null;
}

function DeliveredNotificationsFeedTrigger(): null {
  useDeliveredNotificationsFeedTrigger();
  return null;
}

export function RootSurface(props: {
  readonly showOnboarding: boolean;
  readonly whatsNew: WhatsNewLaunch;
  readonly isStandalone: boolean;
  /**
   * Set when the SHELL turned away a session the status would have admitted -
   * today, `unverified` on a shell with no local host.
   *
   * It is handled here rather than left to the route bodies because it has to
   * hold for EVERY route, and only `/`, `/draft` and `/settings` render
   * `RootLandingPage` at all. Without this arm an `unverified` phone deep-linked
   * into `/task/…` sat in a standalone shell rendering an epic route that no
   * host could serve - the same empty screen, minus even the app chrome.
   *
   * `null` covers signed-out and signing-in, which reach the standalone shell
   * for the ordinary reason and whose route bodies already answer for
   * themselves. That path is unchanged.
   */
  readonly admissionRefusal: ShellAdmissionRefusal | null;
}) {
  // Here and not in the root, which is also drawn while `HostReadyGate` still
  // holds the tabs back.
  useEffect(releaseTaskPageWarmUp, []);
  return (
    <>
      {props.isStandalone ? (
        // Sign-in and the onboarding tour render without AppShell, so they lose
        // the Windows/Linux title bar the app header provides. Give them the
        // same full-width band - menu strip, drag region, native window
        // controls in one strip - instead of floating a chip over the artwork.
        <StandaloneShell>
          <StandaloneBody
            showOnboarding={props.showOnboarding}
            whatsNew={props.whatsNew}
            admissionRefusal={props.admissionRefusal}
          />
        </StandaloneShell>
      ) : (
        <SampleSceneProvider>
          <AppShell>
            {/*
             * Mounted HERE and not inside AppShell or RootDndProvider, on
             * purpose. It owns the tear-off flow, which reaches `useRouterState`
             * and so throws without a router. This is a route component - it
             * renders under `<Outlet />` and cannot exist outside
             * `RouterProvider` - which makes the router requirement structural
             * rather than a runtime check. Rendered by the provider instead, it
             * would mount wherever the provider mounts, which is the
             * provider-light case the move fixes.
             */}
            <TabDetachOwner />
            <Outlet />
          </AppShell>
        </SampleSceneProvider>
      )}
    </>
  );
}

/**
 * Which of the standalone bodies this is, in precedence order: the website sign-in gate, the account wait, a shell refusal
 * (no `signed-in` user has one, so none can coexist with the setup), the moment
 * before the What's new tour, the tour or the setup or both, and otherwise the
 * route's own body - which for a signed-out user is `RootLandingPage` and its
 * `AuthLandingPage`.
 */
function StandaloneBody(props: {
  readonly showOnboarding: boolean;
  readonly whatsNew: WhatsNewLaunch;
  readonly admissionRefusal: ShellAdmissionRefusal | null;
}) {
  const { admitted } = useShellLocalPlaneAdmission();
  const tourWaits = useTourWaitsForAccount(props.showOnboarding);
  if (hostedSignIn() && !admitted) return <HostedSignInGate />;
  if (tourWaits) {
    return (
      <div className="flex min-h-full items-center justify-center bg-background p-6">
        <HostBootSurface testId="tour-waits-launch-mark" />
      </div>
    );
  }
  if (props.admissionRefusal !== null) {
    return <AuthLandingPage refusal={props.admissionRefusal} />;
  }
  if (props.whatsNew === "wait") return <WhatsNewWait />;
  // One element for both: the setup ends while its tour goes on.
  if (props.showOnboarding || props.whatsNew === "tour") {
    return <WhatsNewTour setsUp={props.showOnboarding} />;
  }
  return <Outlet />;
}

/** The tour opened by hand, for whoever opened it. */
function WhatsNewOverApp() {
  const phase = useWhatsNewStore((state) => state.phase);
  const userId = useWhatsNewStore((state) => state.userId);
  const accountId = useAuthStore(accountUserId);
  const awaited = useWhatsNewTold();
  if (phase !== "over-app" || userId !== accountId) return null;
  return (
    <WhatsNewDialog>
      <TourByHand awaited={awaited} />
    </WhatsNewDialog>
  );
}

function TourByHand(props: { readonly awaited: boolean }) {
  return useWhatsNewByHand(props.awaited) ? (
    <WhatsNewTour setsUp={false} />
  ) : (
    <div className="h-full bg-background" aria-busy />
  );
}

/**
 * What the tour is put in inside the app. A dialog and not a route, so the
 * tabs stay mounted under it and whatever was open is there afterwards.
 */
export function WhatsNewDialog(props: { readonly children: ReactNode }) {
  return (
    <Dialog
      open
      onOpenChange={() => {
        leaveWhatsNew(accountUserId(useAuthStore.getState()));
        useWhatsNewStore.getState().close();
      }}
    >
      {/* `contents`: the shell takes the viewport itself, and a dialog box
          around it would be what `fixed` resolves against. */}
      <DialogContent
        className="contents"
        showCloseButton={false}
        aria-describedby={undefined}
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        <DialogTitle className="sr-only">What's new in Traycer 2.0</DialogTitle>
        <div className="relative z-50">
          <StandaloneShell>{props.children}</StandaloneShell>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// Owns the viewport for standalone surfaces, which size themselves with
// h-full/min-h-full: on Windows/Linux a title-bar band takes the
// top and the content gets the rest; elsewhere the band collapses and the
// content keeps the full height.
//
// `fixed inset-0` is the app's ONE sanctioned full-bleed surface, and the only
// thing that opts out of `#root`'s safe-area reservation. Sign-in and the tour
// are edge-to-edge artwork, and artwork stopping below the status bar reads as
// a mismatched band rather than as respect for the bar. Taking the viewport
// directly is what reaches it: `fixed` resolves against the viewport and not
// against `#root`'s padding box, so there is no reservation to cancel and no
// second copy of the inset to keep in sync.
//
// The exception is the BACKGROUND only. Content on these surfaces still starts
// below the bar, applied by each surface to its own content layer - artwork and
// content are siblings there, so the shell cannot inset one without the other.
function StandaloneShell(props: { readonly children: ReactNode }) {
  const menuBarActive = useDesktopMenuBarActive();
  return (
    <div data-full-bleed-surface="" className="fixed inset-0 flex flex-col">
      {menuBarActive ? <DesktopMenuHeader variant="boot" /> : null}
      <div className="min-h-0 flex-1 overflow-y-auto">{props.children}</div>
    </div>
  );
}
