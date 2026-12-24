import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { StatusBarUsageRefreshSlot } from "@/components/layout/status-bar/status-bar-usage-refresh-slot";
import { ComputerNeededState } from "@/components/host/computer-needed-state";
import { useServedByCloud } from "@/lib/host/serving-decision";
import { useAccountProfileSetEnabledForClient } from "@/hooks/providers/use-account-profile-set-enabled";
import { useColumnOverlayPlacement } from "@/components/layout/column-edge-context";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Eye, EyeOff, Gauge, Settings } from "lucide-react";
import {
  DEFAULT_ACCOUNT_CONTEXT,
  type AccountContext,
} from "@traycer/protocol/common/schemas";
import { HOST_KIND_WORDS } from "@traycer/protocol/host/host-status";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import {
  AgentSpinningDots,
  MutedAgentSpinner,
} from "@/components/ui/agent-spinning-dots";
import { WorkingShimmerText } from "@/components/ui/working-shimmer-text";
import { PopoverContent } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { RefreshIconButton } from "@/components/refresh-icon-button";
import { ReportIssueAction } from "@/components/report-issue/report-issue-action";
import {
  createReportIssueContext,
  type ReportIssueContext,
} from "@/lib/report-issue-context";
import {
  HarnessIcon,
  PendingHarnessIcon,
} from "@/components/home/pickers/harness-icon";
import { AccentDot } from "@/components/providers/accent-dot";
import { ProfileOtherNameChips } from "@/components/providers/profile-other-name-chips";
import {
  profileCommitId,
  profileSignInWithheld,
  profileDisplayLabel,
  resolvedProfileRow,
  type RemovedProviderProfile,
  profileInventoryNotice,
  profileInventoryAttributes,
  profileOtherNames,
  profileAuthStatusText,
  profileEligibilityToggleDisabledReason,
  profileEnablementTooltipText,
} from "@/components/providers/provider-profile-model";
import {
  ChatCredentialNotice,
  ProviderRateLimitDetail,
  type ProviderRateLimitQueryState,
} from "@/components/settings/panels/provider-rate-limit-views";
import { OpenModelProvidersButton } from "@/components/settings/panels/opencode-go-actions";
import { resolveCodexResetCreditAction } from "@/components/settings/panels/codex-reset-credit-availability";
import {
  useProvidersList,
  useProvidersListForClient,
} from "@/hooks/providers/use-providers-list-query";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostProviderRateLimitsQuery } from "@/hooks/host/use-host-provider-rate-limits-query";
import { useRefreshProviderRateLimitsOnMount } from "@/hooks/host/use-refresh-provider-rate-limits-on-mount";
import {
  useHostQueries,
  useHostQueriesWithResponseMap,
} from "@/hooks/host/use-host-queries";
import { providerRateLimitQueryOptions } from "@/hooks/host/provider-rate-limit-query-options";
import {
  isTransientUnavailableReason,
  mapResponseToProviderRateLimitEnvelope,
  type ProviderRateLimitEnvelope,
} from "@/lib/rate-limits/rate-limit-envelope";
import { useAddressableHostId } from "@/hooks/host/use-addressable-host-id";
import type { RateLimitUnavailableReason } from "@traycer/protocol/host";
import type { TraycerTeamSubscription } from "@traycer/protocol/auth";
import type {
  ProviderId,
  ProviderAuthStatus,
  ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import {
  useVisibleRateLimitProviders,
  type ConfiguredRateLimitProvider,
  type MappedVisibleRateLimitProvider,
  type VisibleRateLimitProvider,
} from "@/hooks/rate-limits/use-configured-rate-limit-providers";
import { useProviderRateLimitFetchScope } from "@/hooks/rate-limits/use-provider-rate-limit-fetch-scope";
import { useStatusBarRateLimitSegments } from "@/hooks/rate-limits/use-status-bar-rate-limit-segments";
import { isWindowedRateLimitProvider } from "@/lib/rate-limits/rate-limit-window-catalog";
import { limitedProviderIds } from "@/lib/rate-limits/limited-profiles";
import { useProviderRateLimitRefresh } from "@/hooks/rate-limits/use-provider-rate-limit-refresh";
import {
  resolveStatusBarProfileIds,
  useRateLimitProfileSelection,
  type RateLimitProfileSelection,
} from "@/hooks/rate-limits/use-rate-limit-profile-selection";
import { fetchProviderRateLimits } from "@/lib/rate-limits/provider-rate-limit-fetch";
import { refetchProvidersListAfterRefresh } from "@/lib/rate-limits/refetch-providers-list-after-refresh";
import { MonitorHostPicker } from "@/components/settings/host-scope/monitor-host-picker";
import { isHostScopeUsable } from "@/components/settings/host-scope/host-scope-status";
import { isHostSwitcherListInteraction } from "@/components/settings/host-scope/host-switcher-portal";
import {
  useHostScope,
  type HostScope,
} from "@/components/settings/host-scope/use-host-scope";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { useRouterState } from "@tanstack/react-router";
import { isSettingsPath } from "@/stores/tabs/kinds/settings";
import { useTabsStore } from "@/stores/tabs/store";
import { flattenStripItemRefs } from "@/stores/tabs/layout";
import {
  formatUnavailableReason,
  resolvePopoverProviderRateLimitState,
  resolveProviderPlanLabel,
  type PopoverProviderRateLimitState,
} from "@/lib/provider-rate-limit-content";
import { useHostClient, type HostRpcRegistry } from "@/lib/host";
import { useHostEnvironmentBindings } from "@/hooks/environment/use-host-environment-bindings-query";
import { useProviderProfileEnablementPending } from "@/hooks/providers/use-providers-set-profile-enabled-mutation";
import { useProvidersRefreshProfileStatusForClient } from "@/hooks/providers/use-providers-refresh-profile-status-mutation";
import { mergeOrder } from "@/lib/order-merge";
import {
  providerDisplayName,
  providerIdToGuiHarnessId,
  sortProviderStatesByProviderOrder,
} from "@/lib/provider-ordering";
import { queryKeys } from "@/lib/query-keys";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import {
  PROVIDER_RATE_LIMITS_STALE_TIME_MS,
  isRateLimitProfileFetchEligible,
  isRateLimitCapableProvider,
  rateLimitFetchLane,
  type RateLimitFetchEligibility,
  type RateLimitProviderId,
} from "@/lib/rate-limit-providers";
import { useRelativeTimestamp, useSampledNow } from "@/lib/relative-time";
import {
  useSystemTabModalActions,
  useSystemOverlayActive,
} from "@/stores/tabs/use-system-tab-modal";
import { useAuthUser } from "@/hooks/auth/use-auth-user-query";
import {
  resolveAccountContext,
  useAccountContextStore,
} from "@/stores/auth/account-context-store";
import {
  accountContextValue,
  isTraycerEligible,
  resolveTraycerSubscriptionState,
  selectSubscription,
  subscriptionPlanLabel,
  usesCreditView,
  type TraycerSubscription,
  type TraycerSubscriptionState,
} from "@/lib/auth/traycer-subscription-content";
import { TraycerSubscriptionView } from "@/components/settings/panels/traycer-subscription-views";
import {
  useRateLimitPopoverStore,
  type RateLimitPopoverRevealTarget,
  type RateLimitPopoverTab,
} from "@/stores/rate-limits/rate-limit-popover-store";
import {
  statusBarShownProfileIds,
  withShownProfileIds,
  type StatusBarShownProfiles,
} from "@/lib/layout/layout-arrangement";
import { useArrangementValue, useRegionShown } from "@/lib/layout-overrides";
import { useLayoutStore } from "@/stores/layout/layout-store";
import { carryViewedHostIntoSettingsScope } from "@/components/settings/host-scope/carry-viewed-host-into-settings";
import { useProvidersFocusStore } from "@/stores/settings/providers-focus-store";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";
import { LAYOUT } from "@/components/settings/panels/layout-settings.definitions";
import { isMobileApp } from "@/lib/mobile-app";
import { cn } from "@/lib/utils";
import { MachineName } from "@/components/machine-name";

/**
 * A rail/Overview entry, in draw order: either a host-RPC provider or the
 * synthetic Traycer entry. `railTabProviderId` maps each to a `ProviderId` so a
 * single `sortProviderStatesByProviderOrder` positions Traycer at its
 * `PROVIDER_ID_ORDER` slot among the providers, and the user's own
 * `usageProviders` arrangement then reorders the lot through `mergeOrder` -
 * the same two steps the status-bar strip takes, so the rail reads top to
 * bottom in the order the strip reads left to right.
 */
type RailTabDescriptor =
  | { readonly kind: "provider"; readonly providerId: ProviderId }
  | { readonly kind: "traycer" };

const PERSONAL_ACCOUNT_CONTEXT: AccountContext = { type: "PERSONAL" };
const NO_RATE_LIMIT_FETCH_ELIGIBILITY: RateLimitFetchEligibility = {
  ambient: false,
  managedProfiles: false,
};
/** What the strip draws for a provider while the strip itself is not on screen. */
const NO_PROFILE_IDS: ReadonlyArray<string | null> = [];
const NO_PROFILES: readonly ProviderProfile[] = [];
// The usage cards draw live rows only; a reveal never names a removed account.
const NO_REMOVED_PROFILES: readonly RemovedProviderProfile[] = [];

const POPOVER_SURFACE_CLASS_NAME =
  "relative w-[min(92vw,30rem)] min-w-[min(92vw,20rem,var(--radix-popover-content-available-width))] max-w-[var(--radix-popover-content-available-width)] max-h-[var(--radix-popover-content-available-height)] overflow-hidden";

type RateLimitPopoverResizeDirection =
  | "n"
  | "ne"
  | "e"
  | "se"
  | "s"
  | "sw"
  | "w"
  | "nw";

interface RateLimitPopoverPositionLock {
  readonly wrapperElement: HTMLElement;
  offsetXPx: number;
  offsetYPx: number;
  readonly setOffset: (xPx: number, yPx: number) => void;
  readonly restore: () => void;
}

interface RateLimitPopoverViewportBounds {
  readonly rightPx: number;
  readonly bottomPx: number;
}

interface RateLimitPopoverResizeDrag {
  readonly pointerId: number;
  readonly direction: RateLimitPopoverResizeDirection;
  readonly startClientX: number;
  readonly startClientY: number;
  readonly startLeftPx: number;
  readonly startTopPx: number;
  readonly startRightPx: number;
  readonly startBottomPx: number;
  readonly startWidthPx: number;
  readonly startHeightPx: number;
  readonly viewportRightPx: number;
  readonly viewportBottomPx: number;
  readonly positionLock: RateLimitPopoverPositionLock;
  readonly restorePositionOnCancel: boolean;
  readonly startPositionOffsetXPx: number;
  readonly startPositionOffsetYPx: number;
  readonly previousInlineWidth: string;
  readonly previousInlineHeight: string;
  latestWidthPx: number;
  latestHeightPx: number;
  moved: boolean;
}

const RATE_LIMIT_POPOVER_RESIZE_DIRECTIONS = [
  "n",
  "ne",
  "e",
  "se",
  "s",
  "sw",
  "w",
  "nw",
] as const;

function isRateLimitPopoverResizeDirection(
  value: string | undefined,
): value is RateLimitPopoverResizeDirection {
  return RATE_LIMIT_POPOVER_RESIZE_DIRECTIONS.some(
    (direction) => direction === value,
  );
}

const RATE_LIMIT_POPOVER_RESIZE_HANDLE_CLASS_NAMES = {
  n: "absolute inset-x-3 top-0 z-20 h-2 cursor-n-resize touch-none",
  ne: "absolute top-0 right-0 z-30 size-3 cursor-ne-resize touch-none",
  e: "absolute inset-y-3 right-0 z-20 w-2 cursor-e-resize touch-none",
  se: "absolute right-0 bottom-0 z-30 size-3 cursor-se-resize touch-none",
  s: "absolute inset-x-3 bottom-0 z-20 h-2 cursor-s-resize touch-none",
  sw: "absolute bottom-0 left-0 z-30 size-3 cursor-sw-resize touch-none",
  w: "absolute inset-y-3 left-0 z-20 w-2 cursor-w-resize touch-none",
  nw: "absolute top-0 left-0 z-30 size-3 cursor-nw-resize touch-none",
} satisfies Record<RateLimitPopoverResizeDirection, string>;

const RATE_LIMIT_POPOVER_COLLISION_PADDING_PX = 12;

// Radix owns the floating wrapper's transform and rewrites it whenever content
// size changes. Lock that transform for the rest of this popover opening so a
// resize can move the exact active edge without Radix re-anchoring underneath
// the pointer. The observer only restores one expected transform; it never
// derives another offset from the moved element, avoiding a feedback loop.
function createRateLimitPopoverPositionLock(
  wrapperElement: HTMLElement,
): RateLimitPopoverPositionLock {
  const originalTransform = wrapperElement.style.transform;
  const originalTransformPriority =
    wrapperElement.style.getPropertyPriority("transform");
  let expectedTransform = originalTransform;
  let restored = false;
  const applyExpectedTransform = (): void => {
    if (restored) return;
    if (
      wrapperElement.style.transform === expectedTransform &&
      wrapperElement.style.getPropertyPriority("transform") === "important"
    ) {
      return;
    }
    wrapperElement.style.setProperty(
      "transform",
      expectedTransform,
      "important",
    );
  };
  const observer = new MutationObserver(applyExpectedTransform);
  const positionLock: RateLimitPopoverPositionLock = {
    wrapperElement,
    offsetXPx: 0,
    offsetYPx: 0,
    setOffset: (xPx, yPx) => {
      positionLock.offsetXPx = xPx;
      positionLock.offsetYPx = yPx;
      const offsetTransform = `translate(${xPx}px, ${yPx}px)`;
      expectedTransform =
        originalTransform === "" || originalTransform === "none"
          ? offsetTransform
          : `${originalTransform} ${offsetTransform}`;
      applyExpectedTransform();
    },
    restore: () => {
      if (restored) return;
      restored = true;
      observer.disconnect();
      if (originalTransform === "") {
        wrapperElement.style.removeProperty("transform");
        return;
      }
      wrapperElement.style.setProperty(
        "transform",
        originalTransform,
        originalTransformPriority,
      );
    },
  };
  observer.observe(wrapperElement, {
    attributes: true,
    attributeFilter: ["style"],
  });
  applyExpectedTransform();
  return positionLock;
}

function rateLimitPopoverViewportBounds(
  surface: HTMLDivElement,
  rect: DOMRect,
): RateLimitPopoverViewportBounds {
  const ownerDocument = surface.ownerDocument;
  const win = ownerDocument.defaultView;
  const viewportWidth =
    ownerDocument.documentElement.clientWidth || win?.innerWidth || rect.right;
  const viewportHeight =
    ownerDocument.documentElement.clientHeight ||
    win?.innerHeight ||
    rect.bottom;
  return {
    rightPx: viewportWidth - RATE_LIMIT_POPOVER_COLLISION_PADDING_PX,
    bottomPx: viewportHeight - RATE_LIMIT_POPOVER_COLLISION_PADDING_PX,
  };
}

type RateLimitPopoverSurfaceVariant = "content" | "empty";

function railTabProviderId(tab: RailTabDescriptor): ProviderId {
  return tab.kind === "traycer" ? "traycer" : tab.providerId;
}

function useUsageRailInventory() {
  // The selected host controls Traycer enablement. Account eligibility is global.
  const traycerSubscription = useTraycerAccountSubscription();
  const providersQuery = useProvidersList({ enabled: true, subscribed: true });
  const inventory = providersQuery.data?.providers;
  const traycerEnabled =
    inventory?.some(
      (provider) => provider.providerId === "traycer" && provider.enabled,
    ) === true;
  const includeTraycer = traycerEnabled && traycerSubscription.eligible;
  const checkingProviders = new Set<ProviderId>();
  for (const provider of inventory ?? []) {
    if (provider.availabilityPending || provider.authPending) {
      checkingProviders.add(provider.providerId);
    }
  }

  // A missing list and a confirmed empty result both produce zero tabs.
  // Only wait for account eligibility when the host offers Traycer.
  const account = traycerSubscription.query;
  const unresolvedAccount =
    traycerEnabled && account.isEnabled && account.data === undefined
      ? account
      : null;
  return {
    checkingProviders,
    unresolved: inventory === undefined ? providersQuery : unresolvedAccount,
    traycerRefreshTarget: {
      enabled: includeTraycer,
      rateLimitAccountContexts: traycerSubscription.rateLimitAccountContexts,
      isFetching: account.isFetching,
      refetch: account.refetch,
    },
  };
}

/** Resolves subscription eligibility independently of host availability. */
function useTraycerAccountSubscription() {
  const query = useAuthUser();
  const storedAccountContext = useAccountContextStore((s) => s.accountContext);
  const user = query.data ?? null;
  const teams = user?.teamSubscriptions ?? [];
  const teamIds = new Set(teams.map((team) => team.team.id));
  const resolvedAccountContext = resolveAccountContext(
    storedAccountContext,
    teamIds,
  );
  const personalSubscription = user?.userSubscription ?? null;
  const subscription = selectSubscription(user, resolvedAccountContext, teams);
  const accountSubscriptions = [
    {
      accountContext: PERSONAL_ACCOUNT_CONTEXT,
      subscription: personalSubscription,
    },
    ...teams.map((team) => ({
      accountContext: { type: "TEAM" as const, teamId: team.team.id },
      subscription: team,
    })),
  ];
  const eligible = accountSubscriptions.some(
    (account) =>
      account.subscription !== null && isTraycerEligible(account.subscription),
  );
  const rateLimitAccountContexts = accountSubscriptions
    .filter(
      (account) =>
        account.subscription !== null && !usesCreditView(account.subscription),
    )
    .map((account) => account.accountContext);
  return {
    query,
    resolvedAccountContext,
    teams,
    personalSubscription,
    subscription,
    eligible,
    rateLimitAccountContexts,
  };
}

function orderRailTabs(
  providers: ReadonlyArray<VisibleRateLimitProvider>,
  includeTraycer: boolean,
  usageOrder: ReadonlyArray<RateLimitProviderId>,
): ReadonlyArray<RailTabDescriptor> {
  const descriptors: RailTabDescriptor[] = providers.map((provider) => ({
    kind: "provider",
    providerId: provider.providerId,
  }));
  if (includeTraycer) descriptors.push({ kind: "traycer" });
  const canonical = sortProviderStatesByProviderOrder(
    descriptors.map((descriptor) => ({
      providerId: railTabProviderId(descriptor),
      descriptor,
    })),
  );
  // The arrangement names only windowed providers; a tab it cannot place (a
  // credits-only provider, Traycer) lands beside its canonical neighbour,
  // exactly as a late-connected provider does in the strip.
  const byProviderId = new Map(
    canonical.map((entry) => [entry.providerId, entry.descriptor]),
  );
  return mergeOrder(
    usageOrder,
    canonical.map((entry) => entry.providerId),
  ).flatMap((providerId) => {
    const descriptor = byProviderId.get(providerId);
    return descriptor === undefined ? [] : [descriptor];
  });
}

function configuredProviderProfiles(
  providers: ReadonlyArray<VisibleRateLimitProvider>,
  providerId: ProviderId,
): ReadonlyArray<ProviderProfile> {
  const provider = providers.find(
    (candidate) => candidate.providerId === providerId,
  );
  return provider === undefined ? [] : provider.profiles;
}

function providerFetchEligibility(
  providers: ReadonlyArray<VisibleRateLimitProvider>,
  providerId: ProviderId,
): RateLimitFetchEligibility {
  return (
    providers.find((candidate) => candidate.providerId === providerId)
      ?.fetchEligibility ?? NO_RATE_LIMIT_FETCH_ELIGIBILITY
  );
}

function refreshTargetsForProvider(
  provider: ConfiguredRateLimitProvider,
): ReadonlyArray<string | null> {
  if (provider.profiles.length === 0) {
    return provider.fetchEligibility.ambient ? [null] : [];
  }
  return provider.profiles
    .filter((profile) =>
      isRateLimitProfileFetchEligible(provider.fetchEligibility, profile),
    )
    .map(rateLimitProfileId);
}

function rateLimitProfileId(profile: ProviderProfile): string | null {
  return profile.kind === "ambient" ? null : profile.profileId;
}

/**
 * The header rate-limit popover content: a left rail (Overview + one tab per
 * connected provider) and a detail pane, mirroring the composer's model-picker
 * shell.
 * The whole body is a child of `PopoverContent`, so Radix only mounts it - and
 * runs its queries - while the popover is open. The selected tab is persisted
 * separately so reopening restores the provider the user last inspected.
 */
export function RateLimitPopover({
  onClose,
  profileSelection,
  scope,
  hasExplicitPick,
  side,
  align,
}: {
  readonly onClose: () => void;
  readonly profileSelection: RateLimitProfileSelection;
  readonly scope: HostScope;
  readonly hasExplicitPick: boolean;
  /**
   * Which way the panel opens, and which of the trigger's edges it lines up
   * with. Both are the caller's to state rather than this component's to guess:
   * the header hangs a right-aligned panel below its glyph, and the status bar
   * opens upward from a trigger at the left end of the strip, where an
   * `end`-aligned panel would run off the window.
   */
  readonly side: "top" | "bottom";
  readonly align: "start" | "end";
}): ReactNode {
  const placement = useColumnOverlayPlacement("foot");
  return (
    <PopoverContent
      side={placement?.side ?? side}
      align={placement?.align ?? align}
      sideOffset={8}
      collisionPadding={RATE_LIMIT_POPOVER_COLLISION_PADDING_PX}
      role="dialog"
      aria-label="Usage limits"
      layout="panel"
      className="w-fit max-w-[var(--radix-popover-content-available-width)] max-h-[var(--radix-popover-content-available-height)]"
      // Radix auto-focuses the first focusable child on open. Here that's the
      // Overview rail tab, whose `TooltipWrapper` opens the tooltip on focus
      // (keyboard a11y) - so it would pop open the instant the popover mounts
      // and never receive a mouseleave/blur to close it. This popover has no
      // field to type into (unlike the composer's model picker, whose first
      // focusable is its search input, so it wants and keeps the auto-focus), so
      // opting out of the initial focus is harmless and stops the stuck tooltip.
      onOpenAutoFocus={(event) => event.preventDefault()}
      onInteractOutside={(event) => {
        const target = event.target;
        if (
          target instanceof Element &&
          (target.closest('[data-testid="confirm-destructive-dialog"]') !==
            null ||
            target.closest('[data-slot="dialog-overlay"]') !== null ||
            target.closest("[data-usage-failure-trigger]") !== null ||
            // The host switcher's own list is a nested Radix popover, so it
            // portals OUTSIDE this content and every click in it reads as an
            // interaction outside. Without this, opening the picker closed the
            // surface the picker exists to scope, and no host could ever be
            // chosen. Shared with every other container that embeds it.
            isHostSwitcherListInteraction(target))
        ) {
          event.preventDefault();
        }
      }}
    >
      <RateLimitPopoverBody
        onClose={onClose}
        profileSelection={profileSelection}
        scope={scope}
        hasExplicitPick={hasExplicitPick}
      />
    </PopoverContent>
  );
}

/**
 * Viewport-bounded resize surface with OS-style hit areas on every edge and
 * corner. Drag frames mutate inline dimensions directly, while pointer release
 * commits the final measured size once so subsequent opens restore it.
 */
function RateLimitPopoverResizeSurface({
  variant,
  children,
}: {
  readonly variant: RateLimitPopoverSurfaceVariant;
  readonly children: ReactNode;
}): ReactNode {
  const size = useRateLimitPopoverStore((state) => state.size);
  const setSize = useRateLimitPopoverStore((state) => state.setSize);
  const dragRef = useRef<RateLimitPopoverResizeDrag | null>(null);
  const positionLockRef = useRef<RateLimitPopoverPositionLock | null>(null);
  useEffect(
    () => () => {
      positionLockRef.current?.restore();
    },
    [],
  );

  const startResize = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0 || dragRef.current !== null) return;
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    const direction = target.dataset.resizeDirection;
    if (!isRateLimitPopoverResizeDirection(direction)) return;

    const surface = event.currentTarget;
    const positionWrapper = surface.closest<HTMLElement>(
      "[data-radix-popper-content-wrapper]",
    );
    if (positionWrapper === null) return;
    const rect = surface.getBoundingClientRect();
    const { width, height } = rect;
    if (width <= 0 || height <= 0) return;
    const viewportBounds = rateLimitPopoverViewportBounds(surface, rect);
    event.preventDefault();
    event.stopPropagation();
    surface.setPointerCapture(event.pointerId);
    const existingPositionLock = positionLockRef.current;
    const restorePositionOnCancel =
      existingPositionLock === null ||
      existingPositionLock.wrapperElement !== positionWrapper;
    if (
      existingPositionLock !== null &&
      existingPositionLock.wrapperElement !== positionWrapper
    ) {
      existingPositionLock.restore();
    }
    const positionLock = restorePositionOnCancel
      ? createRateLimitPopoverPositionLock(positionWrapper)
      : existingPositionLock;
    positionLockRef.current = positionLock;
    const drag: RateLimitPopoverResizeDrag = {
      pointerId: event.pointerId,
      direction,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startLeftPx: rect.left,
      startTopPx: rect.top,
      startRightPx: rect.right,
      startBottomPx: rect.bottom,
      startWidthPx: width,
      startHeightPx: height,
      viewportRightPx: viewportBounds.rightPx,
      viewportBottomPx: viewportBounds.bottomPx,
      positionLock,
      restorePositionOnCancel,
      startPositionOffsetXPx: positionLock.offsetXPx,
      startPositionOffsetYPx: positionLock.offsetYPx,
      previousInlineWidth: surface.style.width,
      previousInlineHeight: surface.style.height,
      latestWidthPx: width,
      latestHeightPx: height,
      moved: false,
    };
    dragRef.current = drag;
    // Freeze both axes at their computed dimensions before the first drag frame;
    // otherwise a content reflow can change the untouched axis mid-drag.
    surface.style.width = `${width}px`;
    surface.style.height = `${height}px`;
  };

  const resizeDuringDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current;
    if (drag === null || drag.pointerId !== event.pointerId) return;
    event.preventDefault();
    const deltaX = event.clientX - drag.startClientX;
    const deltaY = event.clientY - drag.startClientY;
    const resizeFromLeft = drag.direction.includes("w");
    const resizeFromRight = drag.direction.includes("e");
    const resizeFromTop = drag.direction.includes("n");
    const resizeFromBottom = drag.direction.includes("s");
    let widthDelta = 0;
    if (resizeFromLeft) widthDelta = -deltaX;
    else if (resizeFromRight) widthDelta = deltaX;
    let heightDelta = 0;
    if (resizeFromTop) heightDelta = -deltaY;
    else if (resizeFromBottom) heightDelta = deltaY;
    let maxWidthPx = drag.startWidthPx;
    if (resizeFromLeft) {
      maxWidthPx = drag.startRightPx - RATE_LIMIT_POPOVER_COLLISION_PADDING_PX;
    } else if (resizeFromRight) {
      maxWidthPx = drag.viewportRightPx - drag.startLeftPx;
    }
    let maxHeightPx = drag.startHeightPx;
    if (resizeFromTop) {
      maxHeightPx =
        drag.startBottomPx - RATE_LIMIT_POPOVER_COLLISION_PADDING_PX;
    } else if (resizeFromBottom) {
      maxHeightPx = drag.viewportBottomPx - drag.startTopPx;
    }
    drag.latestWidthPx = Math.min(
      Math.max(1, maxWidthPx),
      Math.max(1, drag.startWidthPx + widthDelta),
    );
    drag.latestHeightPx = Math.min(
      Math.max(1, maxHeightPx),
      Math.max(1, drag.startHeightPx + heightDelta),
    );
    event.currentTarget.style.width = `${drag.latestWidthPx}px`;
    event.currentTarget.style.height = `${drag.latestHeightPx}px`;
    const measured = event.currentTarget.getBoundingClientRect();
    drag.moved =
      measured.width !== drag.startWidthPx ||
      measured.height !== drag.startHeightPx;
    const offsetDeltaXPx = resizeFromLeft
      ? drag.startWidthPx - measured.width
      : 0;
    const offsetDeltaYPx = resizeFromTop
      ? drag.startHeightPx - measured.height
      : 0;
    drag.positionLock.setOffset(
      drag.startPositionOffsetXPx + offsetDeltaXPx,
      drag.startPositionOffsetYPx + offsetDeltaYPx,
    );
  };

  const finishResize = (
    event: ReactPointerEvent<HTMLDivElement>,
    commit: boolean,
  ): void => {
    const drag = dragRef.current;
    if (drag === null || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    const surface = event.currentTarget;
    if (surface.hasPointerCapture(event.pointerId)) {
      surface.releasePointerCapture(event.pointerId);
    }
    if (!commit || !drag.moved) {
      surface.style.width = drag.previousInlineWidth;
      surface.style.height = drag.previousInlineHeight;
      if (drag.restorePositionOnCancel) {
        drag.positionLock.restore();
        if (positionLockRef.current === drag.positionLock) {
          positionLockRef.current = null;
        }
      } else {
        drag.positionLock.setOffset(
          drag.startPositionOffsetXPx,
          drag.startPositionOffsetYPx,
        );
      }
      return;
    }

    const measured = surface.getBoundingClientRect();
    const widthPx = measured.width > 0 ? measured.width : drag.latestWidthPx;
    const heightPx =
      measured.height > 0 ? measured.height : drag.latestHeightPx;
    surface.style.width = `${widthPx}px`;
    surface.style.height = `${heightPx}px`;
    setSize({ widthPx, heightPx });
  };

  return (
    <div
      data-testid="rate-limit-popover-resize-surface"
      className={cn(
        POPOVER_SURFACE_CLASS_NAME,
        variant === "content"
          ? "flex h-[max(50vh,22rem)] min-h-[min(35vh,16rem,var(--radix-popover-content-available-height))] flex-col"
          : "flex min-h-[min(20vh,8rem,var(--radix-popover-content-available-height))] flex-col",
      )}
      style={
        size === null
          ? undefined
          : { width: size.widthPx, height: size.heightPx }
      }
      onPointerDown={startResize}
      onPointerMove={resizeDuringDrag}
      onPointerUp={(event) => finishResize(event, true)}
      onPointerCancel={(event) => finishResize(event, false)}
      onLostPointerCapture={(event) => finishResize(event, false)}
    >
      {children}
      {RATE_LIMIT_POPOVER_RESIZE_DIRECTIONS.map((direction) => (
        <div
          key={direction}
          aria-hidden="true"
          data-resize-direction={direction}
          data-testid={`rate-limit-popover-resize-${direction}`}
          className={RATE_LIMIT_POPOVER_RESIZE_HANDLE_CLASS_NAMES[direction]}
        />
      ))}
    </div>
  );
}

