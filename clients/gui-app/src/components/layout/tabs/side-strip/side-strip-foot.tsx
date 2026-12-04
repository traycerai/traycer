import { useState, type ComponentPropsWithRef, type ReactNode } from "react";
import { ChevronsUpDown, LogIn } from "lucide-react";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { HostLeaseStatus } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import type { HostStatusCrossHostMessaging } from "@traycer/protocol/host/status/contracts";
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
import { useAuthStore } from "@/stores/auth/auth-store";
import { useHostDoorState } from "@/stores/host/host-door-state-store";
import type { SideTabRowVariant } from "./side-tab-row";
import { NavRowButton } from "./side-strip-nav-rows";
import {
  SIDE_STRIP_ACCOUNT_ROW_CLASS,
  SIDE_STRIP_FOOT_CLASS,
  SIDE_STRIP_HOST_DOT_CLASS,
  SIDE_STRIP_NAV_TILE_CLASS,
  SIDE_TAB_HOVER_CLASS,
  SIDE_TAB_LEADING_CLASS,
} from "./side-strip-tokens";

/**
 * What trails in the header, in the strip: the update row while an
 * update is pending, the header-hosted readings (left cluster, then right),
 * and the account row that opens the user menu. Notifications and All tasks moved to
 * the top block. Only one of the desktop header and the strip is ever mounted,
 * so each region's canvas node and each action registration stays single. The
 * phone shell mounts its own header beside the strip and that header keeps the
 * readings, so the strip draws none there. Collapsed, one centred column with
 * the avatar tile last; all of it no-drag.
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
  const isSignedIn = useAuthStore((state) => state.status === "signed-in");
  if (!isSignedIn || profile === null) {
    return props.variant === "collapsed" ? (
      <RailSignIn />
    ) : (
      <SignInButton layout="compact" />
    );
  }
  const avatarUrl = profile.avatarUrl ?? null;
  return (
    <UserMenu
      userName={profile.userName}
      email={profile.email}
      avatarUrl={avatarUrl}
      showAppSettings
      trigger={
        <AccountRowButton
          variant={props.variant}
          userName={profile.userName}
          email={profile.email}
          avatarUrl={avatarUrl}
        />
      }
    />
  );
}

/**
 * The line under the account in the phone's drawer: the host the app works
 * on, and whether the window reaches it. Nothing while there is no host.
 */
export function SideStripHostStatus(): ReactNode {
  const host = useAccountHostReading();
  if (host.hostName === null) return null;
  return (
    <div
      data-testid="side-strip-host-status"
      className="flex min-w-0 items-center gap-2.5 border-t border-border px-2 pt-1.5 text-ui-xs text-muted-foreground"
    >
      <span className="min-w-0 truncate">{host.hostName}</span>
      <span aria-hidden className="min-w-0 flex-1" />
      <span className="flex shrink-0 items-center gap-1.5">
        <span
          aria-hidden
          className={cn("size-1.5 rounded-full", HOST_HEALTH_FILL[host.health])}
        />
        {HOST_HEALTH_WORD[host.health]}
      </span>
    </div>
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
          <NavRowButton
            variant="collapsed"
            active={open}
            aria-label="Sign in"
            data-testid="side-strip-sign-in-tile"
            onClick={() => {
              if (!signingIn && !signIn.isPending) signIn.mutate();
            }}
          >
            <LogIn className={cn(SIDE_TAB_LEADING_CLASS, "me-0 shrink-0")} />
          </NavRowButton>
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
  },
): ReactNode {
  const { variant, userName, email, avatarUrl, className, ...buttonProps } =
    props;
  const collapsed = variant === "collapsed";
  const host = useAccountHostReading();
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
            <AccountHostLine health={host.health} hostName={host.hostName} />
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
// messages to and from agents on the account's other hosts are paused. It is
// never shown as unavailable: everything on this host still works.
/**
 * The account row's second line. The row is a fixed two-line height, so a
 * degraded host's line takes the host name's place rather than stacking a
 * third line under it.
 */
function AccountHostLine(props: {
  readonly health: HostHealth;
  readonly hostName: string | null;
}): ReactNode {
  if (props.health === "degraded") {
    return (
      <span
        data-testid="side-strip-host-degraded"
        className="truncate text-ui-xs text-warning-foreground"
      >
        {HOST_DEGRADED_LINE}
      </span>
    );
  }
  if (props.hostName === null) return null;
  return (
    <span
      data-testid="side-strip-host-line"
      className="truncate text-ui-xs text-muted-foreground"
    >
      {props.hostName}
    </span>
  );
}

type HostHealth = "ready" | "degraded" | "pending" | "down" | "unknown";

const HOST_DEGRADED_LINE = "Degraded: cross-host messages paused";

const HOST_HEALTH_FILL: Readonly<Record<HostHealth, string>> = {
  ready: "bg-success",
  degraded: "bg-warning",
  pending: "bg-warning",
  down: "bg-destructive",
  unknown: "bg-muted-foreground",
};

const HOST_HEALTH_LABEL: Readonly<Record<HostHealth, string>> = {
  ready: "Host connected",
  degraded: `Host connected. ${HOST_DEGRADED_LINE}`,
  pending: "Host connecting",
  down: "Host unavailable",
  unknown: "No host",
};

const HOST_HEALTH_WORD: Readonly<Record<HostHealth, string>> = {
  ready: "Connected",
  degraded: "Connected",
  pending: "Connecting",
  down: "Unavailable",
  unknown: "No host",
};

function hostHealthOf(
  status: HostLeaseStatus | null,
  messaging: HostStatusCrossHostMessaging | null,
): HostHealth {
  switch (status) {
    case "ready":
      return messaging?.state === "paused" ? "degraded" : "ready";
    case "connecting":
    case "degraded":
    case "restarting-expected":
      return "pending";
    case "dead":
      return "down";
    case null:
      return "unknown";
  }
}

/** The app-wide host's health and name, for the account row. */
function useAccountHostReading(): {
  readonly health: HostHealth;
  readonly hostName: string | null;
} {
  const servesFromPool = useServingPeerHostId() === POOL_HOST_ID;
  const hostId = useEffectiveHostId();
  const entry = useHostDirectoryEntry(hostId);
  const lease = useHostLease(hostId);
  // `null` follows the effective host: the same machine `hostId` names, read
  // through the requester the selection layer pins for it.
  const messaging = useHostCrossHostMessaging(null);
  // Nobody signed in keeps a session redialing, so the lease can stay
  // `connecting` under a cover that says the host cannot be used.
  const nobodySignedIn = useHostDoorState(hostId)?.kind === "nobody-signed-in";
  if (servesFromPool) {
    return { health: "unknown", hostName: null };
  }
  return {
    health: nobodySignedIn
      ? "down"
      : hostHealthOf(lease?.status ?? null, messaging),
    hostName: entry?.label ?? null,
  };
}
