import {
  displayLease,
  relayIsRoute,
  useRelayBlocked,
} from "@/stores/host/relay-link";
import { useState, type ComponentPropsWithRef, type ReactNode } from "react";
import { ChevronsUpDown, LogIn } from "lucide-react";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { UserMenu, UserMenuAvatar } from "@/components/auth/user-menu";
import { AppUpdateHeaderButton } from "@/components/layout/header/app-update-button";
import {
  HeaderResourceRegion,
  HeaderUsageRegion,
} from "@/components/layout/header/header-actions";
import { useRegionGhost } from "@/components/layout-editor/use-layout-region";
import { useStripReadingRegions } from "@/components/layout/header/use-strip-reading-regions";
import { useRegionDensity, useRegionShown } from "@/lib/layout-overrides";
import type { BarRegionId } from "@/lib/layout/layout-arrangement";
import { resolveReadingDensity } from "@/lib/layout/reading-density";
import { SignInButton } from "@/components/layout/header/sign-in-button";
import { HeaderCallControl } from "@/components/layout/voice/header-call-control";
import { useColumnOverlayPlacement } from "@/components/layout/column-edge-context";
import { useMobileStripForm } from "@/components/layout/tabs/mobile-strip-form-context";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useAuthSignInMutation } from "@/hooks/auth/use-auth-sign-in-mutation";
import { useEffectiveHostId } from "@/hooks/host/use-effective-host-id";
import { useHostCrossHostMessaging } from "@/hooks/host/use-host-cross-host-messaging";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useHostLease } from "@/hooks/host/use-host-lease";
import { useServingPeerHostId } from "@/lib/host/serving-decision";
import { cn } from "@/lib/utils";
import { showsAccountMenu, useAuthStore } from "@/stores/auth/auth-store";
import { useHostDoorState } from "@/stores/host/host-door-state-store";
import type { SideTabRowVariant } from "./side-tab-row";
import {
  hostHealthOf,
  useMessagesPausedForLong,
  type HostHealth,
} from "./side-strip-host-health";
import {
  SIDE_STRIP_ACCOUNT_ROW_CLASS,
  SIDE_STRIP_FOOT_CLASS,
  SIDE_STRIP_HOST_DOT_CLASS,
  SIDE_STRIP_NAV_TILE_CLASS,
  SIDE_TAB_ACTIVE_CLASS,
  SIDE_TAB_HOVER_CLASS,
  SIDE_TAB_LEADING_CLASS,
} from "./side-strip-tokens";

/**
 * What trails in the header, in the strip: the running call while its message
 * box is off screen, the update row while an update is pending, the
 * header-hosted readings (left cluster, then right), and the account row that
 * opens the user menu. Only one of the desktop header and the strip is ever
 * mounted, so each region's canvas node and each action registration stays
 * single. The phone shell mounts its own header beside the strip and that
 * header keeps the call and the readings, so the strip draws neither there.
 * Collapsed, one centred column with the avatar tile last; all of it no-drag.
 */
export function SideStripFoot(props: {
  readonly variant: SideTabRowVariant;
}): ReactNode {
  const collapsed = props.variant === "collapsed";
  const mobileForm = useMobileStripForm();
  return (
    <div
      data-testid="side-strip-foot"
      className={cn(
        SIDE_STRIP_FOOT_CLASS,
        "flex shrink-0 flex-col [-webkit-app-region:no-drag]",
        // Expanded, the strip's width is the sign-in panel's `signin`
        // container: narrow, the panel tightens so the device code keeps one
        // line. Collapsed, the panel is in a popover sized by its content,
        // which a container would collapse.
        collapsed ? "items-center" : "@container/signin items-stretch",
      )}
    >
      {mobileForm === null ? (
        <HeaderCallControl place={collapsed ? "rail" : "strip"} />
      ) : null}
      <AppUpdateHeaderButton layout={collapsed ? "icon" : "row"} />
      {mobileForm === null ? <SideStripReadings collapsed={collapsed} /> : null}
      <SideStripAccount variant={props.variant} />
    </div>
  );
}

/**
 * The strip-hosted readings (usage first, then resources) above the account
 * row. Compact ones share one row of equal-width tiles, so two split it in half
 * and one takes all of it; Detailed ones are full-width blocks below, the
 * resource block under a hairline when usage is Detailed too. Collapsed, they
 * stack as rail-wide tiles whatever the density. The regions stay mounted while
 * Hidden (the editor's ghost needs its host), so the row hides itself when none
 * of them draws.
 */