const UsageDisplayedHostContext = createContext<string | null>(null);

function RateLimitPopoverBody({
  onClose,
  profileSelection,
  scope,
  hasExplicitPick,
}: {
  readonly onClose: () => void;
  readonly profileSelection: RateLimitProfileSelection;
  readonly scope: HostScope;
  readonly hasExplicitPick: boolean;
}): ReactNode {
  const displayedHost =
    scope.vanishedSelection === null ? scope.host : scope.activeHost;
  const header = (
    <RateLimitPopoverHostHeader
      scope={scope}
      displayedHost={displayedHost}
      onClose={onClose}
    />
  );

  // A named vanished pin is disclosed above the active host's data without
  // clearing the saved choice. Older unnamed pins retain their refusal path.
  // Everything below reads through this subtree's host binding, and a PICK
  // that is not `ready` did not produce one - so the providers, the rail and
  // every block would silently describe the AMBIENT host under the name this
  // header just printed. Say what happened instead.
  //
  // Gated on there being a pick at all, because without one the ambient host
  // is not a substitution for anything: it is the host this surface has always
  // reported, an `unreachable` blip on it is what the envelope's last-good
  // retention exists to survive, and swapping that for a notice would take
  // working usage away from every single-host user.
  const unavailablePick =
    hasExplicitPick &&
    scope.vanishedSelection === null &&
    !isHostScopeUsable(scope.status);
  const noFallbackHost =
    scope.vanishedSelection !== null && displayedHost === null;
  if (unavailablePick || noFallbackHost) {
    return (
      <RateLimitPopoverResizeSurface variant="content">
        {header}
        <div className="flex min-h-0 flex-1 flex-col items-stretch gap-3 overflow-y-auto p-3">
          {noFallbackHost ? null : (
            <RateLimitHostUnavailableNotice scope={scope} />
          )}
          {/* Account usage survives an unavailable host unless that host’s
              retained provider setting explicitly disables Traycer. */}
          <UnscopedTraycerUsage hostId={scope.hostId} />
        </div>
      </RateLimitPopoverResizeSurface>
    );
  }

  if (scope.vanishedSelection !== null && displayedHost !== null) {
    return (
      <UsageDisplayedHostContext.Provider value={displayedHost.hostId}>
        <RateLimitPopoverFallbackBody
          onClose={onClose}
          header={header}
          displayedHost={displayedHost}
        />
      </UsageDisplayedHostContext.Provider>
    );
  }

  return (
    <UsageDisplayedHostContext.Provider value={displayedHost?.hostId ?? null}>
      <RateLimitPopoverScopedBody
        onClose={onClose}
        profileSelection={profileSelection}
        header={header}
        displayedHost={displayedHost}
      />
    </UsageDisplayedHostContext.Provider>
  );
}

