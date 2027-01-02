import { webAppSiteUrl } from "@traycer-clients/shared/auth/web-session/web-app-hint";
import { useColumnOverlayPlacement } from "@/components/layout/column-edge-context";
import { PersonAvatar } from "@/components/identity/person-avatar";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { usePlatformBillingUrl } from "@/hooks/auth/use-platform-billing-url";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSignOutConfirmStore } from "@/stores/auth/sign-out-confirm-store";
import { getSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import {
  ExternalLink,
  Globe,
  LayersPlus,
  LogOut,
  Monitor,
  Settings,
} from "lucide-react";
import { useState, type ReactElement } from "react";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import { formatChordForDisplay } from "@/lib/keybindings/chord";
import { ignoreError } from "@/lib/browser-view/ignore-error";
import { useOpenLink } from "@/lib/links/open-link";
import { showsPlans } from "@/lib/buying/buying-offer";
import { isMobileApp } from "@/lib/mobile-app";
import { useShownChord } from "@/stores/settings/keybinding-store";

export interface UserMenuProps {
  readonly userName: string;
  readonly email: string;
  readonly avatarUrl: string | null;
  readonly showAppSettings: boolean;
  /**
   * The element that opens the menu, or `null` for the avatar button. A custom
   * trigger (the strip foot's account row) must be one focusable element that
   * takes a ref; the menu toggles it open through Radix's own trigger.
   */
  readonly trigger: ReactElement | null;
  /**
   * What the trigger says on hover, or `null` for the person's name, which the
   * installed mobile app leaves out: its trigger is the row that shows it.
   */
  readonly triggerTooltip: string | null;
}

/** The signed-in person's avatar: their picture, or their initials. */
export function UserMenuAvatar(props: {
  readonly userName: string;
  readonly email: string;
  readonly avatarUrl: string | null;
}) {
  const userId = useAuthStore((state) => state.profile?.userId ?? null);
  return (
    <PersonAvatar
      userId={userId}
      name={props.userName.trim().length > 0 ? props.userName : props.email}
      avatarUrl={props.avatarUrl}
      size="sm"
    />
  );
}

export function UserMenu(props: UserMenuProps) {
  const placement = useColumnOverlayPlacement("foot");
  const openLink = useOpenLink();
  const [open, setOpen] = useState<boolean>(false);
  const settingsChord = useShownChord("app.settings.open");
  const manageSubscriptionUrl = usePlatformBillingUrl();
  const siteUrl = webAppSiteUrl();
  const nameTooltip = isMobileApp() ? null : props.userName;
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <TooltipWrapper
        label={open ? null : (props.triggerTooltip ?? nameTooltip)}
        side={placement?.side ?? "top"}
        sideOffset={6}
        align={placement?.align}
      >
        <DropdownMenuTrigger asChild>
          {props.trigger ?? (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Open user menu"
              // Non-editable chrome, dimmed while a layout session is live (4.2).
              data-layout-passive
              data-testid="user-menu-trigger"
              className="rounded-full"
              onClick={() => {
                setOpen((value) => !value);
              }}
            >
              <UserMenuAvatar
                userName={props.userName}
                email={props.email}
                avatarUrl={props.avatarUrl}
              />
            </Button>
          )}
        </DropdownMenuTrigger>
      </TooltipWrapper>
      <DropdownMenuContent
        side={placement?.side}
        align={placement?.align ?? "end"}
        sideOffset={6}
        className="flex w-max max-w-64 flex-col"
        data-testid="user-menu-content"
      >
        <div
          className="flex shrink-0 flex-col gap-0.5 px-1.5 py-1"
          data-testid="user-menu-identity"
        >
          <span className="truncate text-ui-sm font-medium text-foreground">
            {props.userName}
          </span>
          <span className="truncate text-ui-xs text-muted-foreground">
            {props.email}
          </span>
        </div>
        <div className="shrink-0">
          <DropdownMenuSeparator />
        </div>
        <div className="shrink-0" data-testid="user-menu-account-actions">
          <DropdownMenuItem
            onSelect={() => {
              setOpen(false);
              useDesktopDialogStore.getState().openDrafts("menu");
            }}
          >
            <LayersPlus className="size-3.5" />
            Drafts
          </DropdownMenuItem>
          {props.showAppSettings ? (
            <DropdownMenuItem
              data-testid="user-menu-manage-hosts"
              onSelect={() => {
                setOpen(false);
                getSystemTabModalApi()?.openSettings({
                  section: "host",
                  resetToGeneral: false,
                  tab: "updates",
                  draft: null,
                  hostId: null,
                });
              }}
            >
              <Monitor className="size-3.5" />
              Manage hosts…
            </DropdownMenuItem>
          ) : null}
          {props.showAppSettings ? (
            <DropdownMenuItem
              data-testid="user-menu-app-settings"
              onSelect={() => {
                setOpen(false);
                Analytics.getInstance().track(AnalyticsEvent.SettingsOpened, {
                  source: "direct_ui",
                  section: "general",
                });
                getSystemTabModalApi()?.openSettings({
                  section: null,
                  resetToGeneral: true,
                  tab: null,
                  draft: null,
                  hostId: null,
                });
              }}
            >
              <Settings className="size-3.5" />
              App settings
              {settingsChord === null ? null : (
                <DropdownMenuShortcut>
                  {formatChordForDisplay(settingsChord)}
                </DropdownMenuShortcut>
              )}
            </DropdownMenuItem>
          ) : null}
          {/* Withheld in the installed mobile app: App Store guideline 3.1.1
              forbids linking out to a subscription that cannot be bought
              through Apple, and this item opens exactly that page. This menu
              does reach the phone - the mobile header only replaces the
              desktop one for the `app` variant, so `host-loading` renders
              `DesktopAppHeader`, identity menu included. Sign out and App
              settings are unaffected. */}
          {showsPlans() ? (
            <DropdownMenuItem
              data-testid="user-menu-manage-subscription"
              onSelect={() => {
                setOpen(false);
                // Tracked on the RESOLVED open only: a failed OS handoff is not
                // a subscription-management visit. The failure toast is
                // the link seam's, so the rejection is ignored here.
                void openLink(manageSubscriptionUrl, "account", null).then(
                  () =>
                    Analytics.getInstance().track(
                      AnalyticsEvent.SubscriptionManagementOpened,
                      { source: "direct_ui" },
                    ),
                  ignoreError,
                );
              }}
            >
              <ExternalLink className="size-3.5" />
              Manage subscription
            </DropdownMenuItem>
          ) : null}
          {siteUrl === null ? null : (
            <DropdownMenuItem
              data-testid="user-menu-website"
              onSelect={() => {
                setOpen(false);
                void openLink(siteUrl, "app", null);
              }}
            >
              <Globe className="size-3.5" />
              Traycer website
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            data-testid="user-menu-sign-out"
            variant="destructive"
            onSelect={() => {
              setOpen(false);
              useSignOutConfirmStore.getState().setOpen(true);
            }}
          >
            <LogOut className="size-3.5" />
            Sign out
          </DropdownMenuItem>
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