function SideStripReadings(props: { readonly collapsed: boolean }): ReactNode {
  const regions = useStripReadingRegions();
  const drawn = {
    usageLimits: useRegionDrawn("usageLimits"),
    resourceMonitor: useRegionDrawn("resourceMonitor"),
  };
  const placement = props.collapsed ? "side-strip-collapsed" : "side-strip";
  const detailed = {
    usageLimits:
      resolveReadingDensity(useRegionDensity("usageLimits"), placement) ===
      "detailed",
    resourceMonitor:
      resolveReadingDensity(useRegionDensity("resourceMonitor"), placement) ===
      "detailed",
  };
  const empty = !regions.some((region) => drawn[region]);
  const region = (id: BarRegionId): ReactNode =>
    id === "usageLimits" ? (
      <HeaderUsageRegion key={id} placement={placement} />
    ) : (
      <HeaderResourceRegion key={id} placement={placement} />
    );
  const compactRegions = regions.filter((id) => !detailed[id]);
  const detailedRegions = regions.filter((id) => detailed[id]);
  return (
    <div
      data-testid="side-strip-readings"
      className={cn(
        "flex gap-2",
        props.collapsed ? "w-10 flex-col" : "flex-col",
        empty && "hidden",
      )}
    >
      {compactRegions.length === 0 ? null : (
        <div
          data-testid="side-strip-readings-tiles"
          className={cn(
            "gap-2",
            props.collapsed
              ? "flex flex-col"
              : "grid auto-cols-fr grid-flow-col",
          )}
        >
          {compactRegions.map(region)}
        </div>
      )}
      {detailedRegions.map((id, index) => (
        <div
          key={id}
          data-testid={`side-strip-readings-${id}`}
          className={cn(
            "flex",
            (index > 0 || compactRegions.length > 0) &&
              "border-t border-border/50 pt-2",
          )}
        >
          {region(id)}
        </div>
      ))}
    </div>
  );
}

/** Whether a reading draws anything: shown, or ghosted by the editor. */
function useRegionDrawn(regionId: "usageLimits" | "resourceMonitor"): boolean {
  const shown = useRegionShown(regionId);
  const ghost = useRegionGhost(regionId);
  return shown || ghost;
}

export function SideStripAccount(props: {
  readonly variant: SideTabRowVariant;
}): ReactNode {
  const profile = useAuthStore((state) => state.profile);
  const showAccount = useAuthStore(showsAccountMenu);
  if (!showAccount || profile === null) {
    return props.variant === "collapsed" ? (
      <RailSignIn />
    ) : (
      <SignInButton layout="compact" />
    );
  }
  return (
    <AccountMenu
      variant={props.variant}
      userName={profile.userName}
      email={profile.email}
      avatarUrl={profile.avatarUrl ?? null}
    />
  );
}

/**
 * The user menu behind the account row. A `degraded` host changes the row's
 * dot alone and says why on hover, in place of the name the row already
 * shows: the host is connected and everything on it works, so the row keeps
 * its name.
 */
function AccountMenu(props: {
  readonly variant: SideTabRowVariant;
  readonly userName: string;
  readonly email: string;
  readonly avatarUrl: string | null;
}): ReactNode {
  const host = useAccountHostReading();
  return (
    <UserMenu
      userName={props.userName}
      email={props.email}
      avatarUrl={props.avatarUrl}
      showAppSettings
      triggerTooltip={
        host.health === "degraded" ? HOST_MESSAGES_DELAYED_NOTE : null
      }
      trigger={
        <AccountRowButton
          variant={props.variant}
          userName={props.userName}
          email={props.email}
          avatarUrl={props.avatarUrl}
          host={host}
        />
      }
    />
  );
}

/**
 * Signed out in the rail: a nav tile where the strip has its "Sign in" button,
 * which is wider than the rail. A click starts the sign-in, as the button does,
 * and opens the strip's sign-in controls beside the rail, so the device code,
 * the progress and any error show there.
 */
function RailSignIn(): ReactNode {
  const placement = useColumnOverlayPlacement("foot");
  const [open, setOpen] = useState(false);
  const signIn = useAuthSignInMutation();
  const signingIn = useAuthStore((state) => state.status === "signing-in");
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <TooltipWrapper
        label={open ? null : "Sign in"}
        side={placement?.side ?? "right"}
        sideOffset={6}
        align={placement?.align}
      >
        <PopoverTrigger asChild>
          <button
            type="button"
            data-layout-passive
            data-active={open}
            aria-label="Sign in"
            data-testid="side-strip-sign-in-tile"
            onClick={() => {
              if (!signingIn && !signIn.isPending) signIn.mutate();
            }}
            className={cn(
              "relative flex shrink-0 items-center justify-center self-center text-muted-foreground outline-none select-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 aria-expanded:text-foreground [-webkit-app-region:no-drag]",
              SIDE_STRIP_NAV_TILE_CLASS,
              SIDE_TAB_HOVER_CLASS,
              open && cn(SIDE_TAB_ACTIVE_CLASS, "text-foreground"),
            )}
          >
            <LogIn className={cn(SIDE_TAB_LEADING_CLASS, "me-0 shrink-0")} />
          </button>
        </PopoverTrigger>
      </TooltipWrapper>
      <PopoverContent
        side={placement?.side}
        align={placement?.align ?? "end"}
        className="w-fit max-w-xs"
      >
        <SignInButton layout="popover" />
      </PopoverContent>
    </Popover>
  );
}