/** A stale pin's displayed fallback reads that host's checked and remembered accounts. */
function RateLimitPopoverFallbackBody(props: {
  readonly onClose: () => void;
  readonly header: ReactNode;
  readonly displayedHost: HostScopeOption;
}): ReactNode {
  const profileSelection = useRateLimitProfileSelection(
    props.displayedHost.hostId,
  );
  return (
    <RateLimitPopoverScopedBody
      onClose={props.onClose}
      profileSelection={profileSelection}
      header={props.header}
      displayedHost={props.displayedHost}
    />
  );
}

/**
 * The rail + detail body, mounted only once the surface is bound to the host
 * it names. Split from `RateLimitPopoverBody` so the provider queries below
 * are not mounted at all under an unusable scope - a hook that runs anyway and
 * has its output hidden still fires against the ambient host and caches the
 * answer under its key (`isHostScopeUsable`).
 */
function RateLimitPopoverScopedBody({
  onClose,
  profileSelection,
  header,
  displayedHost,
}: {
  readonly onClose: () => void;
  readonly profileSelection: RateLimitProfileSelection;
  readonly header: ReactNode;
  /** The host this popover is SHOWING - pinned or followed - for deep links. */
  readonly displayedHost: HostScopeOption | null;
}): ReactNode {
  const displayedHostId = displayedHost?.hostId ?? null;
  const displayProviders = useVisibleRateLimitProviders();
  // On Traycer cloud with no computer shown, provider usage has no computer
  // to read it from: the empty state offers one rather than a provider.
  const computerNeeded = useServedByCloud() && displayedHostId === null;
  // Rail order matches the app's standard provider order everywhere else.
  const providers = useMemo(
    () => sortProviderStatesByProviderOrder(displayProviders),
    [displayProviders],
  );

  const { checkingProviders, unresolved, traycerRefreshTarget } =
    useUsageRailInventory();
  const includeTraycer = traycerRefreshTarget.enabled;
  // The same persisted order the status-bar strip draws its segments in.
  const usageOrder = useArrangementValue("usageProviders");
  const railTabs = useMemo(
    () => orderRailTabs(providers, includeTraycer, usageOrder),
    [providers, includeTraycer, usageOrder],
  );
  // Which profiles the host calls `limited`, for the rail dots.
  // Passive: it reads the entries the strip and the blocks below already keep
  // fresh and can never start a fetch of its own.
  const windowedProviders = useMemo(
    () =>
      providers.filter(
        (provider): provider is MappedVisibleRateLimitProvider =>
          provider.lane !== null &&
          isWindowedRateLimitProvider(provider.providerId),
      ),
    [providers],
  );
  const { cluster } = useStatusBarRateLimitSegments({
    providers: windowedProviders,
    profileSelection,
    mode: "passive",
    editing: false,
    sample: false,
    // The panel's own per-account control is the retry here, so a segment in
    // this reading offers none of its own.
    retryHostId: null,
  });
  const limitedProviders = limitedProviderIds(cluster);
  const failedProviders = new Set(
    cluster.kind === "segments"
      ? cluster.segments
          .filter(
            (segment) =>
              segment.state === "transient" || segment.state === "degraded",
          )
          .map((segment) => segment.providerId)
      : [],
  );
  const activeTab = useRateLimitPopoverStore((state) => state.activeTab);
  const setActiveTab = useRateLimitPopoverStore((state) => state.setActiveTab);
  const { openSettings } = useSystemTabModalActions();
  const openOpenCodeModelProviders = useCallback((): void => {
    onClose();
    const focus = useProvidersFocusStore.getState();
    focus.setFocusHarnessId("opencode");
    focus.setFocusTab("modelProviders");
    carryViewedHostIntoSettingsScope(displayedHostId);
    openSettings({
      section: "providers",
      resetToGeneral: false,
      tab: null,
      draft: null,
      hostId: null,
    });
  }, [displayedHostId, onClose, openSettings]);
  // "Manage provider", beside each provider's name. Same deep link the model
  // picker and the reauth banner use, so the viewed host travels with it and
  // Providers opens on the provider whose numbers the click came from.
  const manageProvider = useCallback(
    (providerId: ProviderId): void => {
      onClose();
      const focus = useProvidersFocusStore.getState();
      focus.setFocusHarnessId(providerIdToGuiHarnessId(providerId));
      // No tab named, so Providers resolves that provider's OWN first tab.
      // `setFocusHarnessId` deliberately leaves the tab half alone (a profile
      // deep link sets both), which means a previous link's tab stays armed -
      // and this link, which names no tab, would then land on it.
      focus.clearFocusTab();
      carryViewedHostIntoSettingsScope(displayedHostId);
      openSettings({
        section: "providers",
        resetToGeneral: false,
        tab: null,
        draft: null,
        hostId: null,
      });
    },
    [displayedHostId, onClose, openSettings],
  );

  const signInProfile = (providerId: ProviderId, profileId: string): void => {
    onClose();
    const focus = useProvidersFocusStore.getState();
    focus.setProfileFocus({
      harnessId: providerIdToGuiHarnessId(providerId),
      hostId: displayedHostId,
      profileId,
      startSignIn: true,
    });
    focus.setFocusTab("usage");
    carryViewedHostIntoSettingsScope(displayedHostId);
    openSettings({
      section: "providers",
      resetToGeneral: false,
      tab: null,
      draft: null,
      hostId: null,
    });
  };

  if (railTabs.length === 0) {
    if (!computerNeeded && unresolved !== null) {
      return (
        <RateLimitPopoverResizeSurface variant="content">
          {header}
          {unresolved.isError ? (
            <RateLimitLoadError
              host={displayedHost}
              retry={unresolved.refetch}
            />
          ) : (
            <RateLimitLoading />
          )}
        </RateLimitPopoverResizeSurface>
      );
    }
    // Keep identity and recovery visible even when this host has no usage providers.
    return (
      <RateLimitPopoverResizeSurface variant="empty">
        {header}
        <div className="flex min-h-0 flex-1 flex-col items-start gap-3 overflow-y-auto p-4">
          {computerNeeded ? (
            <ComputerNeededState testId="rate-limit-computer-needed" />
          ) : (
            <RateLimitZeroState
              onClose={onClose}
              displayedHostId={displayedHostId}
            />
          )}
        </div>
      </RateLimitPopoverResizeSurface>
    );
  }

  // A credential removed (or Traycer becoming ineligible) mid-session can drop
  // the active tab from the rail; fall back to Overview rather than rendering a
  // tab that no longer exists.
  const validTabs = new Set<RateLimitPopoverTab>([
    "overview",
    ...railTabs.map(railTabProviderId),
  ]);
  const resolvedTab: RateLimitPopoverTab = validTabs.has(activeTab)
    ? activeTab
    : "overview";

  // The default target height keeps the popover stable across tabs. The resize
  // surface applies the remembered user size within fluid viewport bounds.
  // `minmax(0,1fr)` pins the row to that height, and both columns keep their
  // own `min-h-0` + `overflow-y-auto` scrolling.
  return (
    <RateLimitPopoverResizeSurface variant="content">
      {header}
      {/* The rail/detail grid, now a row of the surface's flex column rather
          than the surface itself, so the host picker can head both panes.
          `minmax(0,1fr)` still pins this row to the surface's height and both
          columns keep their own `min-h-0` + `overflow-y-auto` scrolling. */}
      <div
        data-testid="rate-limit-popover-panes"
        className="grid min-h-0 flex-1 grid-cols-[3rem_minmax(0,1fr)] grid-rows-[minmax(0,1fr)]"
      >
        <RateLimitRail
          railTabs={railTabs}
          providers={providers}
          traycerRefreshTarget={traycerRefreshTarget}
          checkingProviders={checkingProviders}
          limitedProviders={limitedProviders}
          failedProviders={failedProviders}
          activeTab={resolvedTab}
          onSelect={setActiveTab}
          onClose={onClose}
        />
        <div className="min-h-0 min-w-0 overflow-y-auto p-3">
          {resolvedTab === "overview" ? <StatusBarUsageRefreshSlot /> : null}
          {resolvedTab === "overview" ? (
            <RateLimitOverview
              railTabs={railTabs}
              providers={providers}
              profileSelection={profileSelection}
              displayedHostId={displayedHostId}
              openOpenCodeModelProviders={openOpenCodeModelProviders}
              manageProvider={manageProvider}
              signInProfile={signInProfile}
            />
          ) : (
            <RateLimitDetailPane
              tab={resolvedTab}
              providers={providers}
              profileSelection={profileSelection}
              displayedHostId={displayedHostId}
              openOpenCodeModelProviders={openOpenCodeModelProviders}
              manageProvider={manageProvider}
              signInProfile={signInProfile}
            />
          )}
        </div>
      </div>
    </RateLimitPopoverResizeSurface>
  );
}

function RateLimitPopoverHostHeader(props: {
  readonly scope: HostScope;
  readonly displayedHost: HostScopeOption | null;
  readonly onClose: () => void;
}): ReactNode {
  const { scope, displayedHost } = props;
  const settingsOverlayOpen = useSystemOverlayActive("settings");
  const settingsRouteOpen = useRouterState({
    select: (state) => isSettingsPath(state.location.pathname),
  });
  const settingsTabVisible = useTabsStore((state) => {
    const item = state.items.find(
      (candidate) => candidate.id === state.activeItemId,
    );
    return (
      item !== undefined &&
      flattenStripItemRefs(item).some((ref) => ref.kind === "settings")
    );
  });
  const settingsVisible =
    settingsOverlayOpen || settingsRouteOpen || settingsTabVisible;
  return (
    <>
      <MonitorHostPicker
        scope={scope}
        selected={displayedHost}
        onClose={props.onClose}
        testId="rate-limit-host-picker-row"
        singleHost={<RateLimitHostIdentity host={displayedHost} />}
      />
      {scope.vanishedSelection === null ? null : (
        <div
          className="m-3 flex shrink-0 flex-col gap-2 rounded-md border p-2 text-ui-xs"
          role="status"
          data-testid="rate-limit-host-stale-pin"
        >
          <p>
            {scope.vanishedSelection.name} is no longer here.
            {displayedHost === null
              ? null
              : ` You're seeing ${displayedHost.name}.`}
          </p>
          <Button
            variant="outline"
            size="sm"
            className="self-start"
            onClick={scope.vanishedSelection.forget}
          >
            Forget {scope.vanishedSelection.name}
          </Button>
        </div>
      )}
      {settingsVisible && displayedHost !== null ? (
        <RateLimitSettingsMismatch
          usageHost={displayedHost}
          onSelect={scope.setHostId}
        />
      ) : null}
    </>
  );
}

function RateLimitSettingsMismatch(props: {
  readonly usageHost: HostScopeOption;
  readonly onSelect: (hostId: string) => void;
}): ReactNode {
  const settingsHost = useHostScope().host;
  if (settingsHost === null || settingsHost.hostId === props.usageHost.hostId)
    return null;
  return (
    <div
      className="mx-3 mt-3 flex min-w-0 flex-col gap-2"
      data-testid="rate-limit-host-mismatch"
    >
      <p className="m-0 rounded-md border p-2 text-ui-xs break-words">
        Showing {props.usageHost.name}. Settings is showing {settingsHost.name}.
      </p>
      <Button
        variant="outline"
        size="sm"
        className="h-auto w-full max-w-full min-w-0 shrink justify-start text-start whitespace-normal break-words"
        onClick={() => props.onSelect(settingsHost.hostId)}
      >
        Show usage for {settingsHost.name}
      </Button>
    </div>
  );
}

/** One host: the name and its kind on one line. No status, no credit badge. */
function RateLimitHostIdentity(props: {
  readonly host: HostScopeOption | null;
}): ReactNode {
  const { host } = props;
  return (
    <div
      className="shrink-0 border-b px-3 py-2 text-ui-sm font-medium break-words"
      data-testid="rate-limit-host-identity"
    >
      {host === null ? "No host" : host.name}
      {host === null || host.kind === null ? null : (
        <span className="font-normal text-muted-foreground">
          {" · "}
          {HOST_KIND_WORDS[host.kind]}
        </span>
      )}
    </div>
  );
}

/**
 * Why this surface is showing nothing rather than showing the active host's
 * numbers under another host's name. Each branch names the remedy it has,
 * because an unreachable machine needs to return, while a connecting one
 * needs a moment. A vanished pin is disclosed above the active host's data.
 */
function RateLimitHostUnavailableNotice({
  scope,
}: {
  readonly scope: HostScope;
}): ReactNode {
  if (scope.status === "connecting") {
    return (
      <span
        className="flex items-center gap-2 text-ui-sm text-muted-foreground"
        data-testid="rate-limit-host-connecting"
      >
        <MutedAgentSpinner />
        Finding <MachineName name={scope.hostLabel} className={undefined} />…
      </span>
    );
  }
  return (
    <div
      role="status"
      className="flex max-w-[40ch] flex-col items-center gap-2 text-center"
      data-testid="rate-limit-host-unavailable"
    >
      <p className="text-ui-sm font-medium text-foreground">
        {scope.status === "vanished" ? null : "Can't reach "}
        <MachineName name={scope.hostLabel} className={undefined} />
        {scope.status === "vanished" ? " is no longer connected" : null}
      </p>
      <p className="text-ui-sm text-muted-foreground">
        {scope.status === "vanished"
          ? "It was removed or signed out, so its usage limits can't be read."
          : "Provider usage limits are read from the host itself, so they're unavailable while it's offline."}
      </p>
      {/* With no active host there is nothing to show. */}
      {scope.activeHost === null ? null : (
        <button
          type="button"
          onClick={scope.returnToActive}
          className="rounded-md px-1 py-0.5 text-ui-sm text-primary transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          data-testid="rate-limit-host-return-to-active"
        >
          Show the connected computer
        </button>
      )}
    </div>
  );
}

/**
 * The single-tab detail pane: the synthetic Traycer block, or a host-RPC
 * provider block. Split out so `RateLimitPopoverBody` picks Overview-vs-detail
 * with one ternary instead of a nested one.
 */
function RateLimitDetailPane({
  tab,
  providers,
  profileSelection,
  displayedHostId,
  openOpenCodeModelProviders,
  manageProvider,
  signInProfile,
}: {
  readonly tab: Exclude<RateLimitPopoverTab, "overview">;
  readonly providers: ReadonlyArray<VisibleRateLimitProvider>;
  readonly profileSelection: RateLimitProfileSelection;
  readonly displayedHostId: string | null;
  readonly openOpenCodeModelProviders: () => void;
  readonly manageProvider: (providerId: ProviderId) => void;
  readonly signInProfile: (providerId: ProviderId, profileId: string) => void;
}): ReactNode {
  return tab === "traycer" ? (
    <TraycerRateLimitBlock variant="popover-detail" onReady={null} />
  ) : (
    <RateLimitProviderBlock
      providerId={tab}
      usageReportingConfirmed={
        providers.find((provider) => provider.providerId === tab)
          ?.usageReportingConfirmed ?? false
      }
      authStatus={
        providers.find((provider) => provider.providerId === tab)?.authStatus ??
        "unknown"
      }
      profiles={configuredProviderProfiles(providers, tab)}
      localSignIn={
        providers.find((provider) => provider.providerId === tab)?.localSignIn
      }
      profileRecordsEnvironmentId={
        providers.find((provider) => provider.providerId === tab)
          ?.profileRecordsEnvironmentId
      }
      fetchEligibility={providerFetchEligibility(providers, tab)}
      variant="popover-detail"
      onReady={null}
      profileSelection={profileSelection}
      displayedHostId={displayedHostId}
      openOpenCodeModelProviders={openOpenCodeModelProviders}
      manageProvider={manageProvider}
      signInProfile={signInProfile}
    />
  );
}

