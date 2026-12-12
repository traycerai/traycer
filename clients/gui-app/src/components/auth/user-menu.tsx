import { fleetMembershipMatchesAccount } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import {
  POOL_HOST_ID,
  POOL_HOST_LABEL,
} from "@traycer-clients/shared/host-client/host-directory";
import { useColumnOverlayPlacement } from "@/components/layout/column-edge-context";
import { PersonAvatar } from "@/components/identity/person-avatar";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { HostOptionRow } from "@/components/settings/host-scope/host-option-row";
import {
  connectingHostOption,
  findHostOption,
  type HostScopeOption,
} from "@/components/settings/host-scope/host-scope-model";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import {
  AVAILABLE_HOST_ROW_SURFACE_STATE,
  appWideHostOptions,
  isHostOptionSelectable,
} from "@/components/settings/host-scope/host-option-model";
import { useHostOptions } from "@/components/settings/host-scope/use-host-options";
import { useMakeActiveHost } from "@/components/settings/host-scope/use-host-scope";
import { useRegisteredHostsPollLiveness } from "@/hooks/auth/use-registered-hosts-query";
import { useRefreshHostDirectoryOnOpen } from "@/hooks/host/use-refresh-host-directory-on-open";
import { useHostBinding } from "@/lib/host";
import { useServingPeerHostId } from "@/lib/host/serving-decision";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { useIsTextTruncated } from "@/hooks/ui/use-is-text-truncated";
import { usePlatformBillingUrl } from "@/hooks/auth/use-platform-billing-url";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSignOutConfirmStore } from "@/stores/auth/sign-out-confirm-store";
import { getSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import {
  ExternalLink,
  LayersPlus,
  LogOut,
  RotateCcw,
  Settings,
} from "lucide-react";
import { useState, type ReactElement, type ReactNode } from "react";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import { formatChordForDisplay } from "@/lib/keybindings/chord";
import { ignoreError } from "@/lib/browser-view/ignore-error";
import { useOpenLink } from "@/lib/links/open-link";
import { isMobileApp } from "@/lib/mobile-app";
import { useBindingForAction } from "@/stores/settings/keybinding-store";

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

/**
 * Avatar-triggered identity menu. A host switch closes the menu only after
 * the choice lands; a refusal keeps the list open for another pick.
 * Outside-click and Escape dismissal still come from Radix.
 */
export function UserMenu(props: UserMenuProps) {
  const placement = useColumnOverlayPlacement("foot");
  const openLink = useOpenLink();
  const [open, setOpen] = useState<boolean>(false);
  const settingsChord = useBindingForAction("app.settings.open");
  const manageSubscriptionUrl = usePlatformBillingUrl();
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      {/* No label in the installed app: nothing hovers there, so it would
          only open when the menu hands focus back to its trigger after a
          tap, and stay over the row that already shows the name. */}
      <TooltipWrapper
        label={open || isMobileApp() ? null : props.userName}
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
        className="flex w-max max-w-64 flex-col overflow-y-hidden"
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
        <UserMenuHostSection
          tooltipSide={placement?.side ?? "left"}
          onActivated={() => setOpen(false)}
        />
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
          {isMobileApp() ? null : (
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

/** Whether the account menu may switch to this host now: the shared bind rule,
 * and no switch already in flight. */
function isUserMenuHostPickable(
  host: HostScopeOption,
  activatingHostId: string | null,
): boolean {
  return (
    activatingHostId === null &&
    isHostOptionSelectable(host, "bind", AVAILABLE_HOST_ROW_SURFACE_STATE)
  );
}

/**
 * One host in the account menu. A cut-off name's tooltip is that name.
 * The every-window effect is stated once under the Host heading.
 */
function UserMenuHostRow(props: {
  readonly host: HostScopeOption;
  readonly active: boolean;
  readonly activatingHostId: string | null;
  readonly tooltipSide: "top" | "right" | "bottom" | "left";
  readonly onPick: (hostId: string) => void;
}): ReactNode {
  const { host, active, activatingHostId } = props;
  const { ref: nameRef, isTruncated } = useIsTextTruncated<HTMLSpanElement>(
    host.name,
  );
  const selectable = isUserMenuHostPickable(host, activatingHostId);
  const tooltipLabel = isTruncated ? host.name : null;
  return (
    <TooltipWrapper
      label={tooltipLabel}
      side={props.tooltipSide}
      sideOffset={6}
      align={undefined}
    >
      {/* Inert rather than `disabled`: a disabled Radix item takes no
          pointer events, so an unpickable host's truncated name could never
          reveal itself. `aria-disabled` keeps the disabled look and the
          focus stop; the cancelled select keeps the row from being picked. */}
      <DropdownMenuRadioItem
        value={host.hostId}
        aria-disabled={selectable ? undefined : true}
        onSelect={(event) => {
          event.preventDefault();
          if (selectable && !active) props.onPick(host.hostId);
        }}
        data-testid={`user-menu-host-option-${host.hostId}`}
      >
        <HostOptionRow
          host={host}
          picked={active}
          active={active}
          intent="bind"
          surfaceState={AVAILABLE_HOST_ROW_SURFACE_STATE}
          updateView={null}
          nameRef={nameRef}
          environmentLabel={null}
        />
        {host.hostId === activatingHostId ? (
          <AgentSpinningDots
            className="ml-auto"
            testId={`user-menu-host-activating-${host.hostId}`}
            variant={undefined}
            tone="muted"
          />
        ) : null}
      </DropdownMenuRadioItem>
    </TooltipWrapper>
  );
}

function useHostMenuSelection(activeHostId: string | null): {
  readonly selected: string | null;
  readonly pending: string | null;
} {
  const accountId = useAuthStore((state) => state.profile?.userId ?? null);
  const membership = useSelectionAuthorityStore(
    (state) => state.fleetMembership,
  );
  const preferred = useSelectionAuthorityStore(
    (state) => state.preferredHostId,
  );
  if (!fleetMembershipMatchesAccount(membership, accountId))
    return { selected: null, pending: null };
  const pending =
    membership?.complete === false &&
    preferred !== null &&
    !membership.hostIds.includes(preferred)
      ? preferred
      : null;
  return { selected: pending ?? activeHostId, pending };
}

/**
 * The account menu's Host section: every host the app may be switched to
 * (`appWideHostOptions`), the check on the one this window uses, and a click
 * that switches to it. It is Settings' Activate in
 * another place - the same write through `useMakeActiveHost` - drawn with the
 * shared `HostOptionRow` under `bind`, so an unreachable host is inert and
 * says so in the row's own word. Mounted only while the menu is open, so the
 * host lists and their liveness poll run only while someone is looking. A
 * switch still in flight from any surface holds every row, and its own row
 * carries the spinner, so a reopened menu cannot start a second one.
 */
function UserMenuHostSection(props: {
  readonly tooltipSide: "top" | "right" | "bottom" | "left";
  readonly onActivated: () => void;
}): ReactNode {
  const binding = useHostBinding();
  useRefreshHostDirectoryOnOpen(true, binding?.directory ?? null);
  useRegisteredHostsPollLiveness();
  const {
    hosts: allHosts,
    activeHostId,
    isLoading,
    listsFailed,
    retryLists,
  } = useHostOptions();
  const servesFromPool = useServingPeerHostId() === POOL_HOST_ID;
  // A picker of the app-wide host: no team's computer but this app's own and
  // no team's sandbox (the selection authority refuses both), no burst
  // sandbox, and no sandbox the control plane has not yet confirmed is not
  // one. The active host always keeps its row.
  const { pending, selected } = useHostMenuSelection(activeHostId);
  // The radio value displays the serving peer. Only computer rows can make a pick.
  const currentValue = servesFromPool ? POOL_HOST_ID : (selected ?? "");
  const options = appWideHostOptions(allHosts, selected);
  const hosts =
    pending === null
      ? options
      : [
          connectingHostOption(pending, findHostOption(options, pending)),
          ...options.filter((host) => host.hostId !== pending),
        ];
  const { makeActive, activatingHostId } = useMakeActiveHost(hosts);
  // A failed list (a sandbox list included, which hides every sandbox here)
  // is said, with the retry, rather than shown as the whole account.
  const showsRetry = listsFailed && !isLoading;
  // Rows listed while a list is still on its first read (a sandbox list
  // withholds its rows until it answers) are not the whole account.
  const showsLoadingMore = isLoading && hosts.length > 0;
  if (!servesFromPool && hosts.length === 0 && !showsRetry) return null;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <DropdownMenuLabel className="shrink-0">Host</DropdownMenuLabel>
      <DropdownMenuRadioGroup
        value={currentValue}
        className="min-h-0 max-h-(--radix-dropdown-menu-content-available-height) overflow-y-auto overscroll-contain"
        data-testid="user-menu-host-section"
      >
        {servesFromPool ? (
          <DropdownMenuRadioItem value={POOL_HOST_ID} disabled>
            {POOL_HOST_LABEL}
          </DropdownMenuRadioItem>
        ) : null}
        {hosts.map((host) => (
          <UserMenuHostRow
            key={host.hostId}
            host={host}
            active={!servesFromPool && host.hostId === selected}
            activatingHostId={activatingHostId}
            tooltipSide={props.tooltipSide}
            onPick={(hostId) => {
              void makeActive(hostId).then((landed) => {
                if (landed) props.onActivated();
              });
            }}
          />
        ))}
      </DropdownMenuRadioGroup>
      {showsLoadingMore ? (
        <DropdownMenuItem disabled data-testid="user-menu-host-loading-more">
          <AgentSpinningDots
            className={undefined}
            testId={undefined}
            variant={undefined}
            tone="muted"
          />
          Loading more hosts…
        </DropdownMenuItem>
      ) : null}
      {showsRetry ? (
        <DropdownMenuItem
          onSelect={(event) => {
            event.preventDefault();
            retryLists();
          }}
          data-testid="user-menu-host-retry-lists"
        >
          <RotateCcw className="size-4" aria-hidden />
          {/* The label is the action; with hosts still listed, the line under
              it says why the action is offered. */}
          <span className="flex min-w-0 flex-col gap-0.5">
            <span>Try loading hosts again</span>
            {hosts.length === 0 ? null : (
              <span
                className="text-ui-xs text-muted-foreground"
                data-testid="user-menu-host-retry-lists-reason"
              >
                Some hosts may be missing
              </span>
            )}
          </span>
        </DropdownMenuItem>
      ) : null}
      <div className="shrink-0">
        <DropdownMenuSeparator />
      </div>
    </div>
  );
}
