import { webAppSiteUrl } from "@traycer-clients/shared/auth/web-session/web-app-hint";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { type ReactNode, useEffect, useRef, useState } from "react";
import {
  Globe,
  LayersPlus,
  LogOut,
  PanelLeft,
  Settings,
  SquareArrowOutUpRight,
} from "lucide-react";
import { APP_HEADER_HEIGHT_CLASS } from "@/components/layout/header/app-header-height";
import { MobileNotificationsButton } from "@/components/notifications/mobile-notifications-button";
import { UserMenuAvatar } from "@/components/auth/user-menu";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import "@/components/layout/shell/mobile-shell-touch-targets.css";
import { MobileNavDrawerSurface } from "@/components/layout/shell/mobile-nav-drawer-surface";
import { SidebarTaskHistory } from "@/components/layout/shell/sidebar-task-history";
import { MobileNavTracyRow } from "@/components/layout/shell/mobile-nav-tracy-row";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import { useStatusColumn } from "@/lib/layout/status-column";
import { showsPlans } from "@/lib/buying/buying-offer";
import { isMobileApp, isWebApp } from "@/lib/mobile-app";
import { isCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import { isEditableEventTarget } from "@/lib/keybindings/editable-target";
import { usePlatformBillingUrl } from "@/hooks/auth/use-platform-billing-url";
import { useOpenPlanPage } from "@/hooks/buying/use-buying-offer";
import { useOpenLink } from "@/lib/links/open-link";
import { startNewTask } from "@/components/task-bots/new-conversation-actions";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSignOutConfirmStore } from "@/stores/auth/sign-out-confirm-store";
import { useMobileNavStore } from "@/stores/layout/mobile-nav-store";
import {
  useMobileDrawerTaskPaintGate,
  useMobileDrawerTaskPainted,
} from "./mobile-drawer-history-state";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";

const ROW_CLASS = "h-11 w-full justify-start gap-3 px-3";

/**
 * The upright phone's menu. Its top row is the button that closes it, in the
 * header's place for the one that opens it, and the bell. Under it, in the phone
 * sidebar's order: Tracy, New task, then the task history
 * (`SidebarTaskHistory`). The foot holds
 * Drafts, Settings, on the website the way to traycer.ai, and the identity row,
 * which carries Sign out as an icon, joined by Manage subscription on every
 * shell EXCEPT the installed mobile app
 * (see the identity row below). Every action reuses the same helper the desktop
 * surfaces call. Mounted in the installed mobile app upright and in the narrow
 * browser shell, so desktop is untouched.
 */