/**
 * The left rail: an Overview tab, one tab per connected provider, then a
 * "Refresh all" and a "Status bar settings" icon pinned to the bottom - the same
 * structural shell as the composer model picker's `ProviderRail` (scrollable
 * `role="tablist"` as a `flex-1` sibling, action icons after it). The two
 * bottom icons are deliberately siblings of the tablist, not tabs inside it, so
 * only real tab elements live under `role="tablist"` for correct screen-reader
 * nav.
 */
function RateLimitRail({
  railTabs,
  providers,
  traycerRefreshTarget,
  checkingProviders,
  limitedProviders,
  failedProviders,
  activeTab,
  onSelect,
  onClose,
}: {
  readonly railTabs: ReadonlyArray<RailTabDescriptor>;
  readonly providers: ReadonlyArray<VisibleRateLimitProvider>;
  readonly traycerRefreshTarget: TraycerRefreshTarget;
  readonly checkingProviders: ReadonlySet<ProviderId>;
  /** Providers with a limited profile, which get a destructive dot. */
  readonly limitedProviders: ReadonlySet<RateLimitProviderId>;
  readonly failedProviders: ReadonlySet<RateLimitProviderId>;
  readonly activeTab: RateLimitPopoverTab;
  readonly onSelect: (tab: RateLimitPopoverTab) => void;
  readonly onClose: () => void;
}): ReactNode {
  const { openSettings } = useSystemTabModalActions();
  const mobile = useIsMobileViewport();
  const { fetchingProviders, refreshAll } = useRateLimitRefreshAll(
    providers,
    traycerRefreshTarget,
  );
  // The rail gear is about THIS SURFACE, not about the providers on it: every
  // control over what the popover and the footer strip show - which limits,
  // bars, timers, placement - lives in Layout's Status bar group. Per-provider
  // administration is one "Manage provider" link away, beside each name.
  //
  // `openSettings` carries a section and nothing finer, so the group anchor
  // travels the way a settings SEARCH RESULT's does: armed in the reveal store
  // first, then consumed by the watcher mounted beside the panel outlet once
  // the Layout panel is on screen. Arming before navigating costs nothing (the
  // watcher polls until its deadline) and removes any question of ordering.
  const openStatusBarSettings = (): void => {
    onClose();
    useSettingsSearchStore
      .getState()
      .requestReveal("layout", LAYOUT.definitions.statusBar.anchor);
    openSettings({
      section: "layout",
      resetToGeneral: false,
      tab: null,
      draft: null,
      hostId: null,
    });
  };
  return (
    <div className="flex min-h-0 flex-col items-center border-r bg-foreground/3 p-1.5">
      <div
        role="tablist"
        aria-label="Usage limit providers"
        aria-orientation="vertical"
        className="flex min-h-0 flex-1 flex-col items-center gap-1.5 overflow-y-auto"
      >
        <RailTab
          label="Overview"
          selected={activeTab === "overview"}
          onSelect={() => onSelect("overview")}
          limited={false}
          failed={false}
          busy={false}
          icon={<Gauge className="size-4" />}
        />
        <div aria-hidden className="my-0.5 h-px w-5 bg-border" />
        {railTabs.map((tab) => {
          const providerId = railTabProviderId(tab);
          const harnessId = providerIdToGuiHarnessId(providerId);
          const busy =
            checkingProviders.has(providerId) ||
            fetchingProviders.has(providerId);
          return (
            <RailTab
              key={providerId}
              label={providerDisplayName(providerId)}
              selected={activeTab === providerId}
              onSelect={() => onSelect(providerId)}
              limited={
                isRateLimitCapableProvider(providerId) &&
                limitedProviders.has(providerId)
              }
              failed={
                !mobile &&
                isRateLimitCapableProvider(providerId) &&
                failedProviders.has(providerId)
              }
              busy={busy}
              icon={
                busy ? (
                  <PendingHarnessIcon harnessId={harnessId} />
                ) : (
                  <HarnessIcon harnessId={harnessId} />
                )
              }
            />
          );
        })}
      </div>
      {refreshAll === null ? null : (
        <RefreshIconButton
          desktopCircularSpinner
          onRefresh={refreshAll}
          label="Refresh all providers"
          refreshing={fetchingProviders.size > 0}
          className="mt-1"
        />
      )}
      <TooltipWrapper
        label="Status bar settings"
        side="top"
        sideOffset={undefined}
        align={undefined}
      >
        <button
          type="button"
          aria-label="Status bar settings"
          onClick={openStatusBarSettings}
          className="mt-1 flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Settings className="size-4" />
        </button>
      </TooltipWrapper>
    </div>
  );
}

function RailTab({
  label,
  selected,
  onSelect,
  limited,
  failed,
  busy,
  icon,
}: {
  readonly label: string;
  readonly selected: boolean;
  readonly onSelect: () => void;
  /** The provider has a profile at its limit: a small destructive dot. */
  readonly limited: boolean;
  readonly failed: boolean;
  readonly busy: boolean;
  readonly icon: ReactNode;
}): ReactNode {
  return (
    <TooltipWrapper label={label} side="right" sideOffset={6} align={undefined}>
      <button
        type="button"
        role="tab"
        aria-selected={selected}
        aria-busy={busy}
        aria-label={`${label}${limited ? ", limit reached" : ""}${failed ? ", usage couldn’t load" : ""}`}
        onClick={onSelect}
        // The same active recipe as the model picker's `ProviderRail`. A plain
        // `bg-accent` fill vanished here: the rail is itself washed
        // `bg-foreground/3`, and every dark preset's accent is that same small
        // lift of the card, so the selected tab painted at 1:1 with the rail.
        // Overview still read as selected only because its mono icon brightens
        // to `text-foreground`; a brand `HarnessIcon` ignores text colour, so a
        // provider tab had no visible cue at all.
        className={cn(
          "relative flex size-8 shrink-0 items-center justify-center rounded-lg outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
          selected
            ? "bg-primary/10 text-foreground shadow-sm ring-1 ring-primary/25 hover:bg-primary/15"
            : "text-muted-foreground hover:bg-foreground/5 hover:text-foreground",
        )}
      >
        {icon}
        {failed && !limited ? (
          <span
            aria-hidden
            data-testid="rate-limit-rail-failed-dot"
            className="absolute top-1 right-1 size-1.5 rounded-full border border-warning-foreground bg-warning-foreground"
          />
        ) : null}
        {limited ? (
          <span
            aria-hidden
            data-testid="rate-limit-rail-limited-dot"
            className="absolute top-1 right-1 size-1.5 rounded-full bg-destructive"
          />
        ) : null}
      </button>
    </TooltipWrapper>
  );
}

/**
 * The Overview tab: every rail entry's *condensed* block
 * (`variant="popover-overview"`), in rail order, each separated by a divider.
 * For host-RPC providers that's their 5h/Weekly windows plus credit/balance
 * figures; for the Traycer entry it's the tier badge + credit/rate-limit
 * breakdown. Per-model breakdowns, spend controls, badges, plan labels, and the
 * Traycer account picker are single-provider-tab detail, not shown here. The
 * "Refresh all" and settings controls live on the rail (shared across every
 * tab), so this pane is pure content - no header row, and dividers only
 * *between* consecutive blocks. Not capped at 3 (unlike the header glyph) -
 * it's a scroll, not a summary.
 *
 * Every provider row is shown even before its first reading. The synthetic
 * subscription block still reports its own readiness while it loads.
 */