/**
 * The account row: the avatar with the host's health dot, the name, and the
 * host's name. Collapsed, the avatar tile alone. It is the
 * user menu's trigger, so it takes the trigger's props and ref.
 */
function AccountRowButton(
  props: ComponentPropsWithRef<"button"> & {
    readonly variant: SideTabRowVariant;
    readonly userName: string;
    readonly email: string;
    readonly avatarUrl: string | null;
    readonly host: AccountHostReading;
  },
): ReactNode {
  const {
    variant,
    userName,
    email,
    avatarUrl,
    host,
    className,
    ...buttonProps
  } = props;
  const collapsed = variant === "collapsed";
  const avatar = (
    <span className="relative flex shrink-0">
      <UserMenuAvatar userName={userName} email={email} avatarUrl={avatarUrl} />
      <span
        role="img"
        aria-label={HOST_HEALTH_LABEL[host.health]}
        data-testid="side-strip-host-health"
        data-health={host.health}
        className={cn(SIDE_STRIP_HOST_DOT_CLASS, HOST_HEALTH_FILL[host.health])}
      />
    </span>
  );
  return (
    <button
      type="button"
      data-layout-passive
      data-testid="user-menu-trigger"
      aria-label={collapsed ? "Open user menu" : undefined}
      {...buttonProps}
      className={cn(
        "flex min-w-0 shrink-0 items-center text-left outline-none select-none focus-visible:ring-3 focus-visible:ring-ring/50 aria-expanded:bg-foreground/8",
        SIDE_TAB_HOVER_CLASS,
        collapsed
          ? cn(SIDE_STRIP_NAV_TILE_CLASS, "justify-center")
          : cn(SIDE_STRIP_ACCOUNT_ROW_CLASS, "w-full"),
        className,
      )}
    >
      {avatar}
      {collapsed ? null : (
        <>
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-ui-sm font-medium text-foreground">
              {userName}
            </span>
            {host.hostName === null ? null : (
              <span
                data-testid="side-strip-host-line"
                className="truncate text-ui-xs text-muted-foreground"
              >
                {host.hostName}
              </span>
            )}
          </span>
          <ChevronsUpDown
            aria-hidden
            className="size-3.5 shrink-0 text-muted-foreground"
          />
        </>
      )}
    </button>
  );
}

// `degraded` is a host that is serving - connected, running agents - whose
// messages to and from agents on the account's other hosts have been paused
// for a while. It is never shown as unavailable: everything on this host
// still works.
const HOST_MESSAGES_DELAYED_NOTE =
  "Messages to and from agents on your other computers are delayed.";

const HOST_HEALTH_FILL: Readonly<Record<HostHealth, string>> = {
  ready: "bg-success",
  degraded: "bg-warning",
  pending: "bg-warning",
  down: "bg-destructive",
  "update-required": "bg-warning",
  offline: "bg-muted-foreground",
  unknown: "bg-muted-foreground",
};

const HOST_HEALTH_LABEL: Readonly<Record<HostHealth, string>> = {
  ready: "Host connected",
  degraded: `Host connected. ${HOST_MESSAGES_DELAYED_NOTE}`,
  pending: "Host connecting",
  down: "Host unavailable",
  "update-required": "Update required",
  offline: "Offline",
  unknown: "No host",
};

interface AccountHostReading {
  readonly health: HostHealth;
  readonly hostName: string | null;
}

/** The app-wide host's health and name, for the account row. */
function useAccountHostReading(): AccountHostReading {
  const servesFromPool = useServingPeerHostId() === POOL_HOST_ID;
  const hostId = useEffectiveHostId();
  const entry = useHostDirectoryEntry(hostId);
  const lease = displayLease(
    useHostLease(hostId),
    useRelayBlocked() && relayIsRoute(entry),
  );
  // `null` follows the effective host: the same machine `hostId` names, read
  // through the requester the selection layer pins for it.
  const messagesPausedForLong = useMessagesPausedForLong(
    useHostCrossHostMessaging(null),
  );
  // Nobody signed in keeps a session redialing, so the lease can stay
  // `connecting` under a cover that says the host cannot be used.
  const nobodySignedIn = useHostDoorState(hostId)?.kind === "nobody-signed-in";
  if (servesFromPool) {
    return { health: "unknown", hostName: null };
  }
  return {
    health: nobodySignedIn
      ? "down"
      : hostHealthOf(lease, entry, messagesPausedForLong),
    hostName: entry?.label ?? null,
  };
}