export function MobileNavDrawer(): ReactNode {
  const open = useMobileNavStore((state) => state.open);
  const setOpen = useMobileNavStore((state) => state.setOpen);
  const openedFromText = useRef(false);
  const profile = useAuthStore((state) => state.profile);
  const { openSettings } = useSystemTabModalActions();
  const billingUrl = usePlatformBillingUrl();
  const openLink = useOpenLink();
  const openPlanPage = useOpenPlanPage();
  const siteUrl = webAppSiteUrl();
  // Latched on the first open: closing before the first task paint must not
  // unmount the list (and its query) out from under the closing panel.
  const [drawerRequested, setDrawerRequested] = useState(open);
  if (open && !drawerRequested) setDrawerRequested(true);
  const historyEligible = useMobileDrawerTaskPainted();
  const taskPaintGate = useMobileDrawerTaskPaintGate();
  useEffect(() => {
    if (open) taskPaintGate?.markDrawerRequested();
  }, [open, taskPaintGate]);
  // A rotation into the strip's form unmounts the drawer while it may be open,
  // and the store's open flag also hides the footer.
  useEffect(() => {
    return () => {
      setOpen(false);
    };
  }, [setOpen]);
  // Immutable after boot, so a plain read is stable for this component's
  // whole life - no resize can flip it the way the viewport hook flips.
  const installedApp = isMobileApp();
  const onRail = useStatusColumn() !== null;

  const close = () => {
    setOpen(false);
  };
  const handleNewTask = () => {
    close();
    startNewTask({ replace: false });
  };
  const handleSettings = () => {
    close();
    // Mirror the desktop user-menu call site's telemetry (user-menu.tsx). Not
    // lifted into the shared action, which would double-fire for the desktop
    // callers that already track here.
    Analytics.getInstance().track(AnalyticsEvent.SettingsOpened, {
      source: "direct_ui",
      section: "general",
    });
    openSettings({
      section: null,
      resetToGeneral: true,
      tab: null,
      draft: null,
      hostId: null,
    });
  };
  const handleManageSubscription = () => {
    close();
    void openPlanPage(billingUrl, null);
    Analytics.getInstance().track(AnalyticsEvent.SubscriptionManagementOpened, {
      source: "direct_ui",
    });
  };

  const panel = (
    <>
      {/* The header's height, inset and first button, so it stays put as the
            drawer covers it. */}
      <div
        data-testid="mobile-nav-top-row"
        className={cn(
          APP_HEADER_HEIGHT_CLASS,
          "flex shrink-0 items-center px-2",
        )}
      >
        <Button
          type="button"
          variant="muted"
          size="icon-touch"
          aria-label="Close menu"
          data-testid="mobile-nav-close"
          data-status-bar-press=""
          onClick={close}
        >
          <PanelLeft className="size-4" />
        </Button>
        {/* It opens over the content, which the drawer would cover. On the
              Duo it is on the rail. */}
        {onRail ? null : (
          <div role="presentation" className="contents" onClick={close}>
            <MobileNotificationsButton />
          </div>
        )}
      </div>
      {/* "New task" sits outside the scroll container so it stays pinned
            while the task history below it scrolls. */}
      <nav className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain p-2">
        <MobileNavTracyRow
          className={cn(ROW_CLASS, "mb-1 shrink-0")}
          onSettled={close}
        />
        <Button
          type="button"
          variant="default"
          // The drawer's ONE filled element: a compact accent pill separates
          // the create action from the flat history rows without spanning a
          // heavy full-height slab. Nothing else in this panel may take a
          // resting fill, or the distinction dies; Tracy's row takes a faint
          // one only while its task is the page behind the menu.
          // Visually a compact h-9 pill, but the tap target must still meet
          // the 44px touch floor: the ::after overlay extends the hit area
          // invisibly without growing the rendered button.
          className="relative h-9 w-full shrink-0 justify-center px-4 after:absolute after:inset-x-0 after:-inset-y-1.5 after:content-['']"
          data-testid="mobile-nav-new-task"
          onClick={handleNewTask}
        >
          <span>New task</span>
        </Button>
        {open || historyEligible || drawerRequested ? (
          <SidebarTaskHistory onNavigate={close} shown={open} surface="menu" />
        ) : null}
      </nav>
      <div className="flex shrink-0 flex-col gap-1 border-t border-border/60 p-2">
        <Button
          type="button"
          variant="ghost"
          className={ROW_CLASS}
          onClick={() => {
            close();
            useDesktopDialogStore.getState().openDrafts("menu");
          }}
        >
          <LayersPlus className="size-4" />
          <span className="flex-1 text-left">Drafts</span>
        </Button>
        <Button
          type="button"
          variant="ghost"
          className={ROW_CLASS}
          data-testid="mobile-nav-settings"
          onClick={handleSettings}
        >
          <Settings className="size-4" />
          <span className="flex-1 text-left">Settings</span>
        </Button>
        {siteUrl === null ? null : (
          <Button
            type="button"
            variant="ghost"
            className={ROW_CLASS}
            data-testid="mobile-nav-website"
            onClick={() => {
              close();
              void openLink(siteUrl, "app", null);
            }}
          >
            <Globe className="size-4" />
            <span className="flex-1 text-left">Traycer website</span>
          </Button>
        )}
        {/* Identity plus the account actions as icons beside the name - the ones
            the desktop `UserMenu` offers behind the avatar, each one tap
            here. Manage subscription is WITHHELD from the
            installed app: App Store review guideline 3.1.1 forbids linking out
            to a subscription that cannot be bought through Apple, and this
            link opens exactly that page. It stays for the other shell that
            renders this drawer - a narrow DESKTOP window, which is why this is
            a branch rather than a deletion, and why it reads the product flag
            rather than the viewport. Sign out is unaffected. */}
        {/* `px-3` is the rows' own inset, so the avatar shares a left edge with
            their glyphs. */}
        {profile === null ? null : (
          <div className="flex shrink-0 items-center gap-3 px-3 py-2">
            <UserMenuAvatar
              userName={profile.userName}
              email={profile.email}
              avatarUrl={profile.avatarUrl ?? null}
            />
            <div className="flex min-w-0 flex-1 flex-col pointer-coarse:touch-chrome">
              <span className="truncate text-ui-sm font-medium text-foreground">
                {profile.userName}
              </span>
              <span className="truncate text-ui-xs text-muted-foreground">
                {profile.email}
              </span>
            </div>
            {showsPlans() ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="Manage subscription"
                data-testid="mobile-nav-manage-subscription"
                onClick={handleManageSubscription}
              >
                <SquareArrowOutUpRight className="size-4" />
              </Button>
            ) : null}
            {/* Opens the confirm rather than signing out: unlike its
                neighbours this control doesn't `close()` first, so cancelling
                puts the user back in the drawer where they were. */}
            <Button
              type="button"
              variant="destructive-ghost"
              size="icon-sm"
              aria-label="Sign out"
              data-testid="mobile-nav-sign-out"
              onClick={() => {
                useSignOutConfirmStore.getState().setOpen(true);
              }}
            >
              <LogOut className="size-4" />
            </Button>
          </div>
        )}
      </div>
    </>
  );

  return installedApp ? (
    /* A hand-driven surface rather than a dialog primitive, for one
       reason: dismissal has to follow the finger and stay interruptible
       mid-flight. Every dialog primitive available here plays a canned
       exit the hand cannot catch or reverse, and no amount of
       configuration produces one - a panel that tracks a pointer 1:1 has
       to own its transform outright.

       Branched on the PRODUCT flag, not the viewport, because the drawer
       itself is mounted by form factor: a narrow desktop window renders
       this component too, and it has a pointer rather than a finger. A
       surface whose only dismissal is a drag would be a surface that
       window cannot close, so it takes the Sheet. */
    <MobileNavDrawerSurface
      open={open}
      onOpenChange={setOpen}
      widthClassName="w-3/4"
      groundClassName="bg-popover"
      label="Menu"
      followsOpenDrag={false}
    >
      {panel}
    </MobileNavDrawerSurface>
  ) : (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetContent
        side="left"
        showCloseButton={false}
        className="gap-0 pb-safe-bottom"
        data-testid="mobile-nav-drawer"
        data-mobile-shell-touch-scope=""
        // With a finger, focus given back to a text box on closing brings the
        // keyboard up with it. A button gets its focus back.
        onOpenAutoFocus={() => {
          openedFromText.current = isEditableEventTarget(
            document.activeElement,
          );
        }}
        onCloseAutoFocus={(event) => {
          if (isWebApp() && isCoarsePointer() && openedFromText.current) {
            event.preventDefault();
          }
        }}
      >
        <SheetTitle className="sr-only">Menu</SheetTitle>
        {panel}
      </SheetContent>
    </Sheet>
  );
}