function RateLimitOverview({
  railTabs,
  providers,
  profileSelection,
  displayedHostId,
  openOpenCodeModelProviders,
  manageProvider,
  signInProfile,
}: {
  readonly railTabs: ReadonlyArray<RailTabDescriptor>;
  readonly providers: ReadonlyArray<VisibleRateLimitProvider>;
  readonly profileSelection: RateLimitProfileSelection;
  readonly displayedHostId: string | null;
  readonly openOpenCodeModelProviders: () => void;
  readonly manageProvider: (providerId: ProviderId) => void;
  readonly signInProfile: (providerId: ProviderId, profileId: string) => void;
}): ReactNode {
  const [readyKeys, setReadyKeys] = useState<ReadonlySet<string>>(new Set());
  const markReady = useCallback((key: string) => {
    setReadyKeys((prev) => {
      if (prev.has(key)) return prev;
      const next = new Set(prev);
      next.add(key);
      return next;
    });
  }, []);

  const anyReady = readyKeys.size > 0;
  const readyOrder = railTabs
    .filter((tab) => readyKeys.has(railTabProviderId(tab)))
    .map(railTabProviderId);

  return (
    <div className="flex min-h-full flex-col gap-4">
      {!anyReady ? <RateLimitLoading /> : null}
      {railTabs.map((tab) => {
        const key = railTabProviderId(tab);
        const isReady = readyKeys.has(key);
        const showDivider = isReady && readyOrder.indexOf(key) > 0;
        const onReady = () => markReady(key);
        return (
          <div
            key={key}
            className={cn("flex flex-col gap-4", !isReady && "hidden")}
          >
            {showDivider ? (
              <div aria-hidden className="h-px bg-border/70" />
            ) : null}
            {tab.kind === "traycer" ? (
              <TraycerRateLimitBlock
                variant="popover-overview"
                onReady={onReady}
              />
            ) : (
              <RateLimitProviderBlock
                providerId={tab.providerId}
                usageReportingConfirmed={
                  providers.find(
                    (provider) => provider.providerId === tab.providerId,
                  )?.usageReportingConfirmed ?? false
                }
                authStatus={
                  providers.find(
                    (provider) => provider.providerId === tab.providerId,
                  )?.authStatus ?? "unknown"
                }
                profiles={configuredProviderProfiles(providers, tab.providerId)}
                localSignIn={
                  providers.find(
                    (provider) => provider.providerId === tab.providerId,
                  )?.localSignIn
                }
                profileRecordsEnvironmentId={
                  providers.find(
                    (provider) => provider.providerId === tab.providerId,
                  )?.profileRecordsEnvironmentId
                }
                fetchEligibility={providerFetchEligibility(
                  providers,
                  tab.providerId,
                )}
                variant="popover-overview"
                onReady={onReady}
                profileSelection={profileSelection}
                displayedHostId={displayedHostId}
                openOpenCodeModelProviders={openOpenCodeModelProviders}
                manageProvider={manageProvider}
                signInProfile={signInProfile}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}

/** Shared by the first provider-list read and Overview before any block is ready. */
function RateLimitLoading(): ReactNode {
  return (
    <div
      role="status"
      className="flex flex-1 items-center justify-center gap-2 py-10 text-ui-sm text-muted-foreground"
    >
      <MutedAgentSpinner />
      Fetching usage limits
    </div>
  );
}

function RateLimitLoadError({
  host,
  retry,
}: {
  readonly host: HostScopeOption | null;
  readonly retry: () => Promise<unknown>;
}): ReactNode {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-start gap-3 overflow-y-auto p-4">
      <p role="alert" className="text-ui-sm text-muted-foreground">
        {host === null
          ? "Couldn’t load usage."
          : `Couldn’t load usage for ${host.name}.`}
      </p>
      <Button variant="secondary" size="sm" onClick={() => void retry()}>
        Try again
      </Button>
    </div>
  );
}

interface TraycerRefreshTarget {
  readonly enabled: boolean;
  readonly rateLimitAccountContexts: ReadonlyArray<AccountContext>;
  readonly isFetching: boolean;
  readonly refetch: () => Promise<unknown>;
}

function useTraycerRateLimitUsageState(
  accountContexts: ReadonlyArray<AccountContext>,
): {
  readonly isFetching: boolean;
  readonly updatedAtByAccount: ReadonlyMap<string, number>;
} {
  const client = useHostClient();
  const queries = useHostQueries<HostRpcRegistry, "host.getRateLimitUsage">({
    client,
    requests: accountContexts.map((accountContext) => ({
      method: "host.getRateLimitUsage",
      params: { accountContext, profileId: null },
    })),
    cacheKeyIdentity: undefined,
    // Observe the exact shared query states without initiating a second fetch;
    // each rendered RateLimitView remains the enabled owner of its account pull.
    options: { enabled: false },
  });
  return {
    isFetching: queries.some((query) => query.isFetching),
    updatedAtByAccount: new Map(
      accountContexts.map((accountContext, index) => [
        accountContextValue(accountContext),
        queries[index]?.dataUpdatedAt ?? 0,
      ]),
    ),
  };
}

/**
 * The rail's icon-only "Refresh all": ephemeralProcess providers
 * refresh with one forced fetch per profile, all sent at once - how many of
 * those probes run together is the host's call - while httpFetch providers
 * refresh alongside via a direct query invalidation.
 * The synthetic Traycer entry refreshes here too: it refetches the AuthService
 * subscription query, and rate-limit based plans additionally invalidate the
 * unscoped aperture `host.getRateLimitUsage` query that backs the live artifact
 * bar.
 * The same query keys drive the provider indicators and the shared button.
 */
function useRateLimitRefreshAll(
  providers: ReadonlyArray<VisibleRateLimitProvider>,
  traycerRefreshTarget: TraycerRefreshTarget,
) {
  const queryClient = useQueryClient();
  const hostId = useAddressableHostId();
  const client = useHostClient();
  // This popover may be showing a host other than the app-wide one. The fetch
  // scope is derived from the same context binding as `hostId` and `client`
  // above, so all three name one host.
  const fetchScope = useProviderRateLimitFetchScope();
  const traycerRateLimitUsageState = useTraycerRateLimitUsageState(
    traycerRefreshTarget.rateLimitAccountContexts,
  );
  const httpFetchProviders = providers.filter(
    (provider): provider is MappedVisibleRateLimitProvider =>
      provider.lane === "httpFetch",
  );
  const httpFetchRequests = httpFetchProviders.flatMap((provider) =>
    refreshTargetsForProvider(provider).map((profileId) => ({
      providerId: provider.providerId,
      profileId,
    })),
  );
  const ephemeralProcessRequests = providers
    .filter(
      (provider): provider is MappedVisibleRateLimitProvider =>
        provider.lane === "ephemeralProcess",
    )
    .flatMap((provider) =>
      refreshTargetsForProvider(provider).map((profileId) => ({
        providerId: provider.providerId,
        accountContext: DEFAULT_ACCOUNT_CONTEXT,
        profileId,
      })),
    );
  // Every httpFetch provider resolves to the exact same lane options (the
  // `isHttpFetch` branch in `providerRateLimitQueryOptions` doesn't vary by
  // provider id) - reusing the first one's is safe without the "verify every
  // request shares one lane" check a mixed-lane batch would need. Passing this through (rather than `null`) matters:
  // `RateLimitProviderBlock`'s own query for these same providers sets
  // `retry: false`, and TanStack keys retry/staleTime/refetchOnMount per query
  // key - an unset `options` here would silently inherit the global
  // QueryClient's defaults (one retry) for this same key instead.
  const httpFetchOptions =
    httpFetchProviders.length === 0
      ? null
      : providerRateLimitQueryOptions(
          httpFetchProviders[0].providerId,
          null,
          true,
        ).options;
  const httpFetchQueries = useHostQueriesWithResponseMap<
    HostRpcRegistry,
    "host.getRateLimitUsage",
    ProviderRateLimitEnvelope
  >({
    client,
    cacheKeyIdentity: undefined,
    requests: httpFetchRequests.map((target) => {
      const { method, params } = providerRateLimitQueryOptions(
        target.providerId,
        target.profileId,
        true,
      );
      return { method, params };
    }),
    options: httpFetchOptions,
    mapResponse: mapResponseToProviderRateLimitEnvelope,
  });
  // The ephemeral half of "Refresh all" watches the targets this button
  // actually fetches, not the whole lane, so a background read of a provider
  // this popover isn't showing cannot disable it. Passive observers: the lane's
  // options never let an observer fetch (`providerRateLimitQueryOptions`), and
  // they still see a fetch the fetch function runs on their key.
  const ephemeralProcessOptions =
    ephemeralProcessRequests.length === 0
      ? null
      : providerRateLimitQueryOptions(
          ephemeralProcessRequests[0].providerId,
          null,
          true,
        ).options;
  const ephemeralProcessQueries = useHostQueriesWithResponseMap<
    HostRpcRegistry,
    "host.getRateLimitUsage",
    ProviderRateLimitEnvelope
  >({
    client,
    cacheKeyIdentity: undefined,
    requests: ephemeralProcessRequests.map((target) => {
      const { method, params } = providerRateLimitQueryOptions(
        target.providerId,
        target.profileId,
        true,
      );
      return { method, params };
    }),
    options: ephemeralProcessOptions,
    mapResponse: mapResponseToProviderRateLimitEnvelope,
  });
  // Both the rail and Refresh all follow these same host-scoped queries.
  // A provider stays busy until its last fetching profile settles.
  const fetchingProviders = new Set<ProviderId>();
  httpFetchQueries.forEach((query, index) => {
    if (query.isFetching)
      fetchingProviders.add(httpFetchRequests[index].providerId);
  });
  ephemeralProcessQueries.forEach((query, index) => {
    if (query.isFetching)
      fetchingProviders.add(ephemeralProcessRequests[index].providerId);
  });
  if (
    traycerRefreshTarget.enabled &&
    (traycerRefreshTarget.isFetching || traycerRateLimitUsageState.isFetching)
  ) {
    fetchingProviders.add("traycer");
  }
  const hasRefreshTarget =
    httpFetchRequests.length > 0 ||
    ephemeralProcessRequests.length > 0 ||
    traycerRefreshTarget.enabled;

  // Fire-and-forget, not awaited: httpFetch providers refresh via a direct
  // invalidation, each ephemeralProcess profile gets its own forced fetch, and
  // Traycer refetches its subscription/usage queries. Once the provider reads
  // settle, the list is refetched once for the cards' Updated times. Returns
  // an already-resolved promise so `RefreshIconButton` gets its
  // `() => Promise<void>` contract without gating the spinner on the fetches
  // themselves - the query states above own that.
  const refreshAll = (): Promise<void> => {
    const reads = [
      ...httpFetchRequests.map(({ providerId, profileId }) =>
        queryClient.invalidateQueries({
          queryKey: queryKeys.hostMethod<
            HostRpcRegistry,
            "host.getRateLimitUsage"
          >(hostId, "host.getRateLimitUsage", {
            accountContext: DEFAULT_ACCOUNT_CONTEXT,
            providerId,
            profileId,
          }),
        }),
      ),
      ...ephemeralProcessRequests.map((target) =>
        fetchProviderRateLimits(fetchScope, target, { force: true }),
      ),
    ];
    void refetchProvidersListAfterRefresh(fetchScope, reads);
    if (traycerRefreshTarget.enabled) {
      void traycerRefreshTarget.refetch();
      traycerRefreshTarget.rateLimitAccountContexts.forEach(
        (accountContext) => {
          void queryClient.invalidateQueries({
            queryKey: queryKeys.hostTraycerRateLimitUsage(
              hostId,
              accountContext,
            ),
            exact: true,
          });
        },
      );
    }
    return Promise.resolve();
  };

  return {
    fetchingProviders,
    refreshAll: hasRefreshTarget ? refreshAll : null,
  };
}

/**
 * The two popover surfaces a provider's block renders on: the single-provider
 * tab (full detail) and the Overview tab (condensed). Both draw windows the
 * same way; they differ only in how much detail is shown.
 */
type PopoverBlockVariant = "popover-detail" | "popover-overview";

/** Keeps adapter-reported providers visible even without a client fetch arm. */
function RateLimitProviderBlock(props: {
  readonly providerId: ProviderId;
  readonly usageReportingConfirmed: boolean;
  readonly authStatus: ProviderAuthStatus;
  readonly localSignIn: VisibleRateLimitProvider["localSignIn"];
  readonly profileRecordsEnvironmentId: string | undefined;
  readonly profiles: ReadonlyArray<ProviderProfile>;
  readonly fetchEligibility: RateLimitFetchEligibility;
  readonly variant: PopoverBlockVariant;
  readonly onReady: (() => void) | null;
  readonly profileSelection: RateLimitProfileSelection;
  readonly displayedHostId: string | null;
  readonly openOpenCodeModelProviders: () => void;
  readonly manageProvider: (providerId: ProviderId) => void;
  readonly signInProfile: (providerId: ProviderId, profileId: string) => void;
}): ReactNode {
  const { providerId } = props;
  return (
    <div className="contents" data-usage-provider-id={providerId}>
      {props.usageReportingConfirmed ? null : (
        <p className="text-ui-xs text-muted-foreground">
          Usage reporting unconfirmed.
        </p>
      )}
      {props.localSignIn !== undefined &&
      props.profiles.length === 0 &&
      !props.fetchEligibility.ambient ? (
        <EmptyUsageProviderBlock {...props} />
      ) : (
        <>
          {isRateLimitCapableProvider(providerId) ? (
            <MappedRateLimitProviderBlock {...props} providerId={providerId} />
          ) : (
            <UnmappedRateLimitProviderBlock {...props} />
          )}
          {props.localSignIn?.needsSignIn === true ? (
            <UsageLocalSignInPrompt
              signIn={() => props.signInProfile(providerId, "ambient")}
            />
          ) : null}
        </>
      )}
    </div>
  );
}

function EmptyUsageProviderBlock(props: {
  readonly providerId: ProviderId;
  readonly localSignIn: VisibleRateLimitProvider["localSignIn"];
  readonly onReady: (() => void) | null;
  readonly manageProvider: (providerId: ProviderId) => void;
  readonly signInProfile: (providerId: ProviderId, profileId: string) => void;
}): ReactNode {
  const { onReady, providerId } = props;
  useEffect(() => {
    onReady?.();
  }, [onReady]);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-1.5">
        <HarnessIcon harnessId={providerIdToGuiHarnessId(providerId)} />
        <span className="text-ui-sm font-medium">
          {providerDisplayName(providerId)}
        </span>
        <ManageProviderLink
          providerId={providerId}
          onManage={props.manageProvider}
        />
      </div>
      {props.localSignIn?.needsSignIn === true ? (
        <UsageLocalSignInPrompt
          signIn={() => props.signInProfile(providerId, "ambient")}
        />
      ) : (
        <NotReportingUsageMessage />
      )}
    </div>
  );
}

function UsageLocalSignInPrompt({
  signIn,
}: {
  readonly signIn: () => void;
}): ReactNode {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="text-ui-xs text-muted-foreground">
        Not signed in on this computer
      </p>
      <Button type="button" variant="outline" size="sm" onClick={signIn}>
        Sign in
      </Button>
    </div>
  );
}

/** No fetch arm yet: keep the adapter's provider and every account visible. */
function UnmappedRateLimitProviderBlock(props: {
  readonly providerId: ProviderId;
  readonly profiles: ReadonlyArray<ProviderProfile>;
  readonly onReady: (() => void) | null;
  readonly manageProvider: (providerId: ProviderId) => void;
}): ReactNode {
  const { onReady } = props;
  useEffect(() => {
    onReady?.();
  }, [onReady]);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-1.5">
        <HarnessIcon harnessId={providerIdToGuiHarnessId(props.providerId)} />
        <span className="text-ui-sm font-medium">
          {providerDisplayName(props.providerId)}
        </span>
        <ManageProviderLink
          providerId={props.providerId}
          onManage={props.manageProvider}
        />
      </div>
      {props.profiles.length === 0 ? (
        <NotReportingUsageMessage />
      ) : (
        props.profiles.map((profile) => (
          <div
            key={profile.profileId}
            className="flex flex-col gap-2 rounded-lg border border-border/60 bg-background/40 p-2"
            {...profileInventoryAttributes(profile)}
            data-testid={`rate-limit-profile-card-${props.providerId}-${rateLimitProfileId(profile) ?? ""}`}
          >
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <span className="text-ui-sm font-medium">
                {profileDisplayLabel(profile)}
              </span>
              <ProfileOtherNameChips otherNames={profileOtherNames(profile)} />
            </div>
            <p className="text-ui-xs text-muted-foreground">
              {profileInventoryNotice(profile) ??
                profileAuthStatusText(profile)}
            </p>
            <UsageLocalSignInLine profile={profile} />
            <NotReportingUsageMessage />
          </div>
        ))
      )}
    </div>
  );
}

function NotReportingUsageMessage(): ReactNode {
  return (
    <p className="text-ui-xs text-muted-foreground">Not reporting usage yet.</p>
  );
}

function MappedRateLimitProviderBlock({
  providerId,
  authStatus,
  profiles,
  profileRecordsEnvironmentId,
  fetchEligibility,
  variant,
  onReady,
  profileSelection,
  displayedHostId,
  openOpenCodeModelProviders,
  manageProvider,
  signInProfile,
}: {
  readonly providerId: RateLimitProviderId;
  readonly authStatus: ProviderAuthStatus;
  readonly profileRecordsEnvironmentId: string | undefined;
  readonly profiles: ReadonlyArray<ProviderProfile>;
  readonly fetchEligibility: RateLimitFetchEligibility;
  readonly variant: PopoverBlockVariant;
  readonly onReady: (() => void) | null;
  readonly profileSelection: RateLimitProfileSelection;
  readonly displayedHostId: string | null;
  readonly openOpenCodeModelProviders: () => void;
  readonly manageProvider: (providerId: ProviderId) => void;
  readonly signInProfile: (providerId: ProviderId, profileId: string) => void;
}): ReactNode {
  if (profiles.length > 0) {
    return (
      <ProfileRateLimitProviderBlock
        providerId={providerId}
        profiles={profiles}
        profileRecordsEnvironmentId={profileRecordsEnvironmentId}
        fetchEligibility={fetchEligibility}
        variant={variant}
        onReady={onReady}
        profileSelection={profileSelection}
        displayedHostId={displayedHostId}
        openOpenCodeModelProviders={openOpenCodeModelProviders}
        manageProvider={manageProvider}
        signInProfile={signInProfile}
      />
    );
  }

  return (
    <SingleProfileRateLimitProviderBlock
      providerId={providerId}
      authStatus={authStatus}
      fetchEligible={fetchEligibility.ambient}
      variant={variant}
      onReady={onReady}
      openOpenCodeModelProviders={openOpenCodeModelProviders}
      manageProvider={manageProvider}
      onSignIn={() => signInProfile(providerId, "ambient")}
    />
  );
}

function SingleProfileRateLimitProviderBlock({
  providerId,
  onSignIn,
  authStatus,
  fetchEligible,
  variant,
  onReady,
  openOpenCodeModelProviders,
  manageProvider,
}: {
  readonly providerId: RateLimitProviderId;
  readonly onSignIn: () => void;
  readonly authStatus: ProviderAuthStatus;
  readonly fetchEligible: boolean;
  readonly variant: PopoverBlockVariant;
  readonly onReady: (() => void) | null;
  readonly openOpenCodeModelProviders: () => void;
  readonly manageProvider: (providerId: ProviderId) => void;
}): ReactNode {
  const query = useHostProviderRateLimitsQuery(providerId, null, fetchEligible);
  const cardRef = useRevealedProfileCard(providerId, null, NO_PROFILES);
  // Single source of truth for this provider's refresh action + spinner state
  // (fresh-on-open, and a forced fetch for the ephemeral lane), shared verbatim
  // with the Settings card so they can't drift apart.
  const { refresh, isRefreshing } = useProviderRateLimitRefresh({
    providerId,
    profileId: null,
    usageUpdatedAt: null,
    hasCachedValue: query.data !== undefined && query.data.lastGood !== null,
    fetchEligible,
    isFetching: query.isFetching,
    refetch: query.refetch,
  });
  const retryPending = useRef(false);
  const retryUsage = (): void => {
    if (retryPending.current || isRefreshing) return;
    retryPending.current = true;
    void refresh().then(
      () => {
        retryPending.current = false;
      },
      () => {
        retryPending.current = false;
      },
    );
  };
  const queryState: ProviderRateLimitQueryState = {
    isPending: query.isPending,
    isFetching: query.isFetching,
    isError: query.isError,
    envelope: query.data,
  };
  const state = resolvePopoverProviderRateLimitState(queryState);
  const signedOutWithoutUsage = isSignedOutWithoutCachedUsage(
    authStatus === "unauthenticated",
    query.data,
  );
  const updatedAt =
    state.kind === "ready"
      ? (query.data?.lastGoodAt ?? query.dataUpdatedAt)
      : query.dataUpdatedAt;
  useEffect(() => {
    // A reading may never arrive. Overview still shows the inventory row.
    if (onReady !== null) {
      onReady();
    }
  }, [onReady]);

  // Chip next to the name, single-provider tab only (Overview stays
  // condensed - same scoping the plan/tier line used before it moved into
  // this header). `null` for a provider that doesn't report a plan/tier
  // (`resolveProviderPlanLabel`), so no chip renders for e.g. OpenRouter.
  const planLabel = resolveSingleProfilePlanLabel(variant, state);

  return (
    // Ambient (profile-less) providers - grok, openrouter, kilocode - reuse the
    // exact per-profile card container `RateLimitProviderProfileRow` gives
    // codex/claude, so every provider's usage sits inside the same card in both
    // popover tabs (the header+body flat block otherwise floated loose against
    // the sibling cards - the design-language gap the user flagged). Overview
    // keeps its between-provider dividers; this cards each block's own content.
    <div
      ref={cardRef}
      className="flex flex-col gap-2 rounded-lg border border-border/60 bg-background/40 p-2"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {/* Overview stacks every provider's block in one scrollable list with
              no rail-tab context alongside it, so the name alone doesn't say
              which provider this is; the single-provider detail tab already has
              that context from its selected rail icon. */}
          {variant === "popover-overview" ? (
            <HarnessIcon harnessId={providerIdToGuiHarnessId(providerId)} />
          ) : null}
          <span className="text-ui-sm font-medium text-foreground">
            {providerDisplayName(providerId)}
          </span>
          {planLabel !== null ? (
            <Badge variant="secondary" wrap>
              {planLabel}
            </Badge>
          ) : null}
          <ManageProviderLink
            providerId={providerId}
            onManage={manageProvider}
          />
        </div>
        <div className="flex items-center gap-1.5">
          <UsageLimitUpdatedLabel
            ready={state.kind === "ready"}
            updatedAt={updatedAt}
            refreshing={query.isFetching}
            degraded={state.kind === "ready" && state.degraded}
            degradedReason={
              state.kind === "ready" ? state.degradedReason : null
            }
          />
          {/* Overview has its own "Refresh all" on the rail (item 2 feedback:
              a per-provider icon there was redundant); only the single-provider
              detail tab keeps this one. */}
          {variant === "popover-detail" && fetchEligible ? (
            <RefreshIconButton
              desktopCircularSpinner
              onRefresh={refresh}
              label={`Refresh ${providerDisplayName(providerId)}`}
              // `isRefreshing` (from useProviderRateLimitRefresh) is THIS
              // target's own `isFetching`, so the button stays live while an
              // unrelated provider's read runs.
              refreshing={isRefreshing}
            />
          ) : null}
        </div>
      </div>
      <RateLimitProviderProfileUsageMessage
        profile={null}
        isFetching={query.isFetching}
        disabledWithoutUsage={false}
        signedOutWithoutUsage={signedOutWithoutUsage}
        state={state}
        variant={variant}
        profileId={null}
        openOpenCodeModelProviders={openOpenCodeModelProviders}
        onSignIn={onSignIn}
        onRetry={fetchEligible ? retryUsage : null}
      />
    </div>
  );
}

function ProfileRateLimitProviderBlock({
  providerId,
  profiles,
  profileRecordsEnvironmentId,
  fetchEligibility,
  variant,
  onReady,
  profileSelection,
  displayedHostId,
  openOpenCodeModelProviders,
  manageProvider,
  signInProfile,
}: {
  readonly providerId: RateLimitProviderId;
  readonly profileRecordsEnvironmentId: string | undefined;
  readonly profiles: ReadonlyArray<ProviderProfile>;
  readonly fetchEligibility: RateLimitFetchEligibility;
  readonly variant: PopoverBlockVariant;
  readonly onReady: (() => void) | null;
  readonly profileSelection: RateLimitProfileSelection;
  /** The host whose `Show in status bar` entries the cards read and write. */
  readonly displayedHostId: string | null;
  readonly openOpenCodeModelProviders: () => void;
  readonly manageProvider: (providerId: ProviderId) => void;
  readonly signInProfile: (providerId: ProviderId, profileId: string) => void;
}): ReactNode {
  const queryClient = useQueryClient();
  // Same reason as `useRateLimitRefreshAll`'s: this provider's own refresh
  // must reach the host whose numbers it is redrawing, not the app-wide one.
  const fetchScope = useProviderRateLimitFetchScope();
  const hostId = useAddressableHostId();
  const client = useHostClient();
  const setProfileEnabled = useAccountProfileSetEnabledForClient(
    client,
    providerId,
    { profiles, environmentId: profileRecordsEnvironmentId },
  );
  const profileEnablementPending = useProviderProfileEnablementPending(
    client,
    providerId,
  );
  const profileEnablementAvailable = profiles.some(
    (profile) => profile.kind === "managed",
  );
  // The accounts the strip is drawing for this provider right now - what was
  // checked, or the one account it falls back to - and the checks themselves.
  // The two differ exactly when nothing is checked: the fallback card is
  // highlighted as "on the strip" while its eye stays off, since nothing
  // was asked for and flipping the eye is how to ask.
  //
  // Neither means anything while the reading is hidden: there is no segment
  // for the highlight to point at and none for the eye to govern, so both go
  // until it returns. Wherever it lives - the status bar, the tab strip or the
  // phone header - it draws through the same selector, so the checks apply to
  // every placement. The checks stay in the store meanwhile.
  const readingShown = useRegionShown("usageLimits");
  const shownProfileIds = readingShown
    ? resolveStatusBarProfileIds(profileSelection, providerId, profiles)
    : NO_PROFILE_IDS;
  const checkedProfileIds = profileSelection.shownProfiles[providerId] ?? [];
  // A provider hidden from the strip has no segment for the eye to govern;
  // the eye goes with it rather than toggling a preference nothing shows.
  const hiddenProviders = useArrangementValue("hiddenProviders");
  const providerHiddenFromStrip = hiddenProviders.includes(providerId);
  // The host the eye writes for, or `null` when there is no eye to draw.
  const eyeHostId =
    readingShown && !providerHiddenFromStrip ? displayedHostId : null;
  const setArrangement = useLayoutStore((state) => state.setArrangement);
  const targets = profiles.map((profile) => ({
    profile,
    profileId: rateLimitProfileId(profile),
    fetchEligible: isRateLimitProfileFetchEligible(fetchEligibility, profile),
  }));
  const refreshEligibleTargets = targets.filter(
    (target) => target.fetchEligible,
  );
  const passiveTargets = targets.filter((target) => !target.fetchEligible);
  const foldedLocalSignIn = targets.find(
    ({ profile }) =>
      profile.kind === "managed" && profile.terminalOnThisComputer === true,
  );
  const fetchEligibleQueries = useHostQueriesWithResponseMap<
    HostRpcRegistry,
    "host.getRateLimitUsage",
    ProviderRateLimitEnvelope
  >({
    client,
    requests: refreshEligibleTargets.map((target) => {
      const { method, params } = providerRateLimitQueryOptions(
        providerId,
        target.profileId,
        true,
      );
      return { method, params };
    }),
    cacheKeyIdentity: undefined,
    options: providerRateLimitQueryOptions(providerId, null, true).options,
    mapResponse: mapResponseToProviderRateLimitEnvelope,
  });
  const passiveQueries = useHostQueriesWithResponseMap<
    HostRpcRegistry,
    "host.getRateLimitUsage",
    ProviderRateLimitEnvelope
  >({
    client,
    requests: [
      ...passiveTargets.map((target) => target.profileId),
      ...(foldedLocalSignIn === undefined ? [] : [null]),
    ].map((profileId) => {
      const { method, params } = providerRateLimitQueryOptions(
        providerId,
        profileId,
        false,
      );
      return { method, params };
    }),
    cacheKeyIdentity: undefined,
    options: providerRateLimitQueryOptions(providerId, null, false).options,
    mapResponse: mapResponseToProviderRateLimitEnvelope,
  });
  const queries = targets.map((target) => {
    const index = target.fetchEligible
      ? refreshEligibleTargets.indexOf(target)
      : passiveTargets.indexOf(target);
    return target.fetchEligible
      ? fetchEligibleQueries[index]
      : passiveQueries[index];
  });
  const lane = rateLimitFetchLane(providerId);
  // This provider's OWN keys: the button both disables and no-ops on this
  // value, so it must never read another provider's work.
  const isRefreshing = fetchEligibleQueries.some((query) => query.isFetching);

  const refresh = (): Promise<void> => {
    const reads = refreshEligibleTargets.map((target) =>
      lane === "ephemeralProcess"
        ? fetchProviderRateLimits(
            fetchScope,
            {
              providerId,
              accountContext: DEFAULT_ACCOUNT_CONTEXT,
              profileId: target.profileId,
            },
            { force: true },
          )
        : queryClient.invalidateQueries({
            queryKey: queryKeys.hostMethod<
              HostRpcRegistry,
              "host.getRateLimitUsage"
            >(hostId, "host.getRateLimitUsage", {
              accountContext: DEFAULT_ACCOUNT_CONTEXT,
              providerId,
              profileId: target.profileId,
            }),
            exact: true,
          }),
    );
    void refetchProvidersListAfterRefresh(fetchScope, reads);
    return Promise.resolve();
  };

  useEffect(() => {
    if (onReady !== null) onReady();
  }, [onReady]);

  return (
    <div className="flex flex-col gap-2">
      <ProviderGroupHeader
        providerId={providerId}
        variant={variant}
        refresh={refresh}
        isRefreshing={isRefreshing}
        refreshEligible={refreshEligibleTargets.length > 0}
        manageProvider={manageProvider}
      />
      <div className="flex flex-col gap-2">
        {targets.map((target, index) => {
          return (
            <RateLimitProviderProfileRow
              key={target.profile.profileId}
              providerId={providerId}
              onSignIn={() =>
                signInProfile(providerId, target.profile.profileId)
              }
              profile={target.profile}
              profileId={target.profileId}
              providerProfiles={profiles}
              fetchEligible={target.fetchEligible}
              shownOnStrip={shownProfileIds.includes(target.profileId)}
              checkedForStrip={checkedProfileIds.includes(target.profileId)}
              onSetShownOnStrip={
                eyeHostId === null
                  ? null
                  : (shown) => {
                      // Read at write time rather than subscribed: this row
                      // needs the whole arrangement only to spread it, and a
                      // subscription to it re-renders the popover on every
                      // dock reorder and divider drag.
                      const current = useLayoutStore.getState().arrangement;
                      setArrangement({
                        ...current,
                        shownProfiles: withProfileShown({
                          shownProfiles: current.shownProfiles,
                          hostId: eyeHostId,
                          providerId,
                          profileId: target.profileId,
                          shown,
                        }),
                      });
                    }
              }
              variant={variant}
              query={queries[index]}
              foldedLocalQuery={
                target === foldedLocalSignIn
                  ? passiveQueries[passiveTargets.length]
                  : undefined
              }
              foldedLocalFetchEligible={fetchEligibility.ambient}
              openOpenCodeModelProviders={openOpenCodeModelProviders}
              profileEnablementAvailable={profileEnablementAvailable}
              profileEnablementPending={profileEnablementPending(
                target.profileId,
              )}
              profileEnablementDisabledReason={profileEligibilityToggleDisabledReason(
                true,
                providerDisplayName(providerId),
                target.profile,
                profiles,
              )}
              onSetProfileEnabled={(enabled) =>
                setProfileEnabled.mutate({
                  providerId,
                  profileId: target.profile.profileId,
                  enabled,
                })
              }
            />
          );
        })}
      </div>
    </div>
  );
}

function ProviderGroupHeader({
  providerId,
  variant,
  refresh,
  isRefreshing,
  refreshEligible,
  manageProvider,
}: {
  readonly providerId: RateLimitProviderId;
  readonly variant: PopoverBlockVariant;
  readonly refresh: () => Promise<void>;
  readonly isRefreshing: boolean;
  readonly refreshEligible: boolean;
  readonly manageProvider: (providerId: ProviderId) => void;
}): ReactNode {
  return (
    <div className="flex min-w-0 items-center justify-between gap-2">
      <div className="flex min-w-0 items-center gap-1.5">
        {variant === "popover-overview" ? (
          <HarnessIcon harnessId={providerIdToGuiHarnessId(providerId)} />
        ) : null}
        <span className="text-ui-sm font-medium text-foreground">
          {providerDisplayName(providerId)}
        </span>
        <ManageProviderLink providerId={providerId} onManage={manageProvider} />
      </div>
      {variant === "popover-detail" && refreshEligible ? (
        <RefreshIconButton
          desktopCircularSpinner
          onRefresh={refresh}
          label={`Refresh ${providerDisplayName(providerId)}`}
          refreshing={isRefreshing}
        />
      ) : null}
    </div>
  );
}

/**
 * "Manage provider", beside a provider's name in both popover variants.
 *
 * The rail gear used to be the only way out of this popover, and it went to
 * Providers as a whole - so reaching the provider whose numbers you were
 * reading meant finding it again in a rail of a dozen. This link carries that
 * provider with it, which is what frees the gear to go where the popover's OWN
 * display controls live (`RateLimitRail`, above).
 *
 * Its accessible name names the provider - "Manage provider: Claude Code" -
 * because the visible words repeat once per block in Overview, and a screen
 * reader reading eight identical "Manage provider" buttons has been told
 * nothing. The visible string leads it rather than being replaced by it: an
 * accessible name that does not CONTAIN the visible label is what breaks voice
 * control, where "click Manage provider" has to match something (WCAG 2.5.3).
 * A quiet text link rather than an icon, so it cannot be mistaken for a second
 * copy of the gear a few pixels away on the rail.
 */
function ManageProviderLink({
  providerId,
  onManage,
}: {
  readonly providerId: ProviderId;
  readonly onManage: (providerId: ProviderId) => void;
}): ReactNode {
  return (
    <button
      type="button"
      aria-label={`Manage provider: ${providerDisplayName(providerId)}`}
      onClick={() => onManage(providerId)}
      className="shrink-0 rounded-sm text-ui-xs text-muted-foreground underline-offset-2 outline-none transition-colors hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring"
    >
      Manage provider
    </button>
  );
}

function ProfileInventoryUsage(props: {
  readonly profile: ProviderProfile;
  readonly isFetching: boolean;
  readonly disabledWithoutUsage: boolean;
  readonly signedOutWithoutUsage: boolean;
  readonly state: PopoverProviderRateLimitState;
  readonly variant: PopoverBlockVariant;
  readonly profileId: string | null;
  readonly openOpenCodeModelProviders: () => void;
  readonly onSignIn: () => void;
  readonly onRetry: (() => void) | null;
}): ReactNode {
  const { profile } = props;
  const notice = profileInventoryNotice(profile);
  const blocked =
    profile.readability?.kind === "unreadable" ||
    profile.presence?.kind === "revoking";
  return (
    <>
      {notice === null ? null : (
        <p className="text-ui-xs text-muted-foreground">{notice}</p>
      )}
      {blocked ? null : <RateLimitProviderProfileUsageMessage {...props} />}
    </>
  );
}

function useProfileUsageSignInAvailability(
  profile: ProviderProfile | null,
  state: PopoverProviderRateLimitState,
): boolean {
  const hostId = useContext(UsageDisplayedHostContext);
  const isAmbient = profile === null || profile.kind === "ambient";
  const checkAmbient =
    hostId !== null &&
    isAmbient &&
    state.kind === "unavailable" &&
    state.provider === "antigravity" &&
    state.reason === "not_signed_in";
  const bindings = useHostEnvironmentBindings(
    checkAmbient ? [hostId] : [],
    checkAmbient,
  );
  return (
    !isAmbient ||
    (hostId !== null &&
      (bindings.ownSettingsHostIds.includes(hostId) ||
        bindings.byHostId.get(hostId)?.explicit === false))
  );
}

function RateLimitProviderProfileUsageMessage({
  profile,
  isFetching,
  disabledWithoutUsage,
  signedOutWithoutUsage,
  state,
  variant,
  profileId,
  openOpenCodeModelProviders,
  onSignIn,
  onRetry,
}: {
  readonly profile: ProviderProfile | null;
  readonly isFetching: boolean;
  readonly disabledWithoutUsage: boolean;
  readonly signedOutWithoutUsage: boolean;
  readonly state: PopoverProviderRateLimitState;
  readonly variant: PopoverBlockVariant;
  readonly profileId: string | null;
  readonly openOpenCodeModelProviders: () => void;
  readonly onSignIn: () => void;
  readonly onRetry: (() => void) | null;
}): ReactNode {
  const canSignIn = useProfileUsageSignInAvailability(profile, state);
  if (
    state.kind === "unavailable" &&
    state.provider === "antigravity" &&
    state.reason === "not_signed_in"
  ) {
    if (profile !== null && profileSignInWithheld(profile)) return null;
    return (
      <button
        type="button"
        className="text-left text-ui-xs text-muted-foreground underline"
        onClick={onSignIn}
        disabled={!canSignIn}
      >
        Sign in to see usage
      </button>
    );
  }
  if (disabledWithoutUsage) {
    return (
      <p className="text-ui-xs text-muted-foreground">
        Refresh to check usage without enabling this profile.
      </p>
    );
  }
  if (signedOutWithoutUsage) return <SignedOutRateLimitMessage />;
  if (state.kind === "cold" && !isFetching) return <NotReportingUsageMessage />;
  return (
    <RateLimitProviderBody
      state={state}
      variant={variant}
      profileId={profileId}
      openModelProvidersAction={openOpenCodeModelProviders}
      onRetry={onRetry}
      retrying={isFetching}
    />
  );
}

/**
 * The eye toggle's accessible name: the action a press performs, so a reader
 * hears "Hide Work from status bar" on an account that is checked and "Show
 * Work in status bar" on one that is not.
 */
function showInStatusBarLabel(
  profile: ProviderProfile,
  checked: boolean,
): string {
  const name = profileDisplayLabel(profile);
  return checked
    ? `Hide ${name} from status bar`
    : `Show ${name} in status bar`;
}

/**
 * The sentence the tooltip adds beyond the eye's own name, or `null` when
 * the name says it all. Only one case has more to say: the eye being off does
 * not always mean the account is off the strip - with nothing checked for
 * the provider, the strip draws one account anyway, and the card for that
 * one has to say so or the toggle reads as broken.
 */
function showInStatusBarNote(
  checked: boolean,
  shownOnStrip: boolean,
): string | null {
  if (!checked && shownOnStrip) {
    return "Shown by default until an account is checked.";
  }
  return null;
}

/** The words on the eye toggle's tooltip: the name, plus the note if any. */
function showInStatusBarTooltip(
  profile: ProviderProfile,
  checked: boolean,
  shownOnStrip: boolean,
): string {
  const label = showInStatusBarLabel(profile, checked);
  const note = showInStatusBarNote(checked, shownOnStrip);
  return note === null ? label : `${label}. ${note}`;
}

/**
 * The "show in status bar" control, drawn left of the profile's accent dot
 * so the eye and the colour it governs sit together: `Eye` when the account
 * is checked for the strip, `EyeOff` when not. An icon rather than a second
 * switch beside the enable one - two identical toggles on a card said
 * nothing about which was which. Rendered only while the strip is on screen
 * and the provider itself is on it (`onSetShownOnStrip` non-null).
 */
function StatusBarEyeToggle({
  profile,
  shownOnStrip,
  checkedForStrip,
  onSetShownOnStrip,
}: {
  readonly profile: ProviderProfile;
  readonly shownOnStrip: boolean;
  readonly checkedForStrip: boolean;
  readonly onSetShownOnStrip: (shown: boolean) => void;
}): ReactNode {
  const Icon = checkedForStrip ? Eye : EyeOff;
  const note = showInStatusBarNote(checkedForStrip, shownOnStrip);
  const noteId = useId();
  return (
    <TooltipWrapper
      label={showInStatusBarTooltip(profile, checkedForStrip, shownOnStrip)}
      side="top"
      sideOffset={6}
      align={undefined}
    >
      {/* The trigger is the span, not the button (the `RefreshIconButton`
            shape). Radix describes its trigger by the open tooltip, and this
            tooltip starts with the button's own name, so a reader would hear
            the action twice; its Slot concatenates `aria-describedby` rather
            than letting the child's win, so the button cannot opt out from
            inside. On the span the description is inert. The button carries
            its own: the fallback note alone when there is one - the only
            words the name does not already say - otherwise nothing. */}
      <span className="inline-flex shrink-0">
        <button
          type="button"
          aria-label={showInStatusBarLabel(profile, checkedForStrip)}
          aria-pressed={checkedForStrip}
          aria-describedby={note === null ? undefined : noteId}
          data-testid="rate-limit-profile-status-bar-eye"
          onClick={() => onSetShownOnStrip(!checkedForStrip)}
          className={cn(
            "inline-flex size-6 shrink-0 items-center justify-center rounded-md outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
            checkedForStrip ? "text-foreground" : "text-muted-foreground",
          )}
        >
          <Icon className="size-4" aria-hidden />
        </button>
        {note === null ? null : (
          <span id={noteId} className="sr-only">
            {note}
          </span>
        )}
      </span>
    </TooltipWrapper>
  );
}

function RateLimitProviderProfileActions({
  profile,
  refresh,
  refreshing,
  profileEnablementAvailable,
  profileEnablementPending,
  profileEnablementDisabledReason,
  onSetProfileEnabled,
}: {
  readonly profile: ProviderProfile;
  readonly refresh: () => Promise<void>;
  readonly refreshing: boolean;
  readonly profileEnablementAvailable: boolean;
  readonly profileEnablementPending: boolean;
  readonly profileEnablementDisabledReason: string | null;
  readonly onSetProfileEnabled: (enabled: boolean) => void;
}): ReactNode {
  if (
    profile.readability?.kind === "unreadable" ||
    profile.presence?.kind === "revoking"
  )
    return null;
  return (
    <div className="flex shrink-0 items-center gap-1">
      {!profile.enabled ? (
        <RefreshIconButton
          desktopCircularSpinner
          onRefresh={refresh}
          label={`Refresh ${profileDisplayLabel(profile)} status and usage limits`}
          refreshing={refreshing}
          className="size-7"
        />
      ) : null}
      {profileEnablementAvailable ? (
        <TooltipWrapper
          label={profileEnablementTooltipText(
            profile.enabled,
            profileEnablementDisabledReason,
          )}
          side="left"
          sideOffset={6}
          align={undefined}
        >
          <span className="mt-0.5 inline-flex shrink-0">
            <Switch
              aria-label={`Allow agents to use ${profileDisplayLabel(profile)}`}
              checked={profile.enabled}
              disabled={profileEnablementPending}
              aria-disabled={
                profileEnablementDisabledReason !== null || undefined
              }
              className="relative before:absolute before:inset-x-0 before:-inset-y-1 before:content-['']"
              onCheckedChange={(enabled) => {
                if (profileEnablementDisabledReason !== null) return;
                onSetProfileEnabled(enabled);
              }}
            />
          </span>
        </TooltipWrapper>
      ) : null}
    </div>
  );
}

function RateLimitProviderProfileRow({
  providerId,
  onSignIn,
  profile,
  profileId,
  providerProfiles,
  fetchEligible,
  shownOnStrip,
  checkedForStrip,
  onSetShownOnStrip,
  variant,
  query,
  foldedLocalQuery,
  foldedLocalFetchEligible,
  openOpenCodeModelProviders,
  profileEnablementAvailable,
  profileEnablementPending,
  profileEnablementDisabledReason,
  onSetProfileEnabled,
}: {
  readonly providerId: RateLimitProviderId;
  readonly onSignIn: () => void;
  readonly profile: ProviderProfile;
  readonly profileId: string | null;
  /** Every row of this provider, so a reveal armed on an alias finds its row. */
  readonly providerProfiles: readonly ProviderProfile[];
  readonly fetchEligible: boolean;
  /**
   * Whether the strip is drawing this account - checked, or the fallback.
   * Always false while the strip is not on screen.
   */
  readonly shownOnStrip: boolean;
  readonly checkedForStrip: boolean;
  readonly onSetShownOnStrip: ((shown: boolean) => void) | null;
  readonly variant: PopoverBlockVariant;
  readonly openOpenCodeModelProviders: () => void;
  readonly profileEnablementAvailable: boolean;
  readonly profileEnablementPending: boolean;
  readonly profileEnablementDisabledReason: string | null;
  readonly onSetProfileEnabled: (enabled: boolean) => void;
  readonly foldedLocalQuery: RateLimitProfileQuery | undefined;
  readonly foldedLocalFetchEligible: boolean;
  readonly query: RateLimitProfileQuery;
}): ReactNode {
  const client = useHostClient();
  const fetchScope = useProviderRateLimitFetchScope();
  const refreshProfileStatus =
    useProvidersRefreshProfileStatusForClient(client);
  const cardRef = useRevealedProfileCard(
    providerId,
    profileId,
    providerProfiles,
  );
  useRefreshProviderRateLimitsOnMount({
    providerId,
    profileId,
    usageUpdatedAt: profile.usageUpdatedAt,
    hasCachedValue: query.data !== undefined && query.data.lastGood !== null,
    fetchEligible,
    refetch: null,
  });
  const retryPending = useRef(false);
  const { displayedUsage, localDisplayed, displayedQuery, displayedEligible } =
    chooseDisplayedProfileUsage(
      query,
      foldedLocalQuery,
      fetchEligible,
      foldedLocalFetchEligible,
    );
  const retryUsage = (): void => {
    if (!displayedEligible || displayedQuery.isFetching || retryPending.current)
      return;
    retryPending.current = true;
    const read =
      rateLimitFetchLane(providerId) === "ephemeralProcess"
        ? fetchProviderRateLimits(
            fetchScope,
            {
              providerId,
              accountContext: DEFAULT_ACCOUNT_CONTEXT,
              profileId: localDisplayed ? null : profileId,
            },
            { force: true },
          )
        : displayedQuery.refetch();
    void refetchProvidersListAfterRefresh(fetchScope, [read]).then(
      () => {
        retryPending.current = false;
      },
      () => {
        retryPending.current = false;
      },
    );
  };
  const queryState: ProviderRateLimitQueryState = {
    isPending: displayedQuery.isPending,
    isFetching: displayedQuery.isFetching,
    isError: displayedQuery.isError,
    envelope: displayedUsage,
  };
  const state = resolvePopoverProviderRateLimitState(queryState);
  const hasNoCachedUsage =
    displayedUsage === undefined || displayedUsage.lastGood === null;
  const signedOutWithoutUsage =
    profile.auth.status === "unauthenticated" && hasNoCachedUsage;
  const disabledWithoutUsage =
    !profile.enabled && !signedOutWithoutUsage && hasNoCachedUsage;
  const planLabel = resolveProfileRowPlanLabel(profile, state);

  return (
    <div
      ref={cardRef}
      className={cn(
        "flex flex-col gap-2 rounded-lg border border-border/60 bg-background/40 p-2 transition-opacity duration-150",
        // The accent marks the cards the strip is DRAWING, which is what a
        // reader coming from the strip is looking for; the eye beside the
        // dot says whether that is by choice or by default.
        shownOnStrip && "border-primary/60 bg-primary/5",
        !profile.enabled && "opacity-60",
      )}
      {...profileInventoryAttributes(profile)}
      data-testid={`rate-limit-profile-card-${providerId}-${profileId ?? ""}`}
      aria-current={shownOnStrip ? "true" : undefined}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <RateLimitProviderProfileStatusBadges
            profile={profile}
            planLabel={planLabel}
            shownOnStrip={shownOnStrip}
            checkedForStrip={checkedForStrip}
            onSetShownOnStrip={onSetShownOnStrip}
          />
          <UsageLocalSignInLine profile={profile} />
          <ProfileUsageUpdatedLabel
            updatedAt={
              displayedUsage === query.data
                ? profile.usageUpdatedAt
                : (displayedUsage?.lastGoodAt ?? null)
            }
            refreshing={
              displayedQuery.isFetching || refreshProfileStatus.isPending
            }
            signedOut={signedOutWithoutUsage}
            notChecked={disabledWithoutUsage}
          />
        </div>
        <RateLimitProviderProfileActions
          profile={profile}
          refresh={async () => {
            await refreshProfileStatus.mutateAsync({
              providerId,
              profileId: profile.profileId,
            });
          }}
          refreshing={refreshProfileStatus.isPending}
          profileEnablementAvailable={profileEnablementAvailable}
          profileEnablementPending={profileEnablementPending}
          profileEnablementDisabledReason={profileEnablementDisabledReason}
          onSetProfileEnabled={onSetProfileEnabled}
        />
      </div>
      <ProfileInventoryUsage
        profile={profile}
        isFetching={displayedQuery.isFetching}
        disabledWithoutUsage={disabledWithoutUsage}
        signedOutWithoutUsage={signedOutWithoutUsage}
        state={state}
        variant={variant}
        profileId={profileId}
        openOpenCodeModelProviders={openOpenCodeModelProviders}
        onSignIn={onSignIn}
        onRetry={displayedEligible ? retryUsage : null}
      />
    </div>
  );
}

interface RateLimitProfileQuery {
  readonly isPending: boolean;
  readonly isFetching: boolean;
  readonly isError: boolean;
  readonly data: ProviderRateLimitEnvelope | undefined;
  readonly refetch: () => Promise<unknown>;
}

function chooseDisplayedProfileUsage(
  query: RateLimitProfileQuery,
  local: RateLimitProfileQuery | undefined,
  fetchEligible: boolean,
  localFetchEligible: boolean,
): {
  readonly displayedUsage: ProviderRateLimitEnvelope | undefined;
  readonly localDisplayed: boolean;
  readonly displayedQuery: RateLimitProfileQuery;
  readonly displayedEligible: boolean;
} {
  const displayedUsage = newestFoldedAccountUsage(query.data, local?.data);
  const localDisplayed =
    local !== undefined &&
    displayedUsage === local.data &&
    displayedUsage !== undefined;
  return {
    displayedUsage,
    localDisplayed,
    displayedQuery: localDisplayed ? local : query,
    displayedEligible: localDisplayed ? localFetchEligible : fetchEligible,
  };
}

/**
 * The strip's deep link, answered by the card it names: a segment click armed
 * a reveal for `(providerId, profileId)`, and the card scrolls itself into
 * view once it is on screen, then consumes the request so the next open of
 * the panel is not still answering it. Both card shapes mount this - the
 * per-profile row and the profile-less provider block, whose one segment
 * names it with `profileId: null`. A reveal armed on an id that is now an
 * alias reaches the card of the row it resolves to.
 */
function useRevealedProfileCard(
  providerId: RateLimitProviderId,
  profileId: string | null,
  providerProfiles: readonly ProviderProfile[],
): RefObject<HTMLDivElement | null> {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const revealProfile = useRateLimitPopoverStore(
    (state) => state.revealProfile,
  );
  const clearRevealProfile = useRateLimitPopoverStore(
    (state) => state.clearRevealProfile,
  );
  useEffect(() => {
    if (
      !isRevealTargetFor(
        revealProfile,
        providerId,
        profileId,
        providerProfiles,
      ) ||
      cardRef.current === null
    ) {
      return;
    }
    // Guarded because an environment without the method (jsdom) would
    // otherwise throw here BEFORE the request is consumed, leaving a reveal
    // armed forever. The consumption is the contract; the scroll is the
    // courtesy.
    if (typeof cardRef.current.scrollIntoView === "function") {
      cardRef.current.scrollIntoView({ block: "nearest" });
    }
    clearRevealProfile();
  }, [
    clearRevealProfile,
    profileId,
    providerId,
    providerProfiles,
    revealProfile,
  ]);
  return cardRef;
}

function isRevealTargetFor(
  target: RateLimitPopoverRevealTarget | null,
  providerId: RateLimitProviderId,
  profileId: string | null,
  providerProfiles: readonly ProviderProfile[],
): boolean {
  if (target === null || target.providerId !== providerId) return false;
  // The provider card of a provider with no profiles has no row to resolve.
  if (providerProfiles.length === 0) return target.profileId === profileId;
  const row = resolvedProfileRow(
    providerProfiles,
    NO_REMOVED_PROFILES,
    target.profileId,
  );
  return row !== null && profileCommitId(row) === profileId;
}

/** Refresh and management still address the managed profile's own selection. */
function newestFoldedAccountUsage(
  managed: ProviderRateLimitEnvelope | undefined,
  local: ProviderRateLimitEnvelope | undefined,
): ProviderRateLimitEnvelope | undefined {
  return (local?.lastGoodAt ?? 0) > (managed?.lastGoodAt ?? 0)
    ? local
    : managed;
}

function UsageLocalSignInLine({
  profile,
}: {
  readonly profile: ProviderProfile;
}): ReactNode {
  if (profile.kind === "ambient") {
    return (
      <p className="text-ui-xs text-muted-foreground">
        Local sign-in on this computer
      </p>
    );
  }
  return profile.terminalOnThisComputer === true ? (
    <p className="text-ui-xs text-muted-foreground">
      Also this computer's local sign-in
    </p>
  ) : null;
}

function RateLimitProviderProfileStatusBadges({
  profile,
  planLabel,
  shownOnStrip,
  checkedForStrip,
  onSetShownOnStrip,
}: {
  readonly profile: ProviderProfile;
  readonly planLabel: string | null;
  readonly shownOnStrip: boolean;
  readonly checkedForStrip: boolean;
  /** `null` hides the eye: the strip is off screen, or the provider is off it. */
  readonly onSetShownOnStrip: ((shown: boolean) => void) | null;
}): ReactNode {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      {onSetShownOnStrip === null ? null : (
        <StatusBarEyeToggle
          profile={profile}
          shownOnStrip={shownOnStrip}
          checkedForStrip={checkedForStrip}
          onSetShownOnStrip={onSetShownOnStrip}
        />
      )}
      <AccentDot
        profileId={profile.profileId}
        accentColor={profile.accentColor}
        label={null}
        variant="inline"
        size="default"
        className={undefined}
      />
      <span className="min-w-0 text-ui-sm font-medium whitespace-normal text-foreground wrap-anywhere">
        {profileDisplayLabel(profile)}
      </span>
      <ProfileOtherNameChips otherNames={profileOtherNames(profile)} />
      {planLabel !== null ? (
        <Badge variant="secondary" wrap>
          {planLabel}
        </Badge>
      ) : null}
      {!profile.enabled ? <Badge variant="outline">Disabled</Badge> : null}
    </div>
  );
}

function ProfileUsageUpdatedLabel({
  updatedAt,
  refreshing,
  signedOut,
  notChecked,
}: {
  readonly updatedAt: number | null;
  readonly refreshing: boolean;
  readonly signedOut: boolean;
  readonly notChecked: boolean;
}): ReactNode {
  const now = useSampledNow();
  const ago = useRelativeTimestamp(updatedAt ?? 0);
  if (refreshing) return <RefreshingText />;
  if (signedOut) {
    return <span className="text-ui-xs text-muted-foreground">signed out</span>;
  }
  if (notChecked) {
    return (
      <span className="text-ui-xs text-muted-foreground">not checked</span>
    );
  }
  if (updatedAt === null) {
    return <span className="text-ui-xs text-muted-foreground">stale</span>;
  }
  if (now - updatedAt >= PROVIDER_RATE_LIMITS_STALE_TIME_MS) {
    return <span className="text-ui-xs text-muted-foreground">stale</span>;
  }
  return <span className="text-ui-xs text-muted-foreground">{ago}</span>;
}

/**
 * "Updated Xm ago", only once a reading actually exists - and a trailing
 * degraded note appended when a last-known-good reading is being shown after
 * a failed poll (the degraded state): the specific transient reason's
 * plain-language copy (e.g. "couldn't fetch usage - will retry") when the
 * envelope itself is why (`degradedReason` non-null), or the generic
 * "· refresh failed" when the degrade is only a thrown query-level exception
 * with no specific reason to report.
 */
function UsageLimitUpdatedLabel({
  ready,
  updatedAt,
  refreshing,
  degraded,
  degradedReason,
}: {
  readonly ready: boolean;
  readonly updatedAt: number;
  readonly refreshing: boolean;
  readonly degraded: boolean;
  readonly degradedReason: RateLimitUnavailableReason | null;
}): ReactNode {
  if (!ready) return null;
  if (refreshing) return <RefreshingText />;
  if (updatedAt === 0) return null;
  return (
    <UpdatedAgoText
      updatedAt={updatedAt}
      degraded={degraded}
      degradedReason={degradedReason}
    />
  );
}

function RefreshingText(): ReactNode {
  return (
    <span className="inline-flex items-baseline gap-1 text-ui-xs text-muted-foreground">
      <WorkingShimmerText className="text-ui-xs">Refreshing</WorkingShimmerText>
      <AgentSpinningDots
        className={undefined}
        testId="usage-limit-refreshing-dots"
        variant="typing"
      />
    </span>
  );
}

function UpdatedAgoText({
  updatedAt,
  degraded,
  degradedReason,
}: {
  readonly updatedAt: number;
  readonly degraded: boolean;
  readonly degradedReason: RateLimitUnavailableReason | null;
}): ReactNode {
  const ago = useRelativeTimestamp(updatedAt);
  if (!degraded) {
    return (
      <span className="text-ui-xs text-muted-foreground">Updated {ago}</span>
    );
  }
  const note =
    degradedReason !== null
      ? formatUnavailableReason(degradedReason)
      : "refresh failed";
  return (
    <span className="text-ui-xs text-muted-foreground">
      {`Updated ${ago} · ${note}`}
    </span>
  );
}

function RateLimitProviderBody({
  state,
  variant,
  profileId,
  openModelProvidersAction,
  onRetry,
  retrying,
}: {
  readonly state: PopoverProviderRateLimitState;
  readonly variant: PopoverBlockVariant;
  readonly profileId: string | null;
  readonly openModelProvidersAction: () => void;
  readonly onRetry: (() => void) | null;
  readonly retrying: boolean;
}): ReactNode {
  switch (state.kind) {
    case "cold":
      return <RateLimitDetailSkeleton />;
    case "error":
      return (
        <RateLimitErrorMessage
          message="Couldn't load usage limits right now."
          onRetry={onRetry}
          retrying={retrying}
          reportContext={createReportIssueContext({
            title: "Couldn't load usage limits",
            message: null,
            code: null,
            source: "Usage limits",
          })}
        />
      );
    case "unavailable":
      if (state.chatCredential !== null) {
        return (
          <ChatCredentialNotice
            provider={state.provider}
            credential={state.chatCredential}
          />
        );
      }
      return (
        <div className="flex flex-col items-start gap-1.5">
          <RateLimitErrorMessage
            message={`Usage limits unavailable - ${formatUnavailableReason(state.reason)}`}
            onRetry={
              isTransientUnavailableReason(state.reason) ? onRetry : null
            }
            retrying={retrying}
            reportContext={createReportIssueContext({
              title: "Usage limits unavailable",
              message: null,
              code: null,
              source: "Usage limits",
            })}
          />
          {state.provider === "opencode" &&
          state.reason === "insufficient_permissions" ? (
            <OpenModelProvidersButton onClick={openModelProvidersAction} />
          ) : null}
        </div>
      );
    case "ready":
      // Degraded (stale, latest poll failed): dim the reading in place rather
      // than replacing it with an error.
      return (
        <div className="flex flex-col items-start gap-1.5">
          <div className={cn(state.degraded && "opacity-60")}>
            <ProviderRateLimitDetail
              data={state.data}
              variant={variant}
              codexResetAction={resolveCodexResetCreditAction(
                state.data.provider,
                profileId,
                variant === "popover-detail",
              )}
            />
          </div>
          {state.degraded ? (
            <div className="flex flex-wrap items-center gap-2 text-ui-xs text-muted-foreground">
              <span>Couldn’t refresh usage.</span>
              {onRetry === null ? null : (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={onRetry}
                  disabled={retrying}
                >
                  Retry
                </Button>
              )}
            </div>
          ) : null}
        </div>
      );
  }
}

function isSignedOutWithoutCachedUsage(
  signedOut: boolean,
  envelope: ProviderRateLimitEnvelope | undefined,
): boolean {
  return signedOut && (envelope === undefined || envelope.lastGood === null);
}

function resolveSingleProfilePlanLabel(
  variant: PopoverBlockVariant,
  state: PopoverProviderRateLimitState,
): string | null {
  return variant === "popover-detail" && state.kind === "ready"
    ? resolveProviderPlanLabel(state.data)
    : null;
}

function resolveProfileRowPlanLabel(
  profile: ProviderProfile,
  state: PopoverProviderRateLimitState,
): string | null {
  const profilePlanLabel =
    profile.identity?.tier !== null && profile.identity?.tier !== undefined
      ? profile.identity.tier
      : null;
  const dataPlanLabel =
    state.kind === "ready" ? resolveProviderPlanLabel(state.data) : null;
  return profilePlanLabel !== null && profilePlanLabel.length > 0
    ? profilePlanLabel
    : dataPlanLabel;
}

function SignedOutRateLimitMessage(): ReactNode {
  return (
    <p className="text-ui-xs text-muted-foreground">
      Signed out — sign in to refresh usage.
    </p>
  );
}

/**
 * The account-scoped Usage half for a popover whose host-scoped half cannot
 * render: eligible Traycer Inference usage, framed like a pane. Returns null
 * for ineligible accounts or a retained disabled provider setting. Unknown
 * settings preserve account usage without consulting the ambient host.
 */
function UnscopedTraycerUsage({
  hostId,
}: {
  readonly hostId: string | null;
}): ReactNode {
  const traycerSubscription = useTraycerAccountSubscription();
  const client = useHostClientForHostId(hostId);
  const providers = useProvidersListForClient(hostId === null ? null : client, {
    enabled: false,
    subscribed: true,
  });
  const traycer = providers.data?.providers.find(
    (provider) => provider.providerId === "traycer",
  );
  if (!traycerSubscription.eligible || traycer?.enabled === false) return null;
  return (
    <div className="w-full max-w-full rounded-md border border-border/60 bg-foreground/3 p-3">
      <TraycerRateLimitBlock variant="popover-overview" onReady={null} />
    </div>
  );
}

/**
 * The synthetic "Traycer" block - the GUI-sourced analogue of
 * `RateLimitProviderBlock`. Its data is the signed-in user's subscription
 * (`useAuthUser`) for the globally-selected account (`useAccountContextStore`),
 * NOT a `host.getRateLimitUsage` provider pull. Header shows the name and, in the single-provider tab, refresh.
 * Each account card shows its own update time and, outside the installed
 * mobile app, its own plan/tier chip (`subscriptionPlanLabel`). The detail
 * variant and Overview both render Personal/Team cards like the Codex and
 * Claude profile cards; selecting a card updates the global account selection
 * (and therefore Overview, the Settings card, and what a Traycer run bills).
 * Both variants render through the shared `TraycerSubscriptionView`. `onReady` mirrors
 * `RateLimitProviderBlock`'s own - fires once `state.kind` moves past `cold`,
 * `null` on the single-provider detail tab.
 */
function TraycerRateLimitBlock({
  variant,
  onReady,
}: {
  readonly variant: PopoverBlockVariant;
  readonly onReady: (() => void) | null;
}): ReactNode {
  const traycerSubscription = useTraycerAccountSubscription();
  const setAccountContext = useAccountContextStore((s) => s.setAccountContext);
  const queryClient = useQueryClient();
  const hostId = useAddressableHostId();
  const state = resolveTraycerSubscriptionState({
    isPending: traycerSubscription.query.isPending,
    isError: traycerSubscription.query.isError,
    subscription: traycerSubscription.subscription,
  });
  useEffect(() => {
    if (state.kind !== "cold" && onReady !== null) onReady();
  }, [state.kind, onReady]);

  const overview = variant === "popover-overview";
  const rateLimitUsageState = useTraycerRateLimitUsageState(
    traycerSubscription.rateLimitAccountContexts,
  );
  const isRefreshing =
    traycerSubscription.query.isFetching || rateLimitUsageState.isFetching;
  // Refetch the subscription and every rendered rate-limit account. Exact
  // invalidation targets only aperture `{ accountContext }` keys, never provider
  // `{ accountContext, providerId }` pulls.
  const refresh = async (): Promise<void> => {
    const result = await traycerSubscription.query.refetch();
    traycerSubscription.rateLimitAccountContexts.forEach((accountContext) => {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.hostTraycerRateLimitUsage(hostId, accountContext),
        exact: true,
      });
    });
    // Observational only: the UI awaits exactly what it always did (the
    // primary refetch; invalidations stay fire-and-forget background work).
    if (result.status === "success") {
      Analytics.getInstance().track(AnalyticsEvent.SubscriptionRefreshed, {
        source: "direct_ui",
      });
    }
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          {overview ? (
            <HarnessIcon harnessId={providerIdToGuiHarnessId("traycer")} />
          ) : null}
          <span className="text-ui-sm font-medium text-foreground">
            {providerDisplayName("traycer")}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          {/* Overview has its own "Refresh all" on the rail (item 2 feedback);
              only the single-provider detail tab keeps this one. */}
          {!overview ? (
            <RefreshIconButton
              desktopCircularSpinner
              onRefresh={refresh}
              label={`Refresh ${providerDisplayName("traycer")}`}
              refreshing={isRefreshing}
            />
          ) : null}
        </div>
      </div>
      <TraycerAccountCards
        state={state}
        teams={traycerSubscription.teams}
        personalSubscription={traycerSubscription.personalSubscription}
        activeAccountContext={traycerSubscription.resolvedAccountContext}
        updatedAt={traycerSubscription.query.dataUpdatedAt}
        rateLimitUpdatedAtByAccount={rateLimitUsageState.updatedAtByAccount}
        refreshing={isRefreshing}
        onSelect={setAccountContext}
      />
    </div>
  );
}

function TraycerAccountCards({
  state,
  teams,
  personalSubscription,
  activeAccountContext,
  updatedAt,
  rateLimitUpdatedAtByAccount,
  refreshing,
  onSelect,
}: {
  readonly state: TraycerSubscriptionState;
  readonly teams: readonly TraycerTeamSubscription[];
  readonly personalSubscription: TraycerSubscription | null;
  readonly activeAccountContext: AccountContext;
  readonly updatedAt: number;
  readonly rateLimitUpdatedAtByAccount: ReadonlyMap<string, number>;
  readonly refreshing: boolean;
  readonly onSelect: (accountContext: AccountContext) => void;
}): ReactNode {
  if (state.kind !== "ready") {
    return (
      <TraycerRateLimitBody
        state={state}
        accountContext={activeAccountContext}
      />
    );
  }

  const accounts = [
    {
      key: accountContextValue(PERSONAL_ACCOUNT_CONTEXT),
      label: "Personal",
      accountContext: PERSONAL_ACCOUNT_CONTEXT,
      subscription: personalSubscription,
    },
    ...teams.map((team) => ({
      key: accountContextValue({ type: "TEAM", teamId: team.team.id }),
      label: team.team.slug,
      accountContext: { type: "TEAM" as const, teamId: team.team.id },
      subscription: team,
    })),
  ];
  return (
    <div className="flex flex-col gap-2">
      {accounts.map((account) => {
        if (account.subscription === null) return null;
        const active =
          accountContextValue(activeAccountContext) === account.key;
        return (
          <button
            key={account.key}
            type="button"
            onClick={() => onSelect(account.accountContext)}
            aria-current={active ? "true" : undefined}
            aria-label={`Use ${account.label} account`}
            className={cn(
              "flex w-full flex-col gap-2 rounded-lg border border-border/60 bg-background/40 p-2 text-left transition-colors hover:border-border hover:bg-accent/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              active && "border-primary/60 bg-primary/5",
            )}
          >
            <div className="min-w-0">
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                <AccentDot
                  profileId={account.key}
                  accentColor={null}
                  label={null}
                  variant="inline"
                  size="default"
                  className={undefined}
                />
                <span className="min-w-0 text-ui-sm font-medium whitespace-normal text-foreground wrap-anywhere">
                  {account.label}
                </span>
                {/* The plan tier is the one chip here that names something
                    for sale. The installed mobile app may not present a
                    subscription it cannot sell through Apple (App Store
                    guideline 3.1.1), and this popover IS reachable there -
                    `MobileAppHeader` renders `RateLimitIconButton`. The card
                    keeps its account name, its Active state and the whole
                    usage body underneath; only the tier goes. */}
                {isMobileApp() ? null : (
                  <Badge variant="secondary" wrap>
                    {subscriptionPlanLabel(
                      account.subscription.subscriptionStatus,
                    )}
                  </Badge>
                )}
                {active ? <Badge variant="outline">Active</Badge> : null}
              </div>
              <ProfileUsageUpdatedLabel
                updatedAt={
                  rateLimitUpdatedAtByAccount.get(account.key) ?? updatedAt
                }
                refreshing={refreshing}
                signedOut={false}
                notChecked={false}
              />
            </div>
            <TraycerSubscriptionView
              subscription={account.subscription}
              accountContext={account.accountContext}
            />
          </button>
        );
      })}
    </div>
  );
}

function TraycerRateLimitBody({
  state,
  accountContext,
}: {
  readonly state: TraycerSubscriptionState;
  readonly accountContext: AccountContext;
}): ReactNode {
  switch (state.kind) {
    case "cold":
      return <RateLimitDetailSkeleton />;
    case "error":
      return (
        <RateLimitErrorMessage
          message="Couldn't load your Traycer subscription right now."
          onRetry={null}
          retrying={false}
          reportContext={createReportIssueContext({
            title: "Couldn't load your Traycer subscription",
            message: null,
            code: null,
            source: "Subscription",
          })}
        />
      );
    case "empty":
      return (
        <p className="text-ui-xs text-muted-foreground">
          No subscription found for this account.
        </p>
      );
    case "ready":
      return (
        <div className={cn(state.degraded && "opacity-60")}>
          <TraycerSubscriptionView
            subscription={state.subscription}
            accountContext={accountContext}
          />
        </div>
      );
  }
}

function RateLimitErrorMessage({
  message,
  reportContext,
  onRetry,
  retrying,
}: {
  readonly message: string;
  readonly reportContext: ReportIssueContext | null;
  readonly onRetry: (() => void) | null;
  readonly retrying: boolean;
}): ReactNode {
  return (
    <div className="flex flex-wrap items-center gap-2 text-ui-xs text-muted-foreground">
      <span>{message}</span>
      {onRetry === null ? null : (
        <Button
          type="button"
          size="xs"
          variant="outline"
          onClick={onRetry}
          disabled={retrying}
        >
          Retry
        </Button>
      )}
      {reportContext === null ? null : (
        <ReportIssueAction
          context={reportContext}
          presentation="link"
          className={undefined}
        />
      )}
    </div>
  );
}

/**
 * Cold load (first open this session, no data yet): skeleton bars previewing
 * the eventual window layout, not a spinner replacing the panel -
 * a deliberate difference from the Settings card's spinner.
 *
 * The per-block `bg-foreground/15` overrides these carried are gone: the
 * `Skeleton` primitive now defaults to a foreground-alpha fill for exactly
 * the reason discovered here (see `ui/skeleton.tsx`), so the default is
 * already correct on this popover.
 */
function RateLimitDetailSkeleton(): ReactNode {
  return (
    <div
      className="flex flex-col gap-3"
      data-testid="rate-limit-detail-skeleton"
    >
      {[0, 1].map((row) => (
        <div key={row} className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between">
            <Skeleton className="h-3 w-16" />
            <Skeleton className="h-3 w-10" />
          </div>
          <Skeleton className="h-1.5 w-full rounded-full" />
        </div>
      ))}
    </div>
  );
}

/**
 * Zero-provider state: no rail, no tabs - a single CTA linking to
 * Settings › Providers, since there's nothing yet to switch between.
 */
function RateLimitZeroState({
  onClose,
  displayedHostId,
}: {
  readonly onClose: () => void;
  readonly displayedHostId: string | null;
}): ReactNode {
  const { openSettings } = useSystemTabModalActions();
  const openProviderSettings = (): void => {
    onClose();
    carryViewedHostIntoSettingsScope(displayedHostId);
    openSettings({
      section: "providers",
      resetToGeneral: false,
      tab: null,
      draft: null,
      hostId: null,
    });
  };
  return (
    <div className="flex h-full flex-col items-start gap-3">
      <p className="text-ui-sm text-muted-foreground">
        Connect a supported provider to see usage here.
      </p>
      <button
        type="button"
        onClick={openProviderSettings}
        className="inline-flex items-center gap-1.5 rounded-md bg-accent px-2.5 py-1.5 text-ui-xs font-medium text-foreground outline-none transition-colors hover:bg-accent/80 focus-visible:ring-2 focus-visible:ring-ring"
      >
        Open provider settings
      </button>
    </div>
  );
}

/** One account checked or unchecked for the strip, on one host. */
function withProfileShown(input: {
  readonly shownProfiles: StatusBarShownProfiles;
  readonly hostId: string;
  readonly providerId: RateLimitProviderId;
  readonly profileId: string | null;
  readonly shown: boolean;
}): StatusBarShownProfiles {
  const { shownProfiles, hostId, providerId, profileId, shown } = input;
  const current = statusBarShownProfileIds(shownProfiles, hostId, providerId);
  if (current.includes(profileId) === shown) return shownProfiles;
  return withShownProfileIds(
    shownProfiles,
    hostId,
    providerId,
    shown
      ? [...current, profileId]
      : current.filter((candidate) => candidate !== profileId),
  );
}
