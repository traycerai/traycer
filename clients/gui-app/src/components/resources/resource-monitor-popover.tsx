import { ComputerNeededState } from "@/components/host/computer-needed-state";
import { useServedByCloud } from "@/lib/host/serving-decision";
import { useColumnOverlayPlacement } from "@/components/layout/column-edge-context";
import {
  use,
  createContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type {
  ComponentProps,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent,
  PointerEvent,
  ReactElement,
  ReactNode,
} from "react";
import {
  useNavigate,
  useRouterState,
  type UseNavigateResult,
} from "@tanstack/react-router";
import { v4 as uuidv4 } from "uuid";
import { useShallow } from "zustand/react/shallow";
import {
  ArrowDownNarrowWide,
  ChevronDown,
  ChevronRight,
  Cpu,
  ListChecks,
  MessagesSquare,
  Monitor,
  Search,
  Server,
  X,
} from "lucide-react";
import type {
  ChromiumProcessDescriptorWire,
  ManagedCommandOwnerWire,
  OwnerResourceSnapshotWireV15,
  OtherResourceSnapshotWireV15,
  ResourceOwnerKindWireV14,
  ResourceProcessSnapshotWireV15,
} from "@traycer/protocol/host/resources/subscribe";
import type { TaskLight } from "@traycer/protocol/host/epic/unary-schemas";
import type { EpicNodeRecord } from "@/lib/artifacts/node-display";
import { displayTitle } from "@/lib/display-title";
import { isTileInstanceUnrestorable } from "@/lib/canvas/unrestorable-tile-instances";
import {
  useRegisteredEpicLiveAgents,
  type RegisteredEpicAgentRef,
  type RegisteredEpicLiveAgent,
} from "@/lib/epic-selectors";
import { terminalSessionTitle } from "@/lib/terminals/terminal-title";
import { Button } from "@/components/ui/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import {
  AgentSpinningDots,
  MutedAgentSpinner,
} from "@/components/ui/agent-spinning-dots";
import { HarnessIcon } from "@/components/home/pickers/harness-icon";
import { HostSwitcher } from "@/components/settings/host-scope/host-switcher";
import { isHostScopeUsable } from "@/components/settings/host-scope/host-scope-status";
import { isHostSwitcherListInteraction } from "@/components/settings/host-scope/host-switcher-portal";
import { carryViewedHostIntoSettingsScope } from "@/components/settings/host-scope/carry-viewed-host-into-settings";
import { useScopedStreamBinding } from "@/components/settings/host-scope/use-scoped-stream-binding";
import type { HostScope } from "@/components/settings/host-scope/use-host-scope";
import { useCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import { useWatchHostScope } from "@/hooks/host-scope/use-watch-host-scope";
import { useDesktopAppResourceUsage } from "@/hooks/resources/use-desktop-app-resource-usage";
import { useRegisteredHostsPollLiveness } from "@/hooks/auth/use-registered-hosts-query";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";
import { ManagedCommandMonitorIcon } from "@/components/managed-commands/managed-command-monitor-icon";
import { ManagedCommandStopButton } from "@/components/managed-commands/managed-command-action-buttons";
import { useManagedCommandStop } from "@/hooks/managed-command/use-managed-command-lifecycle-mutations";
import {
  MANAGED_COMMAND_NOUN,
  managedCommandTitle,
} from "@/lib/managed-commands/managed-command-copy";
import { normalizeProviderId } from "@/components/home/data/landing-options";
import { useResourcesKill } from "@/hooks/resources/use-resources-kill-mutation";
import { useStopTerminalOwner } from "@/hooks/resources/use-stop-terminal-owner-mutation";
import { agentProviderLabel } from "@/lib/chat/sender-display";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { registerDynamicActionHandler } from "@/lib/keybindings/dispatch";
import { formatChordForDisplay } from "@/lib/keybindings/chord";
import { listNavigationKey } from "@/lib/keybindings/list-navigation-key";
import { useBindingForAction } from "@/stores/settings/keybinding-store";
import {
  useGlobalResourceProjection,
  type GlobalResourceEpicEntry,
  type GlobalResourceProjection,
} from "@/stores/resources/resources-registry";
import { GlobalResourcesStreamMount } from "@/providers/resources-stream-mount";
import { useGlobalResourcesUnsupported } from "@/hooks/resources/use-global-resources-unsupported";
import {
  StreamRuntimeContext,
  useStreamMethodSchemaVersion,
} from "@/lib/host/stream-runtime-context";
import type {
  AppResourceUsage,
  OtherResourceUsage,
  OwnerResourceUsage,
  RestrictedResourceUsage,
} from "@/stores/resources/resources-store";
import {
  formatCpuPercent,
  formatMemoryBytes,
  formatProcessCount,
  formatRamSharePercent,
} from "@/lib/resources/format-resource-usage";
import {
  combineHeadlineResourceSummary,
  hostMemorySharePercent,
  hostCpuSharePercent,
  hostCpuCoresLabel,
  readingShowsLocalDesktop,
  resolveResourceMonitorHostReading,
  type HeadlineResourceSummary,
} from "@/lib/resources/headline-resource-summary";
import type {
  DesktopAppProcessGroupUsage,
  DesktopAppResourceUsage,
} from "@/lib/resources/desktop-app-resource-usage";
import { queryClient } from "@/lib/query-client";
import { hostQueryKeys } from "@/lib/query-keys";
import { subscribeToQueryFamily } from "@/lib/query/subscribe-to-query-family";
import type { PlainTerminalCollection } from "@/lib/terminals/plain-terminal-authority";
import {
  rejectClosedPlainTerminalRestore,
  retainedPlainTerminalTombstoneBlocksClosedRestore,
} from "@/lib/terminals/plain-terminal-presentation-invalidation";
import { useEpicNestedFocusNavigation } from "@/hooks/epic/use-epic-nested-focus-navigation";
import type { NavigateNestedFocus } from "@/lib/epic-nested-focus-navigation";
import type { NestedFocusTarget } from "@/lib/epic-nested-focus-route";
import { useHistoryNavAvailable } from "@/lib/history-navigation/use-history-nav-available";
import {
  readActiveEpicIdFromPath,
  readActiveEpicTabIdFromPath,
} from "@/lib/routes";
import {
  activateTabIntent,
  resourceEpicTabIntent,
  type EpicPostResolvePreparation,
  type EpicRouteFocus,
} from "@/lib/tab-navigation";
import {
  commitWithoutNavigation,
  MANUAL_TILE_OPEN,
  openTileWithNavigation,
} from "@/lib/canvas/tile-open/open-tile";
import { cn } from "@/lib/utils";
import { RUNNING_LOW_TEXT_CLASS_NAME } from "@/lib/rate-limits/window-severity";
import {
  CpuReading,
  StatusBarMetric,
} from "@/components/layout/status-bar/status-bar-resource-segment";
import {
  isCpuWarning,
  useStatusBarResourceMetrics,
} from "@/components/layout/status-bar/use-status-bar-resource-views";
import type { BarReadingForm } from "@/components/layout/tabs/side-strip/side-strip-tokens";
import { useRegionValues } from "@/lib/layout-overrides";
import { shownResourceMetrics } from "@/lib/layout/layout-values";
import { ReadingsLine } from "@/components/layout/readings-line";
import {
  statusBarResourceSegmentLabel,
  type StatusBarResourceMetricView,
} from "@/lib/resources/status-bar-resource-reading";
import { useCloudEpicTasksQuery } from "@/hooks/epics/use-cloud-epic-tasks-query";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { ClosedTilePayload } from "@/stores/epics/canvas/store";
import { makeManagedCommandOutputTileRef } from "@/stores/epics/canvas/tile-schema/managed-command-output-tile";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import type {
  EpicCanvasState,
  EpicCanvasTileRef,
  EpicNodeRef,
  EpicViewTab,
} from "@/stores/epics/canvas/types";
import { NO_HOST_OPTION_REFUSALS } from "@/components/settings/host-scope/host-option-model";
import { tileIntent } from "@/lib/canvas/tile-open/intent";
import {
  formatMemoryBytesOrUnavailable,
  resourceMemoryBytes,
  resourceMemoryLabel,
  selectResourceMemoryMetric,
  type ResourceMemoryProjection,
  sumCompleteMemoryBytes,
  UNAVAILABLE_DASH,
  type ResourceMemoryMetric,
  type ResourceMemoryUsage,
} from "@/lib/resources/memory-metric";
import {
  isResourceSortOption,
  useResourceMonitorStore,
  type ResourceSortOption,
} from "@/stores/resources/resource-monitor-store";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";

type NavigateFn = UseNavigateResult<string>;

const SORT_LABELS: Record<ResourceSortOption, string> = {
  memory: "Memory",
  cpu: "CPU",
  name: "Name",
  tab: "Tab order",
};

const METRIC_COLS = "flex shrink-0 items-center tabular-nums tracking-tight";
const CPU_COL = "w-14 text-right";
const MEM_COL = "w-20 text-right";
// The current root section pins to the top of the scroll region and swaps to the
// next section as it scrolls into view (a single sticky header, not a stack).
const STICKY_SECTION_HEADER =
  "sticky top-0 z-20 border-b border-border/50 bg-popover";
/**
 * Trailing gutter every row reserves for its kill affordance. Section headers
 * (which have no action) reserve the same width as an empty spacer, so the
 * cpu/memory columns share one right edge across headers, owner rows, and
 * process rows. Icon-button sized, so hardcoding the track width is correct.
 */
const ROW_ACTION_SLOT = "flex w-10 shrink-0 items-center justify-center";
/** Row actions stay out of the way until the row is hovered or focused. */
const ROW_HOVER_REVEAL =
  "opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100";

/**
 * How this popover is opened, as a discriminated union rather than an
 * injectable node with a spare `className`.
 *
 * The two callers do not differ by decoration, they differ by ANATOMY. The
 * header owns a fixed icon button and anchors its panel downward; the status
 * bar's trigger is a live readout whose contents this component knows nothing
 * about, and its panel has to open upward because there is nothing below the
 * strip. A single optional-node shape would have let a caller supply a custom
 * trigger and silently keep the header's downward panel — off the bottom of
 * the window — which is precisely the pairing a union makes unrepresentable.
 */
export type ResourceMonitorPopoverTrigger =
  | {
      readonly trigger: "header-button";
      /**
       * The glyph, or an outlined box beside the usage button as its equal and
       * so in that button's own treatment: the strip's tile and readout,
       * the width they are given, or the header's readings at their own.
       */
      readonly form: BarReadingForm;
    }
  | {
      readonly trigger: "custom";
      /**
       * Rendered through `PopoverTrigger asChild`, so it must be a single
       * element that forwards props and a ref to a real DOM node. `ReactElement`
       * rather than `ReactNode` because that is the whole of Radix's Slot
       * contract: a fragment, a string, an array or a `null` all typecheck as a
       * node and all fail at render, where the type is the only place the
       * requirement can be stated once for every caller.
       */
      readonly triggerNode: ReactElement;
      readonly contentSide: "top" | "bottom";
    };

/**
 * Whether THIS mount owns `app.resources.open`.
 *
 * The action has one handler slot and several possible mounts, and an
 * unregister only clears its own handler - so two live mounts are not a tie,
 * they are the later one silently displacing the earlier and then, on
 * unmounting, deleting the slot outright and leaving the survivor chordless
 * with no way to re-arm (its effect is long past re-running).
 *
 * On desktop the mounts are mutually exclusive by `placement`, so this is
 * simply `true` everywhere. It exists for the MOBILE viewport, where the
 * header's monitor and the footer's both draw at once and the header is the
 * one that stays: the caller that is not the owner passes `false`. Required
 * rather than defaulted, because "who holds the chord" is a fact about the
 * arrangement of surfaces and only a call site can know it.
 */
interface ResourceMonitorPopoverOwnProps {
  readonly claimsOpenAction: boolean;
}

type ResourceMonitorPopoverProps = ResourceMonitorPopoverTrigger &
  ResourceMonitorPopoverOwnProps;

interface CanvasResourceSnapshot {
  readonly openTabOrder: readonly string[];
  readonly tabsById: Readonly<Record<string, EpicViewTab | undefined>>;
  readonly canvasByTabId: Readonly<Record<string, EpicCanvasState | undefined>>;
  readonly closedTilePayloadsByTabId: Readonly<
    Record<
      string,
      Readonly<Record<string, ClosedTilePayload | undefined>> | undefined
    >
  >;
  readonly artifactTreeByEpicId: Readonly<
    Record<string, readonly EpicNodeRecord[] | undefined>
  >;
}

interface OpenOwnerLocation {
  readonly epicId: string;
  readonly tabId: string;
  readonly paneId: string;
  readonly tileTabId: string;
  readonly ref: EpicNodeRef;
}

/**
 * A closed tile whose payload is preserved in `closedTilePayloadsByTabId`.
 * The preserved ref carries everything needed to reopen the tile (for a
 * terminal: name, titleSource, cwd - none of which the resource wire
 * snapshot has), so an owner without a live tile stays clickable, matching
 * how notification clicks reopen closed terminal/agent tiles.
 */
interface ClosedOwnerTile {
  readonly tabId: string;
  readonly node: EpicNodeRef;
}

interface CanvasResourceIndex {
  readonly locationByOwner: ReadonlyMap<string, OpenOwnerLocation>;
  readonly closedTileByOwner: ReadonlyMap<string, ClosedOwnerTile>;
  readonly tabOrderByOwner: ReadonlyMap<string, number>;
}

interface CanvasOwnerCandidate {
  readonly key: string;
  readonly location: OpenOwnerLocation | null;
}

interface OwnerDisplayRow {
  readonly snapshot: OwnerResourceSnapshotWireV15;
  readonly label: string;
  readonly canOpen: boolean;
  readonly tabOrder: number;
  readonly location: OpenOwnerLocation | null;
  readonly closedTile: ClosedOwnerTile | null;
  readonly record: EpicNodeRecord | null;
  /**
   * The kind a chat owner is named by, read from the live projection only
   * when it names this row's host; `chat` otherwise.
   */
  readonly titleKind: ChatTitleKind;
  /**
   * The shells this row's agent created, nested behind its chevron. Empty for
   * every row that is not a creator - a shell itself never has shells.
   */
  readonly shells: readonly OwnerDisplayRow[];
  /**
   * A Synthetic Agent Row: the stand-in for a creator whose own program is not
   * running while its shells still are. It owns no processes (its snapshot is
   * an honest all-zero one the GUI builds), so it can neither be killed nor
   * report usage of its own - it exists to carry the agent's name, its
   * navigation, and its shells' combined total.
   */
  readonly synthetic: boolean;
  /** Subtree total: this row's own process tree plus its shells' trees. */
  readonly treeCpuPercent: number;
  readonly ownMemoryBytes: number | null;
  readonly treeMemoryBytes: number | null;
}

interface TaskDisplayRow {
  readonly entry: GlobalResourceEpicEntry;
  readonly label: string;
  readonly tabOrder: number;
  readonly cpuPercent: number;
  readonly memoryBytes: number | null;
  readonly owners: readonly OwnerDisplayRow[];
}

interface DesktopProcessGroupEntry {
  readonly label: string;
  readonly usage: DesktopAppProcessGroupUsage;
}

interface ProcessDisplayRow {
  readonly process: ResourceProcessSnapshotWireV15;
  readonly selfMemoryBytes: number | null;
  readonly depth: number;
  readonly canExpand: boolean;
  readonly expanded: boolean;
  readonly searchForcesExpanded: boolean;
  readonly hiddenCount: number;
  readonly treeCpuPercent: number;
  readonly treeMemoryBytes: number | null;
  readonly children: readonly ProcessDisplayRow[];
}

interface OwnerProcessRows {
  readonly rows: readonly ProcessDisplayRow[];
  readonly rootRows: readonly ProcessDisplayRow[];
  readonly canExpand: boolean;
  readonly selfCpuPercent: number;
  readonly selfMemoryBytes: number | null;
  readonly treeCpuPercent: number;
  readonly treeMemoryBytes: number | null;
}

interface ResourceSearchProjection {
  readonly desktopApp: DesktopAppResourceUsage | null;
  readonly hostApp: AppResourceUsage | null;
  readonly other: OtherResourceUsage | null;
  readonly restricted: RestrictedResourceUsage | null;
  readonly taskRows: readonly TaskDisplayRow[];
  readonly visibleOwnerKeys: ReadonlySet<string>;
  readonly visibleKillKeys: ReadonlySet<string>;
  readonly active: boolean;
  readonly noResults: boolean;
}

interface RowActionTargetIndexInput {
  readonly owners: readonly OwnerResourceUsage[];
  readonly other: OtherResourceUsage | null;
  readonly defaultHostId: string | null;
  readonly visibleOwnerKeys: ReadonlySet<string>;
  readonly visibleKillKeys: ReadonlySet<string>;
  readonly searchQuery: string;
}

const NO_EXPANDED_PROCESSES: ReadonlySet<string> = new Set();

/**
 * Marks the panel body so `PopoverContent`'s `onInteractOutside` can tell an
 * interaction that really is outside from one Radix only reports that way
 * because the sort menu's own layer is on top. A DOM marker rather than a ref
 * handed down: the guard lives on the element's ANCESTOR, so a ref would have
 * to cross a component boundary as a prop, which nothing else here needs.
 */
const RESOURCE_MONITOR_PANEL_ATTRIBUTE = "data-resource-monitor-panel";
const RESOURCE_SEARCH_ATTRIBUTE = "data-resource-search";
const RESOURCE_NAVIGATION_KEY_ATTRIBUTE = "data-resource-navigation-key";
const RESOURCE_ACTION_KEY_ATTRIBUTE = "data-resource-action-key";
const RESOURCE_CONFIRMATION_ATTRIBUTE = "data-resource-confirmation";

// For process rows that can never expand (e.g. the host's single root process).
function noProcessToggle(): void {}

function resourceNavigationButtons(
  panel: HTMLDivElement,
): ReadonlyArray<HTMLButtonElement> {
  return Array.from(
    panel.querySelectorAll<HTMLButtonElement>(
      `button[${RESOURCE_NAVIGATION_KEY_ATTRIBUTE}]:not(:disabled)`,
    ),
  );
}

function moveResourceNavigationFocus(
  panel: HTMLDivElement,
  current: HTMLElement,
  direction: 1 | -1,
): boolean {
  const rows = resourceNavigationButtons(panel);
  if (rows.length === 0) return false;
  const currentIndex = rows.findIndex((row) => row === current);
  let nextIndex: number;
  if (currentIndex >= 0) {
    nextIndex = (currentIndex + direction + rows.length) % rows.length;
  } else {
    nextIndex = direction > 0 ? 0 : rows.length - 1;
  }
  rows[nextIndex]?.focus();
  return true;
}

function armResourceRowAction(
  panel: HTMLDivElement,
  navigationKey: string,
): boolean {
  const actionContainer = Array.from(
    panel.querySelectorAll<HTMLElement>(`[${RESOURCE_ACTION_KEY_ATTRIBUTE}]`),
  ).find(
    (element) =>
      element.getAttribute(RESOURCE_ACTION_KEY_ATTRIBUTE) === navigationKey,
  );
  const button = actionContainer?.querySelector<HTMLButtonElement>("button");
  if (button === undefined || button === null || button.disabled) return false;
  button.click();
  return true;
}

/**
 * Header trigger for the resource monitor, scoped to the host its own picker
 * selected.
 *
 * The scope is resolved HERE, above both the stream mount and the panel, and
 * re-provided as this subtree's `StreamRuntimeContext`. That one swap is what
 * re-targets the whole surface: `resources.subscribe` is a STREAM, so unlike
 * the usage popover (whose reads are unary RPCs behind `HostRuntimeContext`)
 * the transport that has to move is the streaming one. The unary context is
 * deliberately left alone — every mutation this panel fires already pins its
 * own transient client to the row's `hostId` (`resources.kill`,
 * `managedCommand.stop`), and the host directory the picker itself reads is
 * app-wide.
 *
 * `useScopedStreamBinding` returns null while the pick is the active host, or
 * while it has not resolved to its own client — in both cases the value below
 * falls back to the AMBIENT binding, which is exactly what this subtree read
 * before there was a picker at all.
 *
 * The provider is rendered unconditionally, and that is load-bearing rather
 * than tidiness: mounting it only when a scoped binding exists changes the
 * element type at this position the moment a pick resolves, so React would
 * unmount the whole subtree and take the popover's own `open` state with it —
 * closing the panel the instant a host was chosen from the picker inside it.
 */
export function ResourceMonitorPopover(props: ResourceMonitorPopoverProps) {
  // The resource stream mounts next to the trigger, so resolve its host here
  // rather than inside PopoverContent: the pick must follow while it is closed.
  const { scope, hasExplicitPick } = useWatchHostScope();
  const scopedStreamBinding = useScopedStreamBinding(scope);
  const ambientStreamBinding = use(StreamRuntimeContext);
  return (
    <StreamRuntimeContext.Provider
      value={scopedStreamBinding ?? ambientStreamBinding}
    >
      <ScopedResourceMonitorPopover
        trigger={props}
        claimsOpenAction={props.claimsOpenAction}
        scope={scope}
        hasExplicitPick={hasExplicitPick}
        streamBoundToScope={
          !hasExplicitPick ||
          scope.isViewingActive ||
          scopedStreamBinding !== null
        }
      />
    </StreamRuntimeContext.Provider>
  );
}

function ScopedResourceMonitorPopover(props: {
  readonly trigger: ResourceMonitorPopoverTrigger;
  readonly claimsOpenAction: boolean;
  readonly scope: HostScope;
  readonly hasExplicitPick: boolean;
  /** The provided stream client is the picked host's, not a fallback. */
  readonly streamBoundToScope: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  // See `ResourceMonitorPopoverOwnProps`: one slot, several possible mounts,
  // and an unregister that clears only its own handler. A mount that is not
  // the owner registers nothing rather than registering and hoping to lose the
  // race - its own `PopoverTrigger` still opens this panel on a click.
  const claimsOpenAction = props.claimsOpenAction;
  useEffect(() => {
    if (!claimsOpenAction) return;
    return registerDynamicActionHandler("app.resources.open", () => {
      setOpen(true);
    });
  }, [claimsOpenAction]);
  const scope = props.scope;
  // Which metrics the closed trigger draws, read from the layout rather than
  // from the readings: the numbers are the trigger's own to read, so this
  // wrapper does not re-render with every sample. A Compact header form draws
  // CPU whatever Metrics says.
  const selectedMetrics = shownResourceMetrics(
    useRegionValues("resourceMonitor"),
  );
  const drawsMetrics =
    selectedMetrics.length > 0 ||
    (props.trigger.trigger === "header-button" &&
      isCompactForm(props.trigger.form));

  // A closed trigger keeps the stream only while it draws live readings: the
  // status bar's segment, or the header button in a form that prints them
  // (every form but the glyph and the tile, which are a bare icon). So is any
  // form with every metric switched off - closed, they show nothing the
  // stream feeds, so it opens with the panel and closes with it rather than
  // ticking in the background for numbers nobody sees. The registry is
  // lease-counted, so one trigger letting go leaves another's lease alone.
  const streamWhileClosed =
    drawsMetrics && triggerPrintsReadings(props.trigger);

  return (
    <>
      {/* Held out of the tree entirely under an unresolved pick, rather than
          mounted and ignored: this mount OPENS a stream, and one opened on the
          ambient host would be sampling processes on a machine nobody asked
          about — and would then have to be disowned by every reader below. */}
      {props.streamBoundToScope && (open || streamWhileClosed) ? (
        <GlobalResourcesStreamMount interactive={open} />
      ) : null}
      <Popover open={open} onOpenChange={setOpen}>
        {props.trigger.trigger === "header-button" ? (
          <ResourceMonitorHeaderButton
            trigger={props.trigger}
            scope={scope}
            hasExplicitPick={props.hasExplicitPick}
          />
        ) : (
          // No tooltip wrapper: a custom trigger is a readout, not a glyph, so
          // it already says what the icon button needed a hover to say - and
          // the status bar's segment carries per-metric tooltips of its own
          // that a wrapper here would compete with.
          <PopoverTrigger asChild>{props.trigger.triggerNode}</PopoverTrigger>
        )}

        {open ? (
          <ResourceMonitorContent
            searchQuery={searchQuery}
            onSearchQueryChange={setSearchQuery}
            onClose={() => setOpen(false)}
            scope={scope}
            hasExplicitPick={props.hasExplicitPick}
            streamBoundToScope={props.streamBoundToScope}
            contentSide={
              props.trigger.trigger === "header-button"
                ? "bottom"
                : props.trigger.contentSide
            }
          />
        ) : null}
      </Popover>
    </>
  );
}

/**
 * The header button: the one trigger that draws the numbers this popover
 * owns, so the one part of it that re-renders with each sample.
 */
function ResourceMonitorHeaderButton(props: {
  readonly trigger: Extract<
    ResourceMonitorPopoverTrigger,
    { readonly trigger: "header-button" }
  >;
  readonly scope: HostScope;
  readonly hasExplicitPick: boolean;
}) {
  const placement = useColumnOverlayPlacement("foot");
  const chord = useBindingForAction("app.resources.open");
  const { scope, trigger } = props;
  // Every source under it is a store or context read, so the icon button pays
  // nothing for asking.
  const { views, cpuPercent } = useStatusBarResourceMetrics({
    hostId: scope.hostId,
    hostLabel: scope.hostLabel,
    hasExplicitPick: props.hasExplicitPick,
    // The shell is counted only where a reading is drawn. A bare icon form
    // (glyph, tile) prints nothing from these views while closed, and the
    // shell sampler is an IPC round trip a second for the life of the mount,
    // so those forms must not start it - the same reason `streamWhileClosed`
    // keeps the host stream shut for them. Open, the panel samples the shell
    // itself.
    watchesThisMachine:
      readingShowsLocalDesktop(scope) && printsReadings(trigger.form),
    compact: isCompactForm(trigger.form),
  });
  const tooltipLabel = resourceTooltipLabel(
    scope,
    props.hasExplicitPick,
    trigger,
    views.find((view) => view.metric === "cpu") ?? null,
  );
  const tooltip =
    chord === null
      ? tooltipLabel
      : `${tooltipLabel} (${formatChordForDisplay(chord)})`;
  return (
    <TooltipWrapper
      // The host belongs in the label only when it is NOT the obvious one.
      // Naming the active host on every hover would train people to ignore
      // the one case the words exist for.
      label={tooltip}
      side={placement?.side ?? "top"}
      sideOffset={6}
      align={placement?.align}
    >
      <PopoverTrigger asChild>
        <Button
          type="button"
          data-testid="resource-monitor-header-button"
          {...readingButtonLook(trigger.form, views, cpuPercent)}
        />
      </PopoverTrigger>
    </TooltipWrapper>
  );
}

/**
 * Owns the resource monitor's row-action + multi-select state. Groups selected
 * kill targets by host and merges their pids into one `resources.kill` per
 * host, so a bulk kill is one RPC per host rather than one per row. The host
 * validates every pid against its live tracked set, so an already-dead pid is
 * harmless. Shells are stopped one call each: `managedCommand.stop` names a
 * single command and is idempotent, so a shell already on its way down costs
 * nothing.
 */
function sameResourceKeySet(
  left: ReadonlySet<string>,
  right: ReadonlySet<string>,
): boolean {
  return left.size === right.size && [...left].every((key) => right.has(key));
}

function useResourceRowActions(
  // Keys of every row currently rendered as actionable. Selection is pruned
  // against this LIVE set at read time (never via an effect), so a selected
  // process that exits on its own stops counting the moment its row drops
  // out of the projection.
  liveKeys: ReadonlySet<string>,
  // Top-level targets (owner rows + Other roots) for "Select all".
  // Deliberately excludes descendant process rows: acting on an owner already
  // takes its whole tree, and counting children would double-count.
  topLevelTargets: ReadonlyMap<string, RowActionTarget>,
): {
  readonly api: ResourceRowActionApi;
  readonly selectionMode: boolean;
  readonly selectedCount: number;
  readonly selectedStopCount: number;
  readonly selectedKillCount: number;
  readonly allVisibleSelected: boolean;
  readonly enterSelection: () => void;
  readonly cancelSelection: () => void;
  readonly selectAllVisible: () => void;
  readonly deselectAllVisible: () => void;
  readonly clearSelection: () => void;
  readonly runSelected: () => void;
  readonly isPending: boolean;
} {
  const killMutation = useResourcesKill();
  const stopMutation = useManagedCommandStop();
  const stopAgentMutation = useStopTerminalOwner();
  const killPids = killMutation.mutate;
  const stopShell = stopMutation.mutate;
  const stopAgent = stopAgentMutation.mutate;
  const [selectionMode, setSelectionMode] = useState(false);
  const [selected, setSelected] = useState<
    ReadonlyMap<string, RowActionTarget>
  >(() => new Map());
  const [previousLiveKeys, setPreviousLiveKeys] =
    useState<ReadonlySet<string>>(liveKeys);
  const liveSelected = new Map(
    [...selected].filter(([key]) => liveKeys.has(key)),
  );
  if (!sameResourceKeySet(liveKeys, previousLiveKeys)) {
    setPreviousLiveKeys(liveKeys);
    if (liveSelected.size !== selected.size) setSelected(liveSelected);
  }
  const runTargets = (targets: readonly RowActionTarget[]): void => {
    const pidsByHost = new Map<string, number[]>();
    for (const target of targets) {
      if (target.kind === "stop") {
        stopShell({
          hostId: target.hostId,
          epicId: target.epicId,
          commandId: target.commandId,
          chat: null,
        });
        continue;
      }
      if (target.kind === "stopAgent") {
        // One call per session, like the shells and unlike the kills: the pid
        // merge below exists because `resources.kill` takes a LIST, and
        // `terminal.kill` names exactly one session. It is idempotent, so an
        // agent already on its way down costs nothing.
        stopAgent({ hostId: target.hostId, sessionId: target.sessionId });
        continue;
      }
      const existing = pidsByHost.get(target.hostId) ?? [];
      existing.push(...target.pids);
      pidsByHost.set(target.hostId, existing);
    }
    for (const [hostId, pids] of pidsByHost) {
      if (pids.length > 0) killPids({ hostId, pids });
    }
  };
  const isPending =
    killMutation.isPending ||
    stopMutation.isPending ||
    stopAgentMutation.isPending;
  const api: ResourceRowActionApi = {
    selectionMode,
    isSelected: (key) => liveSelected.has(key),
    toggleSelection: (target) =>
      setSelected((prev) => {
        const next = new Map(prev);
        if (next.has(target.key)) next.delete(target.key);
        else next.set(target.key, target);
        return next;
      }),
    runOne: (target) => runTargets([target]),
    isPending,
  };
  const selectedStopCount = [...liveSelected.values()].filter(
    isStopTarget,
  ).length;
  return {
    api,
    selectionMode,
    selectedCount: liveSelected.size,
    selectedStopCount,
    selectedKillCount: liveSelected.size - selectedStopCount,
    allVisibleSelected:
      topLevelTargets.size > 0 &&
      [...topLevelTargets.keys()].every((key) => liveSelected.has(key)),
    enterSelection: () => setSelectionMode(true),
    cancelSelection: () => {
      setSelectionMode(false);
      setSelected(new Map());
    },
    selectAllVisible: () => setSelected(new Map(topLevelTargets)),
    deselectAllVisible: () => setSelected(new Map()),
    clearSelection: () => setSelected(new Map()),
    runSelected: () => {
      runTargets([...liveSelected.values()]);
      setSelectionMode(false);
      setSelected(new Map());
    },
    isPending,
  };
}

interface SelectionActionCopy {
  readonly text: string;
  readonly ariaLabel: string;
  readonly destructive: boolean;
}

function countedNoun(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

/**
 * What the bulk action button says. A mixed selection has to name BOTH verbs:
 * the button would otherwise promise one act and perform another on half the
 * rows. A shells-only selection also drops the destructive styling, because
 * stopping a shell destroys nothing - it stays listed and restartable.
 */
function selectionActionCopy(
  stopCount: number,
  killCount: number,
): SelectionActionCopy {
  if (stopCount === 0) {
    return {
      text: killCount > 0 ? `Kill ${killCount}` : "Kill",
      ariaLabel: `Kill ${killCount} selected`,
      destructive: true,
    };
  }
  if (killCount === 0) {
    return {
      text: `Stop ${stopCount}`,
      ariaLabel: `Stop ${stopCount} selected`,
      destructive: false,
    };
  }
  return {
    text: `Stop ${stopCount} · Kill ${killCount}`,
    // "item", not "shell": since terminal owners stop too, a mixed selection's
    // stop half can be shells, agents or both, and naming one of them would
    // describe the wrong rows to the reader who cannot see the selection.
    ariaLabel: `Stop ${countedNoun(stopCount, "item", "items")}, kill ${countedNoun(killCount, "process", "processes")}`,
    destructive: true,
  };
}

/**
 * The popover surface: the host picker row, then either the panel or the
 * reason there isn't one.
 *
 * The sort menu's open flag lives HERE rather than with the control it belongs
 * to because `PopoverContent`'s `onInteractOutside` reads it, and that handler
 * cannot be pushed down past the element it guards. The panel itself is found
 * by DOM marker instead (`RESOURCE_MONITOR_PANEL_ATTRIBUTE`).
 */
function ResourceMonitorContent(props: {
  readonly searchQuery: string;
  readonly onSearchQueryChange: (value: string) => void;
  readonly onClose: () => void;
  readonly scope: HostScope;
  readonly hasExplicitPick: boolean;
  /** The provided stream client is the picked host's, not a fallback. */
  readonly streamBoundToScope: boolean;
  readonly contentSide: "top" | "bottom";
}) {
  const placement = useColumnOverlayPlacement("foot");
  const [sortMenuOpen, setSortMenuOpen] = useState(false);
  const scope = props.scope;
  // The picker earns its row once there is a choice to make. One host means one
  // possible answer, and a control whose only outcome is the state you are
  // already in is chrome. The `vanished` exception is not a choice but a way
  // OUT: a pick that no longer resolves must never leave someone stranded on a
  // notice with the only control that could clear it hidden.
  const showHostPicker =
    scope.hosts.length > 1 || scope.vanishedHostId !== null;
  // Everything below reads through this subtree's stream binding, and a PICK
  // that is not `ready` did not produce one - so every process, every total and
  // every kill target would describe the AMBIENT host under the name this
  // header just printed.
  //
  // Gated on there being a pick at all, because without one the ambient host is
  // not a substitution for anything: it is the host this surface has always
  // reported, and blanking it on a routine blip would take a working monitor
  // away from every single-host user for a picker they never opened.
  const scopeUnusable =
    props.hasExplicitPick && !isHostScopeUsable(scope.status);
  // A reachable host whose stream cannot serve this subscription is a THIRD
  // outcome, and it is terminal: nothing will ever attribute a usable global
  // projection to this machine, whether because the mount declined to acquire
  // or because the stream it did open negotiated a version too old to carry
  // one. Only checked while watching another host — following the active one,
  // an old host still has the per-epic fallback, which is genuinely its data.
  //
  // Gated on the stream actually being BOUND to the pick, because the pre-check
  // half of this verdict is read from whichever client the context is serving.
  // While a pick's own binding is unresolved (still dialling, or backing off
  // after a close) that is the AMBIENT one, and an old ambient host would have
  // us report the picked machine as outdated on evidence collected from a
  // different computer entirely. Unbound, we have not asked this host anything
  // yet. The stream half carries its own, stricter attribution check, since the
  // registry entry it reads is a singleton that can outlive a swap.
  const resourcesUnsupported = useGlobalResourcesUnsupported(scope.hostId);
  const streamIncompatible =
    props.streamBoundToScope &&
    watchesNamedHost(scope, props.hasExplicitPick) &&
    resourcesUnsupported;

  return (
    <PopoverContent
      align={placement?.align ?? "end"}
      side={placement?.side ?? props.contentSide}
      sideOffset={8}
      collisionPadding={12}
      role="dialog"
      aria-label="Resources"
      layout="panel"
      className="w-[min(92vw,34rem)]"
      onOpenAutoFocus={(event) => event.preventDefault()}
      // Keep the panel open when focus moves elsewhere (switching tabs, a task
      // finishing load and autofocusing its content, a terminal grabbing
      // focus). Only a genuine outside pointer click or Escape should dismiss
      // it; those go through onPointerDownOutside / onEscapeKeyDown, not here.
      onFocusOutside={(event) => event.preventDefault()}
      // Radix owns a document-level Escape listener, so the inline row
      // confirmation cannot protect the containing popover through React event
      // propagation alone. Keep the popover mounted while that confirmation
      // consumes Escape and restores focus to its row.
      onEscapeKeyDown={(event) => {
        const activeElement = document.activeElement;
        if (
          activeElement instanceof Element &&
          activeElement.closest(`[${RESOURCE_CONFIRMATION_ATTRIBUTE}]`) !== null
        ) {
          event.preventDefault();
        }
      }}
      onInteractOutside={(event) => {
        const target = event.target;
        // The host switcher's own list is a nested Radix popover, so it portals
        // OUTSIDE this content and every click in it reads as an interaction
        // outside. Without this, opening the picker closed the surface the
        // picker exists to scope, and no host could ever be chosen. Shared with
        // every other container that embeds it.
        if (
          target instanceof Element &&
          isHostSwitcherListInteraction(target)
        ) {
          event.preventDefault();
          return;
        }
        if (!sortMenuOpen) return;
        if (!(target instanceof Element)) return;
        if (target.closest(`[${RESOURCE_MONITOR_PANEL_ATTRIBUTE}]`) !== null) {
          event.preventDefault();
        }
      }}
    >
      {showHostPicker ? (
        <ResourceMonitorHostPickerRow scope={scope} onClose={props.onClose} />
      ) : null}
      <ResourceMonitorBody
        searchQuery={props.searchQuery}
        onSearchQueryChange={props.onSearchQueryChange}
        onClose={props.onClose}
        scope={scope}
        hasExplicitPick={props.hasExplicitPick}
        scopeUnusable={scopeUnusable}
        streamIncompatible={streamIncompatible}
        sortMenuOpen={sortMenuOpen}
        onSortMenuOpenChange={setSortMenuOpen}
      />
    </PopoverContent>
  );
}

/**
 * Which of the card's three mutually exclusive bodies is showing. Split out so
 * the choice reads as the ordered set of questions it is — can this scope be
 * read at all, then can its host serve this stream, then show it — rather than
 * as nested ternaries in the middle of the card.
 *
 * The order matters: an unreachable host has no negotiated stream to judge, so
 * asking about compatibility first would report an old host as merely offline.
 */
function ResourceMonitorBody(props: {
  readonly searchQuery: string;
  readonly onSearchQueryChange: (value: string) => void;
  readonly onClose: () => void;
  readonly scope: HostScope;
  readonly hasExplicitPick: boolean;
  readonly scopeUnusable: boolean;
  readonly streamIncompatible: boolean;
  readonly sortMenuOpen: boolean;
  readonly onSortMenuOpenChange: (open: boolean) => void;
}) {
  if (props.scopeUnusable) {
    return <ResourceMonitorHostUnavailableNotice scope={props.scope} />;
  }
  if (props.streamIncompatible) {
    return <ResourceMonitorHostIncompatibleNotice scope={props.scope} />;
  }
  return (
    <ResourceMonitorPanel
      searchQuery={props.searchQuery}
      onSearchQueryChange={props.onSearchQueryChange}
      onClose={props.onClose}
      scope={props.scope}
      hasExplicitPick={props.hasExplicitPick}
      sortMenuOpen={props.sortMenuOpen}
      onSortMenuOpenChange={props.onSortMenuOpenChange}
    />
  );
}

/**
 * The host row above the panel: which machine's processes this surface is
 * reporting. It heads the whole card rather than sitting inside the list,
 * because it scopes every section in it - the host app, the task trees and the
 * Other roots alike.
 *
 * `HostSwitcher` is Settings' picker, reused rather than re-skinned, on the
 * same terms as the usage popover's row: the two surfaces answer different
 * questions (administer vs. watch) but the rows answer the same one - which
 * machine is this, can I reach it, which one is active - and a second picker
 * over one concept is how two vocabularies for it start.
 */
function ResourceMonitorHostPickerRow(props: {
  readonly scope: HostScope;
  readonly onClose: () => void;
}) {
  const { openSettings } = useSystemTabModalActions();
  // The registry list this picker renders is served by a NON-polling observer;
  // the Settings sidebar is normally the surface that opts the window into the
  // liveness poll. When this popover is the only host-list surface mounted, a
  // row would otherwise keep an Online dot from the last registry DTO until
  // something else happened to refetch - so this picker carries the same opt-in
  // for exactly as long as it is on screen.
  useRegisteredHostsPollLiveness();
  const scope = props.scope;
  return (
    // Full-bleed on purpose: the strip's own edges ARE the card's, so the
    // picker's list can drop from it at exactly the card's width. Padding here
    // would inset the trigger, and with it the list anchored to the trigger,
    // leaving a few pixels of card showing down both sides of the open list.
    <div
      className="flex shrink-0 items-center border-b"
      data-testid="resource-monitor-host-picker-row"
    >
      <HostSwitcher
        hosts={scope.hosts}
        selected={scope.host}
        activeHostId={scope.activeHostId}
        onSelect={scope.setHostId}
        refusalByHostId={NO_HOST_OPTION_REFUSALS}
        inertExceptHostId={null}
        // Managing hosts - adding, renaming, updating, removing - is Settings'
        // job, with its own dialogs and failure states; this popover watches
        // processes. So the list ends in one link to where that work already
        // lives, rather than a second copy of one verb from it.
        action={{
          kind: "manage-hosts",
          onSelect: () => {
            props.onClose();
            carryViewedHostIntoSettingsScope(scope.hostId);
            // Named rather than left null: an Overview already open on
            // another tab comes back to Updates, as every host link does.
            openSettings({
              section: "host",
              resetToGeneral: false,
              tab: "updates",
              draft: null,
              hostId: null,
            });
          },
        }}
        surface="panel-header"
        intent="view"
        consequence={null}
        disabled={false}
        isLoading={scope.isLoading}
        listsFailed={scope.listsFailed}
        accountHasHost={false}
        onRetryLists={scope.retryLists}
        updateViewForHost={null}
        composer={null}
        environmentLabelForHost={null}
      />
    </div>
  );
}

/**
 * Why this surface is showing nothing rather than showing the active host's
 * processes under another host's name. Each branch names the remedy it has,
 * because the three states differ in exactly that: `vanished` needs the pick
 * dropped, `unreachable` needs the machine back, `connecting` needs a moment.
 */
function ResourceMonitorHostUnavailableNotice(props: {
  readonly scope: HostScope;
}) {
  const scope = props.scope;
  if (scope.status === "connecting") {
    return (
      <div
        className="flex items-center justify-center gap-2 px-3.5 py-8 text-ui-sm text-muted-foreground"
        data-testid="resource-monitor-host-connecting"
      >
        <MutedAgentSpinner />
        Finding {scope.hostLabel}…
      </div>
    );
  }
  return (
    <div
      role="status"
      className="flex flex-col items-center gap-2 px-6 py-8 text-center"
      data-testid="resource-monitor-host-unavailable"
    >
      <p className="max-w-[40ch] text-ui-sm font-medium text-foreground">
        {scope.status === "vanished"
          ? `${scope.hostLabel} is no longer connected`
          : `Can't reach ${scope.hostLabel}`}
      </p>
      <p className="max-w-[40ch] text-ui-sm text-muted-foreground">
        {scope.status === "vanished"
          ? "It was removed or signed out, so its processes can't be read."
          : "Process trees are streamed from the host itself, so they're unavailable while it's offline."}
      </p>
      <ShowActiveHost scope={scope} />
    </div>
  );
}

/** Back to the active host, drawn only while there is one to show. */
function ShowActiveHost(props: { readonly scope: HostScope }) {
  if (props.scope.activeHost === null) return null;
  return (
    <button
      type="button"
      onClick={props.scope.returnToActive}
      className="rounded-md px-1 py-0.5 text-ui-sm text-primary transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      data-testid="resource-monitor-host-return-to-active"
    >
      Show the active host
    </button>
  );
}

/**
 * A host that is reachable, answering, and simply too old to stream its
 * processes to this window.
 *
 * It gets its own notice rather than the waiting copy because the difference is
 * whether anything is coming: `unreachable` may recover on its own, but a host
 * that did not negotiate the global subscription will not start, and a spinner
 * over that says something untrue for as long as the pick stands. The remedy is
 * named for the same reason — it is an action on the other machine, not
 * something this window can retry.
 */
function ResourceMonitorHostIncompatibleNotice(props: {
  readonly scope: HostScope;
}) {
  const scope = props.scope;
  return (
    <div
      role="status"
      className="flex flex-col items-center gap-2 px-6 py-8 text-center"
      data-testid="resource-monitor-host-incompatible"
    >
      <p className="max-w-[40ch] text-ui-sm font-medium text-foreground">
        {scope.hostLabel} can&apos;t report its processes
      </p>
      <p className="max-w-[40ch] text-ui-sm text-muted-foreground">
        It&apos;s running an older Traycer host, which doesn&apos;t stream
        resource usage. Update it to see its processes here.
      </p>
      <ShowActiveHost scope={scope} />
    </div>
  );
}

/**
 * What "nothing here yet" means, which differs by who is being watched.
 *
 * Under a pick this covers a host whose stream has not been attributed to it
 * yet: the transport is still resolving, or a swap left the projection still
 * naming the machine we just stopped watching. Naming the machine keeps that
 * honest instead of implying data is on its way from a host this window is not
 * actually reading. A host that will NEVER be attributed — one too old to serve
 * a global stream — is not one of these: it gets a terminal notice rather than
 * a wait that cannot end (`ResourceMonitorHostIncompatibleNotice`).
 */
function resourceMonitorWaitingCopy(
  scope: HostScope,
  hasExplicitPick: boolean,
): string {
  return watchesNamedHost(scope, hasExplicitPick)
    ? `Waiting for ${scope.hostLabel}…`
    : "Waiting for resource data.";
}

/**
 * What stands where the readings go before any arrive. Following the app
 * with no computer serving while Traycer cloud does, none is on its way, so
 * the panel offers a computer instead of a wait.
 */
function ResourceMonitorNoReading(props: {
  readonly scope: HostScope;
  readonly hasExplicitPick: boolean;
}): ReactNode {
  const computerNeeded = useServedByCloud() && !props.hasExplicitPick;
  if (computerNeeded) {
    return (
      <div className="mt-3">
        <ComputerNeededState testId="resource-monitor-computer-needed" />
      </div>
    );
  }
  return (
    <div className="mt-4 text-ui-xs text-muted-foreground">
      {resourceMonitorWaitingCopy(props.scope, props.hasExplicitPick)}
    </div>
  );
}

/**
 * Whether this surface is reporting a machine the user NAMED — the question
 * every "are we watching someone else" branch actually wants answered.
 *
 * `isViewingActive` cannot answer it. It is `isFollowing`, which requires a
 * RESOLVED host, so it reads false throughout the cold-start window before the
 * host lists reply — during which there is no pick, nothing is named on screen,
 * and treating the surface as if it were watching another machine blanks a
 * working monitor and can accuse the ambient host of being unable to report.
 * The pick is what the person did; `isViewingActive` is a fact about lists that
 * happens to correlate once they load.
 *
 * The second half stands because naming the active host on a surface already
 * following it is noise — but it is only ever consulted once a pick exists.
 */
function watchesNamedHost(scope: HostScope, hasExplicitPick: boolean): boolean {
  return hasExplicitPick && !scope.isViewingActive;
}

// Host CPU denominator; desktop rows retain their explicitly named native share.
const ResourceCpuAppContext = createContext<AppResourceUsage | null>(null);

/**
 * The panel itself, mounted only once the surface is bound to the host it
 * names. Split from `ResourceMonitorContent` so the reads below are not
 * mounted at all under an unusable scope.
 */
function ResourceMonitorPanel(props: {
  readonly searchQuery: string;
  readonly onSearchQueryChange: (value: string) => void;
  readonly onClose: () => void;
  readonly scope: HostScope;
  readonly hasExplicitPick: boolean;
  readonly sortMenuOpen: boolean;
  readonly onSortMenuOpenChange: (open: boolean) => void;
}) {
  // This panel unmounts on every close, so the ordering is held by the store -
  // see `resource-monitor-store.ts`.
  const sortOption = useResourceMonitorStore((state) => state.sortOption);
  const setSortOption = useResourceMonitorStore((state) => state.setSortOption);
  const searchQuery = props.searchQuery;
  const scope = props.scope;
  const sortMenuOpen = props.sortMenuOpen;
  const setSortMenuOpen = props.onSortMenuOpenChange;
  const [expandedOwners, setExpandedOwners] = useState<Set<string>>(
    () => new Set(),
  );
  const [expandedProcesses, setExpandedProcesses] = useState<Set<string>>(
    () => new Set(),
  );
  const panelRef = useRef<HTMLDivElement | null>(null);
  const sortTriggerRef = useRef<HTMLButtonElement | null>(null);
  const dismissingSortMenuRef = useRef(false);
  const streamedProjection = useGlobalResourceProjection();
  // `true`, not the scope: this panel is mounted only while it is OPEN, and it
  // shows both scopes' readings at once — the shell row is drawn beside the
  // host tree, not instead of it.
  const localDesktopApp = useDesktopAppResourceUsage(true);
  const reading = resolveResourceMonitorHostReading({
    scope,
    hasExplicitPick: props.hasExplicitPick,
    streamed: streamedProjection,
    localDesktopApp,
  });
  const defaultHostId = reading.killHostId;
  const projection = reading.projection;
  const desktopApp = reading.desktopApp;
  const resourcesVersion = useStreamMethodSchemaVersion("resources.subscribe");
  const { tasks } = useCloudEpicTasksQuery(undefined, { enabled: true });
  const canvas = useResourceCanvasSnapshot();
  const navigate = useNavigate();
  const navigateNested = useEpicNestedFocusNavigation();
  const desktopNestedFocusEnabled = useHistoryNavAvailable();
  const activePathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const activeEpicId = readActiveEpicIdFromPath(activePathname);
  const activeTabId = readActiveEpicTabIdFromPath(activePathname);
  const supportsHostTree = resourcesSubscribeV12Supported(resourcesVersion);
  // A string: memoizing it would buy no referential stability, and every
  // consumer below compares it by value.
  const memoryMetric = selectResourceMemoryMetric(
    hostTreeVisibleProjection(projection, supportsHostTree),
    desktopApp !== null,
  );
  const summary = useMemo(
    () =>
      combineHeadlineResourceSummary({
        hostTree: supportsHostTree ? projection.hostTree : null,
        app: projection.app,
        owners: projection.owners,
        desktopApp,
        memoryMetric,
      }),
    [
      desktopApp,
      projection.app,
      projection.hostTree,
      projection.owners,
      supportsHostTree,
      memoryMetric,
    ],
  );

  const tombstoneEvidence = usePlainTerminalTombstoneEvidence();
  const canvasIndex = useMemo(() => {
    // Not read by the builder directly - it is the Query-side input the
    // builder's tombstone gate reads, so the index has to re-derive with it.
    void tombstoneEvidence;
    return buildCanvasResourceIndex(canvas);
  }, [canvas, tombstoneEvidence]);
  // The live epic projection is what says an agent row EXISTS (and what it is
  // called): the canvas's own record list only ever holds what this window
  // created, so an agent created by another window, device or agent would
  // otherwise render as a dead, unlinked row.
  const liveAgentRefs = useMemo(
    () => collectLiveAgentRefs(projection.entries),
    [projection.entries],
  );
  const liveAgents = useRegisteredEpicLiveAgents(liveAgentRefs);
  const liveAgentByOwner = useMemo(
    () => indexLiveAgentsByOwner(liveAgentRefs, liveAgents),
    [liveAgentRefs, liveAgents],
  );
  const recordByOwner = useMemo(
    () => buildRecordByOwner(canvas, liveAgentByOwner),
    [canvas, liveAgentByOwner],
  );
  const titleKindByOwner = useMemo(
    () =>
      new Map(
        [...liveAgentByOwner].map(([key, live]): [string, ChatTitleKind] => [
          key,
          live.agent.titleKind,
        ]),
      ),
    [liveAgentByOwner],
  );
  const epicTitleById = useMemo(() => buildEpicTitleById(tasks), [tasks]);
  const taskRows = useMemo(
    () =>
      buildTaskRows({
        entries: projection.entries,
        canvas,
        canvasIndex,
        recordByOwner,
        titleKindByOwner,
        epicTitleById,
        sortOption,
        memoryMetric,
      }),
    [
      canvas,
      canvasIndex,
      epicTitleById,
      projection.entries,
      recordByOwner,
      titleKindByOwner,
      sortOption,
      memoryMetric,
    ],
  );
  const liveOwnerTitleByKey = useMemo(
    () =>
      new Map(
        [...liveAgentByOwner].map(([key, live]): [string, string | null] => [
          key,
          live.agent.title,
        ]),
      ),
    [liveAgentByOwner],
  );
  const search = useMemo(
    () =>
      buildResourceSearchProjection({
        desktopApp,
        hostApp: projection.app,
        other: supportsHostTree ? projection.other : null,
        restricted: projection.restricted,
        taskRows,
        liveOwnerTitleByKey,
        searchQuery,
        expandedOwners,
      }),
    [
      desktopApp,
      expandedOwners,
      projection.app,
      projection.other,
      projection.restricted,
      liveOwnerTitleByKey,
      searchQuery,
      supportsHostTree,
      taskRows,
    ],
  );
  const actionTargetIndex = useMemo(
    () =>
      buildRowActionTargetIndex({
        owners: projection.owners,
        other: search.other,
        defaultHostId,
        visibleOwnerKeys: search.visibleOwnerKeys,
        visibleKillKeys: search.visibleKillKeys,
        searchQuery,
      }),
    [
      defaultHostId,
      projection.owners,
      search.other,
      search.visibleKillKeys,
      search.visibleOwnerKeys,
      searchQuery,
    ],
  );
  const rowActions = useResourceRowActions(
    actionTargetIndex.live,
    actionTargetIndex.topLevel,
  );
  const selectionCopy = selectionActionCopy(
    rowActions.selectedStopCount,
    rowActions.selectedKillCount,
  );
  const updateSearchQuery = (value: string): void => {
    rowActions.clearSelection();
    props.onSearchQueryChange(value);
  };

  const toggleOwner = (key: string): void => {
    setExpandedOwners((previous) => {
      const next = new Set(previous);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  };

  const toggleProcess = (key: string): void => {
    setExpandedProcesses((previous) => {
      const next = new Set(previous);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  };

  const openOwner = (row: OwnerDisplayRow): void => {
    const opened = openResourceOwner({
      row,
      canvas,
      epicTitleById,
      navigate,
      navigateNested,
      activeEpicId,
      activeTabId,
      desktopNestedFocusEnabled,
    });
    if (opened) props.onClose();
  };

  const dismissSortMenuFromPanelClick = (
    event: PointerEvent<HTMLDivElement>,
  ): void => {
    if (!sortMenuOpen) return;
    if (!(event.target instanceof Node)) return;
    if (sortTriggerRef.current?.contains(event.target) === true) return;

    dismissingSortMenuRef.current = true;
    setSortMenuOpen(false);
    event.preventDefault();
    event.stopPropagation();
  };

  const swallowDismissedSortMenuClick = (
    event: MouseEvent<HTMLDivElement>,
  ): void => {
    if (!dismissingSortMenuRef.current) return;

    dismissingSortMenuRef.current = false;
    event.preventDefault();
    event.stopPropagation();
  };

  const handlePanelKeyDown = (
    event: ReactKeyboardEvent<HTMLDivElement>,
  ): void => {
    handleResourcePanelKeyDown(event, panelRef.current);
  };

  return (
    <ResourceCpuAppContext value={projection.app}>
      <div
        ref={panelRef}
        {...{ [RESOURCE_MONITOR_PANEL_ATTRIBUTE]: "" }}
        className="flex min-h-0 min-w-0 flex-1 flex-col"
        onPointerDownCapture={dismissSortMenuFromPanelClick}
        onClickCapture={swallowDismissedSortMenuClick}
        onKeyDownCapture={handlePanelKeyDown}
      >
        <div className="shrink-0 border-b border-border/60 px-3.5 pb-3 pt-3">
          <div className="flex items-center justify-between gap-3">
            <h4 className="min-w-0 flex-1 truncate text-ui-sm font-medium text-foreground">
              Resources
            </h4>
            <div className="flex shrink-0 items-center gap-1">
              {rowActions.selectionMode ? (
                // Selection mode replaces the header controls wholesale (the
                // sort dropdown included), mirroring the chat navigator's
                // Select all / Cancel / destructive-action toolbar.
                <div className="flex items-center gap-0.5">
                  <SelectAllToggle
                    allSelected={rowActions.allVisibleSelected}
                    onSelectAll={rowActions.selectAllVisible}
                    onDeselectAll={rowActions.deselectAllVisible}
                  />
                  <Button
                    type="button"
                    variant="muted"
                    size="xs"
                    className="h-6"
                    aria-label="Cancel selection"
                    onClick={rowActions.cancelSelection}
                  >
                    <X className="mr-1 size-3.5" />
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    variant={
                      selectionCopy.destructive ? "destructive-ghost" : "muted"
                    }
                    size="xs"
                    className="h-6"
                    disabled={
                      rowActions.selectedCount === 0 || rowActions.isPending
                    }
                    aria-label={selectionCopy.ariaLabel}
                    onClick={rowActions.runSelected}
                  >
                    {selectionCopy.text}
                    {rowActions.isPending ? (
                      <AgentSpinningDots
                        className="ml-1"
                        testId={undefined}
                        variant={undefined}
                      />
                    ) : null}
                  </Button>
                </div>
              ) : (
                <>
                  <Button
                    type="button"
                    variant="muted"
                    size="icon-sm"
                    aria-label="Select processes to kill"
                    onClick={rowActions.enterSelection}
                  >
                    <ListChecks className="size-3.5" />
                  </Button>
                  <DropdownMenu
                    modal={false}
                    open={sortMenuOpen}
                    onOpenChange={setSortMenuOpen}
                  >
                    <DropdownMenuTrigger asChild>
                      <button
                        ref={sortTriggerRef}
                        type="button"
                        className="flex h-6 items-center gap-1 rounded-sm px-1.5 text-ui-xs text-muted-foreground transition-colors hover:bg-foreground/8 hover:text-foreground"
                        aria-label="Sort resource rows"
                      >
                        <ArrowDownNarrowWide className="size-3.5" />
                        <span>{SORT_LABELS[sortOption]}</span>
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-40">
                      <DropdownMenuRadioGroup
                        value={sortOption}
                        onValueChange={(value) => {
                          if (isResourceSortOption(value)) setSortOption(value);
                        }}
                      >
                        <DropdownMenuRadioItem value="memory">
                          Memory
                        </DropdownMenuRadioItem>
                        <DropdownMenuRadioItem value="cpu">
                          CPU
                        </DropdownMenuRadioItem>
                        <DropdownMenuRadioItem value="name">
                          Name
                        </DropdownMenuRadioItem>
                        <DropdownMenuRadioItem value="tab">
                          Tab order
                        </DropdownMenuRadioItem>
                      </DropdownMenuRadioGroup>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </>
              )}
            </div>
          </div>

          <ResourceSearchInput
            value={searchQuery}
            onChange={updateSearchQuery}
          />

          {summary === null ? (
            <ResourceMonitorNoReading
              scope={scope}
              hasExplicitPick={props.hasExplicitPick}
            />
          ) : (
            <>
              <div className="mt-3 grid grid-cols-3 divide-x divide-border/50">
                <HostCpuShareMetric app={projection.app} summary={summary} />
                <MetricBlock
                  label={resourceMemoryLabel(memoryMetric, desktopApp !== null)}
                  value={
                    summary.memoryBytes === null
                      ? null
                      : formatMemoryBytes(summary.memoryBytes)
                  }
                  detail={
                    <MemoryMetricDetail
                      summary={summary}
                      metric={memoryMetric}
                      includesDesktopWorkingSet={desktopApp !== null}
                    />
                  }
                />
                <HostRamShareMetric app={projection.app} summary={summary} />
              </div>
              <HostRamShareBar app={projection.app} summary={summary} />
            </>
          )}
        </div>

        <div className="min-h-0 max-h-[min(58vh,36rem)] flex-1 overflow-y-auto">
          {search.desktopApp === null ? null : (
            <DesktopAppResourceSection
              app={search.desktopApp}
              sortOption={sortOption}
              searchQuery={searchQuery}
            />
          )}
          {search.hostApp === null ? null : (
            <HostAppResourceSection
              app={search.hostApp}
              memoryMetric={memoryMetric}
            />
          )}
          {summary === null ? null : (
            <div className="py-1">
              {!search.active && search.taskRows.length === 0 ? (
                <div className="px-3.5 py-4 text-center text-ui-xs text-muted-foreground">
                  No active task process trees.
                </div>
              ) : (
                search.taskRows.map((task) => (
                  <TaskResourceSection
                    key={task.entry.epicId}
                    task={task}
                    searchQuery={searchQuery}
                    liveOwnerTitleByKey={liveOwnerTitleByKey}
                    expandedOwners={expandedOwners}
                    expandedProcesses={expandedProcesses}
                    sortOption={sortOption}
                    memoryMetric={memoryMetric}
                    onToggleOwner={toggleOwner}
                    onToggleProcess={toggleProcess}
                    onOpenOwner={openOwner}
                    actions={rowActions.api}
                  />
                ))
              )}
              {search.other === null ? null : (
                <OtherResourceSection
                  other={search.other}
                  searchQuery={searchQuery}
                  expandedProcesses={expandedProcesses}
                  sortOption={sortOption}
                  memoryMetric={memoryMetric}
                  onToggleProcess={toggleProcess}
                  actions={rowActions.api}
                  killHostId={defaultHostId}
                />
              )}
              {search.restricted === null ? null : (
                <RestrictedResourceSection
                  usage={search.restricted}
                  memoryMetric={memoryMetric}
                />
              )}
              {search.noResults ? (
                <div className="px-3.5 py-6 text-center text-ui-xs text-muted-foreground">
                  No resources match “{searchQuery.trim()}”.
                </div>
              ) : null}
            </div>
          )}
        </div>
      </div>
    </ResourceCpuAppContext>
  );
}

function useResourceCanvasSnapshot(): CanvasResourceSnapshot {
  return useEpicCanvasStore(
    useShallow((state) => ({
      openTabOrder: state.openTabOrder,
      tabsById: state.tabsById,
      canvasByTabId: state.canvasByTabId,
      closedTilePayloadsByTabId: state.closedTilePayloadsByTabId,
      artifactTreeByEpicId: state.artifactTreeByEpicId,
    })),
  );
}

function ResourceSearchInput(props: {
  readonly value: string;
  readonly onChange: (value: string) => void;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  // The popover declines Radix's open-autofocus so this field can take it; on
  // a touch pointer that is a software keyboard over a panel opened to READ
  // CPU and memory, and the search is optional on the way there. Standing down
  // leaves focus where the popover put it - the trigger chip, still mounted -
  // so nothing is stranded. The pointer decides, not the viewport and not the
  // build: a narrow desktop window still types with hardware.
  const coarsePointer = useCoarsePointer();
  useLayoutEffect(() => {
    if (coarsePointer) return;
    inputRef.current?.focus();
  }, [coarsePointer]);

  return (
    <InputGroup className="mt-3 h-7">
      <InputGroupAddon align="inline-start">
        <Search className="size-3.5" aria-hidden />
      </InputGroupAddon>
      <InputGroupInput
        ref={inputRef}
        {...{ [RESOURCE_SEARCH_ATTRIBUTE]: "" }}
        type="search"
        value={props.value}
        onChange={(event) => props.onChange(event.target.value)}
        placeholder="Search resources…"
        aria-label="Search resources"
        autoComplete="off"
        spellCheck={false}
        className="[&::-webkit-search-cancel-button]:hidden"
      />
      {props.value.length > 0 ? (
        <InputGroupAddon align="inline-end">
          <InputGroupButton
            size="icon-xs"
            aria-label="Clear resource search"
            onClick={() => {
              props.onChange("");
              inputRef.current?.focus();
            }}
          >
            <X />
          </InputGroupButton>
        </InputGroupAddon>
      ) : null}
    </InputGroup>
  );
}

/**
 * `value` is `null` for an unavailable reading rather than a pre-rendered dash:
 * the em dash is decoration a screen reader must not be left with, and `<span
 * aria-label>` cannot supply the words - naming is prohibited on the generic
 * role, so AT ignores it. A visually-hidden sibling is the repo's idiom.
 */
function MetricBlock(props: {
  readonly label: string;
  readonly value: string | null;
  readonly detail: ReactNode;
}) {
  const content = (
    <div
      className={cn(
        "min-w-0 px-3 first:pl-0 last:pr-0",
        props.detail === null
          ? null
          : "rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
      )}
      tabIndex={props.detail === null ? undefined : 0}
    >
      <div className="text-ui-xs font-medium uppercase tracking-wide text-muted-foreground">
        {props.label}
      </div>
      <div className="mt-1 truncate text-lg tabular-nums text-foreground">
        {props.value === null ? (
          <>
            <span aria-hidden="true">{UNAVAILABLE_DASH}</span>
            <span className="sr-only">{props.label}: unavailable</span>
          </>
        ) : (
          props.value
        )}
      </div>
    </div>
  );
  if (props.detail === null) return content;
  return (
    <TooltipWrapper
      label={props.detail}
      side="bottom"
      sideOffset={6}
      align="center"
    >
      {content}
    </TooltipWrapper>
  );
}

function MemoryMetricDetail(props: {
  readonly summary: HeadlineResourceSummary;
  readonly metric: ResourceMemoryMetric;
  readonly includesDesktopWorkingSet: boolean;
}) {
  const pss =
    props.summary.pssBytes === null
      ? "Unavailable for this complete scope"
      : formatMemoryBytes(props.summary.pssBytes);
  const privateMemory =
    props.summary.privateBytes === null
      ? "Unavailable for this complete scope"
      : formatMemoryBytes(props.summary.privateBytes);
  const rss = formatMemoryBytesOrUnavailable(props.summary.rssBytes);
  return (
    <div className="max-w-xs space-y-1 text-ui-xs">
      <div>
        Selected:{" "}
        {resourceMemoryLabel(props.metric, props.includesDesktopWorkingSet)}
      </div>
      <div>PSS: {pss} · shared pages divided between processes.</div>
      <div>
        RSS: {rss} · resident pages; shared pages repeat across processes.
      </div>
      <div>
        Private: {privateMemory} · pages exclusive to these processes, a lower
        bound rather than predicted reclaim.
      </div>
    </div>
  );
}

function DesktopAppResourceSection(props: {
  readonly app: DesktopAppResourceUsage;
  readonly sortOption: ResourceSortOption;
  readonly searchQuery: string;
}) {
  const showOther =
    props.app.other.cpuSharePercent > 0 ||
    props.app.other.rssBytes > 0 ||
    props.app.other.processCount > 0;
  const groups = sortDesktopProcessGroups(
    [
      { label: "Main", usage: props.app.main },
      { label: "Renderer", usage: props.app.renderer },
      ...(showOther ? [{ label: "Other", usage: props.app.other }] : []),
    ].filter((group) =>
      matchesResourceSearch(props.searchQuery, [
        "Traycer Desktop",
        group.label,
      ]),
    ),
    props.sortOption,
  );

  return (
    <div className="border-b border-border/60 py-1">
      <div
        className={cn(
          "flex items-center justify-between px-3.5 py-1.5",
          STICKY_SECTION_HEADER,
        )}
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <Monitor className="size-3.5 shrink-0 text-muted-foreground/80" />
          <span className="min-w-0 truncate text-ui-sm font-medium text-foreground">
            Traycer Desktop
          </span>
        </div>
        <div className="flex items-center">
          <MetricPair
            cpuTooltip
            cpu={{ sharePercent: props.app.cpuSharePercent }}
            memoryBytes={props.app.rssBytes}
            className="text-ui-sm text-foreground"
          />
          <span className={ROW_ACTION_SLOT} />
        </div>
      </div>
      {groups.map((group) => (
        <DesktopAppProcessGroupRow
          key={group.label}
          label={group.label}
          usage={group.usage}
        />
      ))}
    </div>
  );
}

function DesktopAppProcessGroupRow(props: {
  readonly label: string;
  readonly usage: DesktopAppProcessGroupUsage;
}) {
  return (
    <div className="flex items-center justify-between gap-3 px-3.5 py-1 pl-7 text-muted-foreground transition-colors hover:bg-foreground/5">
      <div className="flex min-w-0 items-center gap-1.5">
        <span className="min-w-0 truncate text-ui-xs">{props.label}</span>
      </div>
      <MetricPair
        cpuTooltip
        cpu={{ sharePercent: props.usage.cpuSharePercent }}
        memoryBytes={props.usage.rssBytes}
        className="text-ui-xs text-muted-foreground/80"
      />
    </div>
  );
}

function HostAppResourceSection(props: {
  readonly app: AppResourceUsage;
  readonly memoryMetric: ResourceMemoryMetric;
}) {
  return (
    <div className="border-b border-border/60 py-1">
      <div
        className={cn(
          "flex items-center justify-between px-3.5 py-1.5",
          STICKY_SECTION_HEADER,
        )}
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <Server className="size-3.5 shrink-0 text-muted-foreground/80" />
          <span className="min-w-0 truncate text-ui-sm font-medium text-foreground">
            Traycer Host
          </span>
        </div>
        <div className="flex items-center">
          <MetricPair
            cpuTooltip
            cpu={{ perCorePercent: props.app.cpuPercent }}
            memoryBytes={resourceMemoryBytes(props.app, props.memoryMetric)}
            className="text-ui-sm text-foreground"
          />
          <span className={ROW_ACTION_SLOT} />
        </div>
      </div>
      {props.app.process === null ? null : (
        <ProcessTreeRow
          processRow={{
            process: props.app.process,
            depth: 1,
            canExpand: false,
            expanded: false,
            searchForcesExpanded: false,
            hiddenCount: 0,
            selfMemoryBytes: resourceMemoryBytes(
              props.app.process,
              props.memoryMetric,
            ),
            treeCpuPercent: props.app.process.cpuPercent,
            treeMemoryBytes: resourceMemoryBytes(
              props.app.process,
              props.memoryMetric,
            ),
            children: [],
          }}
          ownerDepth={0}
          stickyTop={0}
          labelMode="full"
          onToggleExpand={noProcessToggle}
          actions={null}
          killHostId={null}
          memoryMetric={props.memoryMetric}
        />
      )}
    </div>
  );
}

function resourcesSubscribeV12Supported(
  version: { readonly major: number; readonly minor: number } | null,
): boolean {
  return version === null || (version.major === 1 && version.minor >= 2);
}

function hostTreeVisibleProjection(
  projection: GlobalResourceProjection,
  supportsHostTree: boolean,
): ResourceMemoryProjection {
  return {
    app: projection.app,
    hostTree: supportsHostTree ? projection.hostTree : null,
    other: supportsHostTree ? projection.other : null,
    restricted: projection.restricted,
    owners: projection.owners,
  };
}

function HostCpuShareMetric(props: {
  readonly app: AppResourceUsage | null;
  readonly summary: HeadlineResourceSummary;
}) {
  const percent = props.summary.cpuSharePercent;
  return (
    <MetricBlock
      label="CPU"
      value={percent === null ? null : formatCpuPercent(percent)}
      detail={
        hostCpuCoresLabel(props.summary.cpuPercent, props.app) ??
        "This host doesn't report how many processors it has, so there is no total to take a CPU share of."
      }
    />
  );
}

function HostRamShareMetric(props: {
  readonly app: AppResourceUsage | null;
  readonly summary: HeadlineResourceSummary | null;
}) {
  const percent = hostMemorySharePercent(
    props.summary?.memoryBytes ?? null,
    props.app,
  );
  return (
    <MetricBlock
      label="RAM share"
      value={percent === null ? null : formatRamSharePercent(percent)}
      detail={null}
    />
  );
}

function HostRamShareBar(props: {
  readonly app: AppResourceUsage | null;
  readonly summary: HeadlineResourceSummary | null;
}) {
  const percent = hostMemorySharePercent(
    props.summary?.memoryBytes ?? null,
    props.app,
  );
  if (percent === null) return null;
  // Only the bar geometry and its ARIA value are bounded; the text above
  // reports the raw ratio, including a >100% one that exposes overlap.
  const clamped = Math.min(100, Math.max(0, percent));
  return (
    <div
      className="mt-3 h-1 w-full overflow-hidden rounded-full bg-foreground/6"
      role="progressbar"
      aria-label="Tracked RAM share"
      aria-valuenow={Math.round(clamped)}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <div
        className={cn(
          "h-full rounded-full transition-[width] duration-300",
          memoryShareBarClass(clamped),
        )}
        style={{ width: `${clamped}%` }}
      />
    </div>
  );
}

// Module scope on purpose: the panel's keyboard routing is pure DOM work over
// the event and the panel element, and keeping it inline pushed the component
// past the complexity budget.
function handleResourcePanelKeyDown(
  event: ReactKeyboardEvent<HTMLDivElement>,
  panel: HTMLDivElement | null,
): void {
  if (!(event.target instanceof HTMLElement)) return;
  const target = event.target;
  const isSearch = target.hasAttribute(RESOURCE_SEARCH_ATTRIBUTE);
  const navigationKey = target.getAttribute(RESOURCE_NAVIGATION_KEY_ATTRIBUTE);
  const root = panel ?? event.currentTarget;
  if (isSearch || navigationKey !== null) {
    const listKey = listNavigationKey(event);
    if (listKey === "ArrowDown" || listKey === "ArrowUp") {
      if (
        moveResourceNavigationFocus(
          root,
          target,
          listKey === "ArrowDown" ? 1 : -1,
        )
      ) {
        event.preventDefault();
        event.stopPropagation();
      }
      return;
    }
  }
  if (navigationKey !== null && event.key === "Enter") {
    event.preventDefault();
    event.stopPropagation();
    target.click();
    return;
  }
  if (
    navigationKey !== null &&
    (event.key === "Delete" || event.key === "Backspace") &&
    armResourceRowAction(root, navigationKey)
  ) {
    event.preventDefault();
    event.stopPropagation();
  }
}

function buildEpicTitleById(
  tasks: readonly TaskLight[],
): ReadonlyMap<string, string> {
  return new Map(
    tasks.flatMap((task): [string, string][] => {
      const light = task.epic?.light ?? null;
      if (light === null) return [];
      const title = light.title.trim();
      if (title.length === 0) return [];
      return [[light.id, title]];
    }),
  );
}

function TaskResourceSection(props: {
  readonly task: TaskDisplayRow;
  readonly searchQuery: string;
  readonly liveOwnerTitleByKey: ReadonlyMap<string, string | null>;
  readonly expandedOwners: ReadonlySet<string>;
  readonly expandedProcesses: ReadonlySet<string>;
  readonly sortOption: ResourceSortOption;
  readonly memoryMetric: ResourceMemoryMetric;
  readonly onToggleOwner: (key: string) => void;
  readonly onToggleProcess: (key: string) => void;
  readonly onOpenOwner: (row: OwnerDisplayRow) => void;
  readonly actions: ResourceRowActionApi;
}) {
  const headerRef = useRef<HTMLDivElement | null>(null);
  const [headerHeight, setHeaderHeight] = useState(0);
  const taskMatchesSearch = taskRowMatchesSearch(props.task, props.searchQuery);

  useLayoutEffect(() => {
    const header = headerRef.current;
    if (header === null) return;
    const updateHeight = () => setHeaderHeight(header.offsetHeight);
    updateHeight();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(updateHeight);
    observer.observe(header);
    return () => observer.disconnect();
  }, []);

  return (
    <div className="border-b border-border/50 py-1 last:border-b-0">
      <div
        ref={headerRef}
        className={cn(
          "flex items-center justify-between px-3.5 py-1.5",
          STICKY_SECTION_HEADER,
        )}
      >
        <span className="min-w-0 truncate text-ui-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {props.task.label}
        </span>
        <div className="flex items-center">
          <MetricPair
            cpuTooltip
            cpu={{ perCorePercent: props.task.cpuPercent }}
            memoryBytes={props.task.memoryBytes}
            className="text-ui-sm text-foreground/90"
          />
          <span className={ROW_ACTION_SLOT} />
        </div>
      </div>
      {props.task.owners.map((row) => (
        <OwnerTreeRow
          key={ownerRowKey(row)}
          row={row}
          depth={0}
          searchQuery={taskMatchesSearch ? "" : props.searchQuery}
          taskSearchTerms={taskSearchTerms(props.task)}
          liveOwnerTitleByKey={props.liveOwnerTitleByKey}
          expandedOwners={props.expandedOwners}
          expandedProcesses={props.expandedProcesses}
          sortOption={props.sortOption}
          memoryMetric={props.memoryMetric}
          stickyTop={headerHeight}
          onToggleOwner={props.onToggleOwner}
          onToggleProcess={props.onToggleProcess}
          onOpenOwner={props.onOpenOwner}
          actions={props.actions}
        />
      ))}
    </div>
  );
}

function OtherResourceSection(props: {
  readonly other: OtherResourceSnapshotWireV15;
  readonly searchQuery: string;
  readonly expandedProcesses: ReadonlySet<string>;
  readonly sortOption: ResourceSortOption;
  readonly memoryMetric: ResourceMemoryMetric;
  readonly onToggleProcess: (key: string) => void;
  readonly actions: ResourceRowActionApi;
  readonly killHostId: string | null;
}) {
  const headerRef = useRef<HTMLDivElement | null>(null);
  const [headerHeight, setHeaderHeight] = useState(0);
  // Collapsed by default: the header aggregate says everything most users
  // need; the per-root breakdown (provider servers, probes, misc children)
  // is inspect-on-demand, matching collapsed-by-default owner trees.
  const [expanded, setExpanded] = useState(false);
  const allProcessRows = buildProcessRows({
    processes: props.other.processes,
    expandedKeys: props.expandedProcesses,
    fallback: props.other,
    sortOption: props.sortOption,
    memoryMetric: props.memoryMetric,
  });
  const sectionMatchesSearch = matchesResourceSearch(props.searchQuery, [
    "Other",
  ]);
  const processRows = sectionMatchesSearch
    ? allProcessRows
    : filterOwnerProcessRowsForSearch(allProcessRows, props.searchQuery, true, [
        "Other",
      ]);
  const searchForcesExpanded =
    normalizeResourceSearch(props.searchQuery).length > 0 &&
    !sectionMatchesSearch;
  const visibleExpanded = expanded || searchForcesExpanded;

  useLayoutEffect(() => {
    const header = headerRef.current;
    if (header === null) return;
    const updateHeight = () => setHeaderHeight(header.offsetHeight);
    updateHeight();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(updateHeight);
    observer.observe(header);
    return () => observer.disconnect();
  }, []);

  let toggleLabel = visibleExpanded
    ? "Collapse other processes"
    : "Expand other processes";
  if (searchForcesExpanded) {
    toggleLabel = "Other processes expanded by search";
  }

  return (
    <div className="border-b border-border/50 py-1 last:border-b-0">
      <div
        ref={headerRef}
        className={cn(
          "flex items-center justify-between px-3.5 py-1.5",
          STICKY_SECTION_HEADER,
        )}
      >
        <button
          type="button"
          aria-expanded={visibleExpanded}
          disabled={searchForcesExpanded}
          aria-label={toggleLabel}
          onClick={() => setExpanded((previous) => !previous)}
          className="flex min-w-0 items-center gap-1 text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-default disabled:hover:text-muted-foreground"
        >
          {visibleExpanded ? (
            <ChevronDown className="size-3.5 shrink-0" />
          ) : (
            <ChevronRight className="size-3.5 shrink-0" />
          )}
          <span className="min-w-0 truncate text-ui-xs font-semibold uppercase tracking-wide">
            Other
          </span>
        </button>
        <div className="flex items-center">
          <MetricPair
            cpuTooltip
            cpu={{ perCorePercent: processRows.treeCpuPercent }}
            memoryBytes={processRows.treeMemoryBytes}
            className="text-ui-sm text-foreground/90"
          />
          <span className={ROW_ACTION_SLOT} />
        </div>
      </div>
      {!visibleExpanded
        ? null
        : processRows.rootRows.map((processRow) => (
            <ProcessTreeRow
              key={processRowKey(processRow.process)}
              processRow={processRow}
              ownerDepth={0}
              stickyTop={headerHeight}
              labelMode="compact-root"
              onToggleExpand={props.onToggleProcess}
              actions={props.actions}
              killHostId={props.killHostId}
              memoryMetric={props.memoryMetric}
            />
          ))}
    </div>
  );
}

function RestrictedResourceSection(props: {
  readonly usage: RestrictedResourceUsage;
  readonly memoryMetric: ResourceMemoryMetric;
}) {
  return (
    <div className="border-b border-border/50 py-1 last:border-b-0">
      <div className="flex items-center justify-between px-3.5 py-1.5">
        <div className="min-w-0">
          <div className="truncate text-ui-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Restricted
          </div>
          <div className="text-ui-xs text-muted-foreground/80">
            {countLabel(props.usage.processCount, "process", "processes")}
          </div>
        </div>
        <div className="flex items-center">
          <MetricPair
            cpuTooltip
            cpu={{ perCorePercent: props.usage.cpuPercent }}
            memoryBytes={resourceMemoryBytes(props.usage, props.memoryMetric)}
            className="text-ui-sm text-foreground/90"
          />
          <span className={ROW_ACTION_SLOT} />
        </div>
      </div>
    </div>
  );
}

/** A concrete kill target: a host and the root pids whose trees to terminate. */
interface KillTarget {
  readonly kind: "kill";
  readonly key: string;
  readonly hostId: string;
  readonly pids: readonly number[];
}

/**
 * A shell to hand back to its supervisor. Named by command id rather than by
 * pid because that is what the stop acts on - the supervised object, not the
 * process currently standing in for it.
 */
interface StopTarget {
  readonly kind: "stop";
  readonly key: string;
  readonly hostId: string;
  readonly epicId: string;
  readonly commandId: string;
}

/**
 * A terminal session to stop through its own host, named by session id - which
 * for a `terminal-agent` owner is also the agent id.
 *
 * Not a {@link KillTarget} over the same row's `rootPids`, and the difference
 * is what the host is able to say afterwards. A raw signal arrives as
 * `exitCode=143 reason=process-exit` with nothing tying it to the person who
 * asked: the agent is reported to its senders as having "exited" without
 * replying - a verdict that sticks until it is re-armed - and its record
 * cannot say it was stopped rather than lost. `terminal.kill` carries the
 * intent, so the sender is told the agent "was stopped", the next
 * message resumes the same session, and the row reads asleep instead of gone.
 *
 * Separate from {@link StopTarget} rather than folded into it because the two
 * act on different objects through different RPCs. What they share is the
 * VERB, and that is expressed by both counting as stops below.
 */
interface StopAgentTarget {
  readonly kind: "stopAgent";
  readonly key: string;
  readonly hostId: string;
  readonly sessionId: string;
}

/**
 * What acting on one row means. The two verbs are not interchangeable: a raw
 * process tree is killed, but a SUPERVISED shell is stopped through its
 * supervisor and a terminal session through its host. Signalling a shell
 * directly would be recorded as `exited (signal SIGTERM)` - a crash, as far as
 * every reader of that status is concerned - which lights the chat's attention
 * badge and invites the agent to restart the very shell a human just asked it
 * to stop; signalling an agent's own PTY does the same to its conversation.
 */
type RowActionTarget = KillTarget | StopTarget | StopAgentTarget;

/**
 * Whether acting on this row is a STOP - the verb, across both stop kinds.
 * Written as "not a kill" so a fourth target kind has to opt OUT of the gentle
 * verb rather than be silently counted as a kill.
 */
function isStopTarget(target: RowActionTarget): boolean {
  return target.kind !== "kill";
}

/**
 * Row action controls threaded down to actionable rows. `selectionMode` toggles
 * the multi-select affordance; the rest drive per-row and bulk actions. `null`
 * for rows that can't be acted on (the app/host sections never receive it).
 */
interface ResourceRowActionApi {
  readonly selectionMode: boolean;
  readonly isSelected: (key: string) => boolean;
  readonly toggleSelection: (target: RowActionTarget) => void;
  readonly runOne: (target: RowActionTarget) => void;
  readonly isPending: boolean;
}

/**
 * Per-row destructive affordance: hidden until the row is hovered/focused,
 * then a two-step INLINE confirm (no modal). The keyboard path deliberately
 * lands on Confirm after Delete/Backspace arms it, making Enter the second,
 * distinct confirmation key; Escape dismisses and restores row focus.
 */
function ConfirmableRowAction(props: {
  readonly target: RowActionTarget;
  readonly label: string;
  readonly onRun: (target: RowActionTarget) => void;
  readonly isPending: boolean;
}) {
  const [armed, setArmed] = useState(false);
  const confirmRef = useRef<HTMLButtonElement | null>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const verb = isStopTarget(props.target) ? "stop" : "kill";
  const arm = (): void => {
    returnFocusRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    setArmed(true);
  };
  const disarm = (): void => {
    setArmed(false);
    window.requestAnimationFrame(() => returnFocusRef.current?.focus());
  };
  useLayoutEffect(() => {
    if (armed) confirmRef.current?.focus();
  }, [armed]);
  const confirm = (): void => {
    props.onRun(props.target);
    setArmed(false);
  };
  const cancelFromKeyboard = (
    event: ReactKeyboardEvent<HTMLButtonElement>,
  ): void => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    disarm();
  };

  if (armed) {
    // Armed confirm floats over the row's right edge as a small panel (the
    // row wrapper is `relative`), instead of squeezing beside the metrics -
    // nothing shifts or clips while confirming.
    return (
      <>
        <span className={ROW_ACTION_SLOT} />
        <span
          {...{ [RESOURCE_CONFIRMATION_ATTRIBUTE]: "" }}
          className="absolute inset-y-0 right-2 z-30 my-auto flex h-7 items-center gap-0.5 rounded-md border border-border/60 bg-popover px-1 shadow-sm"
        >
          <Button
            ref={confirmRef}
            type="button"
            variant="destructive-ghost"
            size="xs"
            className="h-5"
            disabled={props.isPending}
            aria-label={`Confirm ${verb} ${props.label}`}
            aria-keyshortcuts="Enter"
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                cancelFromKeyboard(event);
                return;
              }
              if (event.key !== "Enter") return;
              event.preventDefault();
              event.stopPropagation();
              confirm();
            }}
            onClick={(event) => {
              event.stopPropagation();
              confirm();
            }}
          >
            Confirm
            <span aria-hidden className="ml-1 text-muted-foreground">
              ↵
            </span>
            {props.isPending ? (
              <AgentSpinningDots
                className="ml-1"
                testId={undefined}
                variant={undefined}
              />
            ) : null}
          </Button>
          <Button
            type="button"
            variant="muted"
            size="xs"
            className="h-5"
            aria-label={`Keep ${props.label} running`}
            aria-keyshortcuts="Escape"
            onKeyDown={cancelFromKeyboard}
            onClick={(event) => {
              event.stopPropagation();
              disarm();
            }}
          >
            Cancel
            <span aria-hidden className="ml-1">
              Esc
            </span>
          </Button>
        </span>
      </>
    );
  }
  return (
    <span {...{ [RESOURCE_ACTION_KEY_ATTRIBUTE]: props.target.key }}>
      <RowActionTrigger
        target={props.target}
        label={props.label}
        isPending={props.isPending}
        onArm={arm}
      />
    </span>
  );
}

/**
 * The un-armed affordance for one row, in the verb that row's action actually
 * performs.
 *
 * Three branches rather than two since terminal owners stop. The two stop
 * kinds deliberately look ALIKE and differ from Kill: "stop" leaves something
 * that can be started again - a shell stays listed and restartable, an agent
 * goes to sleep and resumes on the next message - and only the kill arm ends
 * something. Painting an agent's Stop in the destructive tone would say the
 * opposite of what the act now does.
 *
 * Split out of {@link ConfirmableRowAction} so that component keeps one job
 * (the two-step confirm) and this one keeps the other (what the row offers).
 */
function RowActionTrigger(props: {
  readonly target: RowActionTarget;
  readonly label: string;
  readonly isPending: boolean;
  readonly onArm: () => void;
}) {
  const onArm = props.onArm;
  const arm = (event: MouseEvent<HTMLButtonElement>): void => {
    event.stopPropagation();
    onArm();
  };
  if (props.target.kind === "stop") {
    return (
      <ManagedCommandStopButton
        commandId={props.target.commandId}
        ariaLabel={`Stop ${props.label}`}
        isPending={props.isPending}
        disabled={false}
        className={ROW_HOVER_REVEAL}
        onStop={onArm}
      />
    );
  }
  if (props.target.kind === "stopAgent") {
    return (
      <Button
        type="button"
        variant="muted"
        size="xs"
        className={cn("h-6 shrink-0", ROW_HOVER_REVEAL)}
        aria-label={`Stop ${props.label}`}
        onClick={arm}
      >
        Stop
      </Button>
    );
  }
  return (
    // Text label, not an icon: a bin reads as "delete this agent's state" and
    // a stop glyph reads as "stop the turn", but this only terminates the
    // process tree. The word carries the meaning.
    <Button
      type="button"
      variant="destructive-ghost"
      size="xs"
      className={cn("h-6 shrink-0", ROW_HOVER_REVEAL)}
      aria-label={`Kill ${props.label}`}
      onClick={arm}
    >
      Kill
    </Button>
  );
}

/**
 * The owner row's leading cell: a select checkbox when the row can be acted on
 * and selection mode is on, otherwise the expand chevron (or a spacer when the
 * tree has no descendants). Owns the selection branching so `OwnerTreeRow`
 * stays flat.
 */
function OwnerRowLeadingCell(props: {
  readonly actions: ResourceRowActionApi | null;
  readonly target: RowActionTarget | null;
  readonly label: string;
  readonly canExpand: boolean;
  readonly expanded: boolean;
  readonly forcedExpanded: boolean;
  readonly onToggle: () => void;
}) {
  const actions = props.actions ?? null;
  const target = props.target;
  if (actions !== null && target !== null && actions.selectionMode) {
    return (
      <span className="ml-3 flex size-6 shrink-0 items-center justify-center">
        <input
          type="checkbox"
          className="size-3.5 accent-destructive"
          checked={actions.isSelected(target.key)}
          aria-label={`Select ${props.label}`}
          onChange={() => actions.toggleSelection(target)}
        />
      </span>
    );
  }
  if (!props.canExpand) {
    return <span className="ml-3 size-6 shrink-0" />;
  }
  let toggleLabel = props.expanded
    ? "Collapse process tree"
    : "Expand process tree";
  if (props.forcedExpanded) {
    toggleLabel = "Process tree expanded by search";
  }
  return (
    <button
      type="button"
      aria-expanded={props.expanded}
      disabled={props.forcedExpanded}
      onClick={props.onToggle}
      className="ml-3 flex size-6 shrink-0 items-center justify-center text-muted-foreground transition-colors hover:text-foreground disabled:cursor-default disabled:hover:text-muted-foreground"
      aria-label={toggleLabel}
    >
      {props.expanded ? (
        <ChevronDown className="size-3.5" />
      ) : (
        <ChevronRight className="size-3.5" />
      )}
    </button>
  );
}

/**
 * Trailing action affordance for an owner row (hidden in selection mode). A
 * shell gets the supervisor's Stop - the same button the Shells surfaces
 * carry - so the row that ends a shell looks the same wherever it appears, and
 * never like the "Kill" beside it.
 */
function OwnerRowActionCell(props: {
  readonly actions: ResourceRowActionApi | null;
  readonly target: RowActionTarget | null;
  readonly label: string;
}) {
  const actions = props.actions ?? null;
  const target = props.target;
  if (actions === null || target === null || actions.selectionMode) {
    return <span className={ROW_ACTION_SLOT} />;
  }
  return (
    <span className={ROW_ACTION_SLOT}>
      <ConfirmableRowAction
        target={target}
        label={props.label}
        onRun={actions.runOne}
        isPending={actions.isPending}
      />
    </span>
  );
}

/**
 * What acting on this owner row means, or `null` when there is nothing to act
 * on - a Synthetic Agent Row, which owns no process of its own.
 *
 * A shell is stopped rather than killed regardless of how it is nested, so this
 * reads the snapshot rather than the row's position in the tree.
 *
 * A `terminal` / `terminal-agent` owner is stopped through its own host for the
 * reason {@link StopAgentTarget} gives: the raw pid route is the one that
 * leaves the host unable to say who ended the session.
 *
 * Ordered deliberately. The managed-command arm comes first because a shell
 * created by an agent is a `managed-command` owner in its own right, not a
 * terminal one; the no-processes arm next, because it is the one owner row
 * with nothing to act on at all; the pid fallback last, for a `chat`, a
 * harness child or a provider server, where a signal is all there is.
 */
function ownerSnapshotActionTarget(
  snapshot: OwnerResourceSnapshotWireV15,
  key: string,
): RowActionTarget | null {
  const managedCommand = snapshot.managedCommand;
  if (managedCommand !== null) {
    return {
      kind: "stop",
      key,
      hostId: snapshot.owner.hostId,
      epicId: snapshot.owner.epicId,
      commandId: managedCommand.commandId,
    };
  }
  // BEFORE the terminal branch, not after: a Synthetic Agent Row is an
  // all-zero snapshot standing in for an agent whose own program is not
  // running, and its owner kind is an agent's like any other. Offering
  // Stop there would be an affordance for a session that does not exist -
  // `terminal.kill` would answer `killed: false` and the row would sit
  // unchanged, which is worse than no button at all.
  if (snapshot.rootPids.length === 0) return null;
  const ownerKind = snapshot.owner.kind;
  if (ownerKind === "terminal" || ownerKind === "terminal-agent") {
    // The session id rather than the pids it happens to own: the whole point
    // is to let the host record WHO ended the session, and a pid list cannot
    // say that. `ResourceOwnerRef.ownerId` IS the session id for both terminal
    // kinds, so the row already names everything `terminal.kill` needs.
    return {
      kind: "stopAgent",
      key,
      hostId: snapshot.owner.hostId,
      sessionId: snapshot.owner.ownerId,
    };
  }
  return {
    kind: "kill",
    key,
    hostId: snapshot.owner.hostId,
    pids: snapshot.rootPids,
  };
}

/**
 * Index of currently-actionable rows. `live` holds every selectable key so a
 * selection whose process exited on its own is pruned at read time; `topLevel`
 * holds the owner-row / Other-root targets "Select all" operates on
 * (descendant process rows are excluded - acting on an owner already takes its
 * whole tree, and counting children would double-count).
 */
function buildRowActionTargetIndex(input: RowActionTargetIndexInput): {
  readonly live: ReadonlySet<string>;
  readonly topLevel: ReadonlyMap<string, RowActionTarget>;
} {
  const live = new Set<string>();
  const topLevel = new Map<string, RowActionTarget>();
  for (const owner of input.owners) {
    const key = ownerKey(
      owner.owner.epicId,
      owner.owner.kind,
      owner.owner.ownerId,
      owner.owner.hostId,
    );
    if (input.visibleKillKeys.has(key)) live.add(key);
    const ownerTarget = ownerSnapshotActionTarget(owner, key);
    if (ownerTarget !== null && input.visibleOwnerKeys.has(key)) {
      topLevel.set(key, ownerTarget);
    }
    for (const process of owner.processes) {
      const processKey = processRowKey(process);
      if (input.visibleKillKeys.has(processKey)) live.add(processKey);
    }
  }
  if (input.other !== null && input.defaultHostId !== null) {
    const matchingRootPids = matchingOtherRootPids(
      input.other.processes,
      input.searchQuery,
    );
    for (const process of input.other.processes) {
      const key = processRowKey(process);
      if (input.visibleKillKeys.has(key)) live.add(key);
      if (
        process.rootPid === process.pid &&
        matchingRootPids.has(process.pid)
      ) {
        topLevel.set(key, {
          kind: "kill",
          key,
          hostId: input.defaultHostId,
          pids: [process.pid],
        });
      }
    }
  }
  return { live, topLevel };
}

function SelectAllToggle(props: {
  readonly allSelected: boolean;
  readonly onSelectAll: () => void;
  readonly onDeselectAll: () => void;
}) {
  return (
    <Button
      type="button"
      variant="muted"
      size="xs"
      className="h-6"
      onClick={props.allSelected ? props.onDeselectAll : props.onSelectAll}
    >
      {props.allSelected ? "Deselect all" : "Select all"}
    </Button>
  );
}

/**
 * In selection mode the whole owner row is a selection toggle - it must NOT
 * navigate to the owner's tile. Outside selection mode it opens the tile.
 */
function ownerRowClickHandler(
  selecting: boolean,
  actions: ResourceRowActionApi | null,
  target: RowActionTarget | null,
  onOpen: () => void,
): () => void {
  if (!selecting || actions === null || target === null) return onOpen;
  return () => actions.toggleSelection(target);
}

/**
 * Provider icon for an owner row's subtitle, or a neutral glyph for a
 * harness-less owner. Subscript-scale (`size-3`) so it reads as part of the
 * secondary text line, not a second row element.
 *
 * A shell has no provider at all, and the generic `Server` glyph told a viewer
 * nothing that the row did not already say. It gets the shell glyph instead -
 * the same one the sidebar, the strip and the chip use - so the row is
 * recognisable as the shell it is, watching or not. The noun is still in the
 * row's title in words, so the glyph stays decorative.
 */
function OwnerProviderIcon(props: {
  readonly harnessId: string | null;
  readonly managedCommand: ManagedCommandOwnerWire | null;
  readonly synthetic: boolean;
}) {
  // A Synthetic Agent Row has no running program, so there is no provider to
  // advertise; the chat glyph says what the row stands for - the agent whose
  // shells are still running underneath it.
  if (props.synthetic) {
    return (
      <MessagesSquare className="size-3 shrink-0 text-muted-foreground/70" />
    );
  }
  if (props.managedCommand !== null) {
    return (
      <ManagedCommandMonitorIcon
        monitoring={props.managedCommand.monitoring}
        decorative
        className={undefined}
      />
    );
  }
  const providerId =
    props.harnessId === null ? null : normalizeProviderId(props.harnessId);
  if (providerId === null) {
    return <Server className="size-3 shrink-0 text-muted-foreground/70" />;
  }
  return <HarnessIcon harnessId={providerId} className="size-3" />;
}

/**
 * One owner row and everything nested behind its chevron: the shells its agent
 * created (rendered as sub-rows of the same shape, above), then its own OS
 * process tree. A shell has no shells of its own, so the recursion is two deep.
 */
function resourceNavigationKey(
  canOpen: boolean,
  selecting: boolean,
  rowKey: string,
): string | undefined {
  return canOpen && !selecting ? rowKey : undefined;
}

function OwnerTreeRow(props: {
  readonly row: OwnerDisplayRow;
  readonly depth: number;
  readonly searchQuery: string;
  readonly taskSearchTerms: readonly (string | number | null)[];
  readonly liveOwnerTitleByKey: ReadonlyMap<string, string | null>;
  readonly expandedOwners: ReadonlySet<string>;
  readonly expandedProcesses: ReadonlySet<string>;
  readonly sortOption: ResourceSortOption;
  readonly memoryMetric: ResourceMemoryMetric;
  readonly stickyTop: number;
  readonly onToggleOwner: (key: string) => void;
  readonly onToggleProcess: (key: string) => void;
  readonly onOpenOwner: (row: OwnerDisplayRow) => void;
  readonly actions: ResourceRowActionApi | null;
}) {
  const owner = props.row.snapshot.owner;
  const rowKey = ownerRowKey(props.row);
  const label = resolvedOwnerLabel(
    props.row,
    props.liveOwnerTitleByKey.get(rowKey) ?? null,
  );
  const shells = props.row.shells;
  const processRows = buildProcessRows({
    processes: props.row.snapshot.processes,
    expandedKeys: props.expandedProcesses,
    fallback: props.row.snapshot,
    sortOption: props.sortOption,
    memoryMetric: props.memoryMetric,
  });
  const processSearch = buildOwnerProcessSearchProjection({
    row: props.row,
    label,
    processRows,
    searchQuery: props.searchQuery,
    taskTerms: props.taskSearchTerms,
  });
  const visibleProcessRows = processSearch.rows;
  const visibleExpanded =
    props.expandedOwners.has(rowKey) || processSearch.forcesExpanded;
  // Shells and OS processes hang off the same chevron, so either one is reason
  // enough to offer it.
  const canExpand = visibleProcessRows.canExpand || shells.length > 0;
  const actionTarget = ownerSnapshotActionTarget(props.row.snapshot, rowKey);
  const actions = props.actions ?? null;
  const canAct = actions !== null && actionTarget !== null;
  const selecting = canAct && actions.selectionMode;
  const selected = selecting && actions.isSelected(actionTarget.key);
  const rowClick = ownerRowClickHandler(selecting, actions, actionTarget, () =>
    props.onOpenOwner(props.row),
  );
  return (
    <div>
      <div
        className={cn(
          "group relative flex items-center pr-3.5 transition-colors",
          visibleExpanded ? "sticky z-10 bg-popover" : "hover:bg-foreground/5",
          selected && !visibleExpanded && "bg-foreground/5",
        )}
        style={{
          paddingLeft: `${props.depth}rem`,
          ...(visibleExpanded ? { top: props.stickyTop } : {}),
        }}
      >
        <OwnerRowLeadingCell
          actions={actions}
          target={actionTarget}
          label={label}
          canExpand={canExpand}
          expanded={visibleExpanded}
          forcedExpanded={processSearch.forcesExpanded}
          onToggle={() => props.onToggleOwner(rowKey)}
        />
        <button
          type="button"
          onClick={rowClick}
          disabled={!selecting && !props.row.canOpen}
          {...{
            [RESOURCE_NAVIGATION_KEY_ATTRIBUTE]: resourceNavigationKey(
              props.row.canOpen,
              selecting,
              rowKey,
            ),
          }}
          className={cn(
            "flex min-w-0 flex-1 items-center justify-between gap-3 py-1.5 pl-1 text-left transition-colors",
            props.row.canOpen
              ? "text-foreground hover:text-foreground"
              : "cursor-default text-foreground",
          )}
        >
          <div className="min-w-0">
            <div className="truncate text-ui-sm">{label}</div>
            <div className="flex min-w-0 items-center gap-1 text-ui-xs text-muted-foreground">
              <OwnerProviderIcon
                harnessId={props.row.snapshot.harnessId}
                managedCommand={props.row.snapshot.managedCommand}
                synthetic={props.row.synthetic}
              />
              <span className="min-w-0 truncate">
                {harnessProviderSubtitle(
                  props.row.snapshot.harnessId,
                  owner.kind,
                  props.row.snapshot.activeProcessName,
                )}
              </span>
            </div>
          </div>
          <OwnerRowMetrics
            row={props.row}
            processRows={processRows}
            expanded={visibleExpanded}
            hasDescendants={canExpand}
          />
        </button>
        <OwnerRowActionCell
          actions={actions}
          target={actionTarget}
          label={label}
        />
      </div>
      {!visibleExpanded
        ? null
        : shells.map((shell) => (
            <OwnerTreeRow
              key={ownerRowKey(shell)}
              row={shell}
              depth={props.depth + 1}
              searchQuery={props.searchQuery}
              taskSearchTerms={props.taskSearchTerms}
              liveOwnerTitleByKey={props.liveOwnerTitleByKey}
              expandedOwners={props.expandedOwners}
              expandedProcesses={props.expandedProcesses}
              sortOption={props.sortOption}
              memoryMetric={props.memoryMetric}
              stickyTop={props.stickyTop}
              onToggleOwner={props.onToggleOwner}
              onToggleProcess={props.onToggleProcess}
              onOpenOwner={props.onOpenOwner}
              actions={props.actions}
            />
          ))}
      {!visibleExpanded
        ? null
        : visibleProcessRows.rows.map((processRow) => (
            <ProcessTreeRow
              key={processRowKey(processRow.process)}
              processRow={processRow}
              ownerDepth={props.depth}
              stickyTop={props.stickyTop}
              labelMode="full"
              onToggleExpand={props.onToggleProcess}
              actions={props.actions}
              killHostId={owner.hostId}
              memoryMetric={props.memoryMetric}
            />
          ))}
    </div>
  );
}

/**
 * The owner row's cpu/memory cell. Collapsed it states the whole subtree (own
 * process tree plus its shells'); expanded it states only this row's own
 * process, the rest now carried on the lines below. A Synthetic Agent Row has
 * no process at all, so expanded it states nothing rather than a row of zeroes.
 */
function OwnerRowMetrics(props: {
  readonly row: OwnerDisplayRow;
  readonly processRows: OwnerProcessRows;
  readonly expanded: boolean;
  readonly hasDescendants: boolean;
}) {
  if (props.row.synthetic) {
    // No process of its own means no honest Self/Tree split to offer a
    // tooltip: collapsed states the shells' sum plainly, expanded nothing.
    if (props.expanded) return <MetricSpacer />;
    return (
      <MetricPair
        cpuTooltip
        cpu={{ perCorePercent: props.row.treeCpuPercent }}
        memoryBytes={props.row.treeMemoryBytes}
        className="text-ui-sm text-foreground/90"
      />
    );
  }
  return (
    <ProcessMetricPair
      cpuPercent={
        props.expanded
          ? props.processRows.selfCpuPercent
          : props.row.treeCpuPercent
      }
      memoryBytes={
        props.expanded
          ? props.processRows.selfMemoryBytes
          : props.row.treeMemoryBytes
      }
      selfCpuPercent={props.processRows.selfCpuPercent}
      selfMemoryBytes={props.processRows.selfMemoryBytes}
      treeCpuPercent={props.row.treeCpuPercent}
      treeMemoryBytes={props.row.treeMemoryBytes}
      hasDescendants={props.hasDescendants}
      className="text-ui-sm text-foreground/90"
    />
  );
}

/** Holds the cpu/memory columns for a row that has no numbers of its own. */
function MetricSpacer() {
  return (
    <div className={cn(METRIC_COLS, "text-ui-sm")}>
      <span className={CPU_COL} />
      <span className={MEM_COL} />
    </div>
  );
}

function ProcessRowMarker(props: {
  readonly canExpand: boolean;
  readonly expanded: boolean;
}) {
  if (!props.canExpand) {
    return (
      <span className="size-1 shrink-0 rounded-full bg-muted-foreground/40" />
    );
  }
  return props.expanded ? (
    <ChevronDown className="size-3 shrink-0 text-muted-foreground/70" />
  ) : (
    <ChevronRight className="size-3 shrink-0 text-muted-foreground/70" />
  );
}

/**
 * Trailing kill cell for a process row: a select checkbox in selection mode,
 * otherwise the hover-revealed kill button. Killing a process pid terminates
 * its whole subtree (the host enumerates descendants). `null` host or kill api
 * renders nothing (a spacer), keeping the row width stable.
 */
function ProcessRowKillCell(props: {
  readonly actions: ResourceRowActionApi | null;
  readonly killHostId: string | null;
  readonly process: ResourceProcessSnapshotWireV15;
  readonly label: string;
}) {
  // `?? null` collapses undefined to null: a partial HMR update can transiently
  // render this row before a parent passes `kill`, and a hover affordance must
  // never crash the whole popover.
  const actions = props.actions ?? null;
  const killHostId = props.killHostId ?? null;
  if (actions === null || killHostId === null) {
    return <span className={ROW_ACTION_SLOT} />;
  }
  const target: KillTarget = {
    kind: "kill",
    key: processRowKey(props.process),
    hostId: killHostId,
    pids: [props.process.pid],
  };
  if (actions.selectionMode) {
    // The selection checkbox lives on the row's LEFT (matching the chat /
    // artifact selection convention); keep the trailing gutter as a spacer.
    return <span className={ROW_ACTION_SLOT} />;
  }
  return (
    <ConfirmableRowAction
      target={target}
      label={props.label}
      onRun={actions.runOne}
      isPending={actions.isPending}
    />
  );
}

function processCollapsedLabel(
  labelMode: "full" | "compact-root",
  process: ResourceProcessSnapshotWireV15,
  hiddenCount: number,
): string {
  return labelMode === "compact-root"
    ? processCompactLeafLabel(process, hiddenCount)
    : processLeafLabel(process, hiddenCount);
}

/**
 * Leading selection checkbox for a process row (left side, matching the
 * chat / artifact selection convention). Renders nothing outside select mode.
 */
function ProcessRowSelectCheckbox(props: {
  readonly visible: boolean;
  readonly selected: boolean;
  readonly label: string;
  readonly onToggle: (() => void) | null;
}) {
  const onToggle = props.onToggle;
  if (!props.visible || onToggle === null) return null;
  return (
    <span className="ml-3 flex size-6 shrink-0 items-center justify-center">
      <input
        type="checkbox"
        className="size-3.5 accent-destructive"
        checked={props.selected}
        aria-label={`Select ${props.label}`}
        onChange={() => onToggle()}
      />
    </span>
  );
}

function processExpandAriaLabel(row: ProcessDisplayRow): string {
  const label = processAccessibleLabel(row.process);
  if (row.searchForcesExpanded) {
    return `Sub-processes of ${label} expanded by search`;
  }
  return `${row.expanded ? "Collapse" : "Expand"} sub-processes of ${label}`;
}

function ProcessTreeRow(props: {
  readonly processRow: ProcessDisplayRow;
  /**
   * Indent levels contributed by the owner row above this tree, so a nested
   * shell's processes sit deeper than its creator's own processes instead of
   * lining up with them.
   */
  readonly ownerDepth: number;
  readonly stickyTop: number;
  readonly labelMode: "full" | "compact-root";
  readonly onToggleExpand: (key: string) => void;
  readonly actions: ResourceRowActionApi | null;
  readonly killHostId: string | null;
  readonly memoryMetric: ResourceMemoryMetric;
}) {
  const {
    process,
    depth,
    canExpand,
    expanded,
    searchForcesExpanded,
    hiddenCount,
    treeCpuPercent,
    treeMemoryBytes,
  } = props.processRow;
  const actions = props.actions ?? null;
  const killHostId = props.killHostId ?? null;
  const selecting =
    actions !== null && killHostId !== null && actions.selectionMode;
  const rowKey = processRowKey(process);
  const selected = selecting && actions.isSelected(rowKey);
  const rowClassName =
    "flex min-w-0 flex-1 items-center justify-between gap-3 py-1 pl-3.5 text-left text-muted-foreground transition-colors hover:bg-foreground/5";
  const rowStyle = {
    paddingLeft: `calc(1.25rem + ${props.ownerDepth + depth} * 1rem)`,
  };
  const collapsedLabel = processCollapsedLabel(
    props.labelMode,
    process,
    hiddenCount,
  );
  const shownMetrics = expanded
    ? { cpu: process.cpuPercent, memory: props.processRow.selfMemoryBytes }
    : { cpu: treeCpuPercent, memory: treeMemoryBytes };
  const inner = (
    <>
      <div className="flex min-w-0 items-center gap-1.5">
        <ProcessRowMarker canExpand={canExpand} expanded={expanded} />
        <span className="min-w-0 truncate text-ui-xs">
          {expanded ? processLabel(process) : collapsedLabel}
        </span>
      </div>
      <ProcessMetricPair
        cpuPercent={shownMetrics.cpu}
        memoryBytes={shownMetrics.memory}
        selfCpuPercent={process.cpuPercent}
        selfMemoryBytes={props.processRow.selfMemoryBytes}
        treeCpuPercent={treeCpuPercent}
        treeMemoryBytes={treeMemoryBytes}
        hasDescendants={canExpand}
        className="text-ui-xs text-muted-foreground/80"
      />
    </>
  );
  // In selection mode EVERY row is a whole-row selection toggle (expand is
  // suspended, mirroring owner rows). Otherwise leaf and non-boundary rows are
  // static; only an expand boundary is an interactive, keyboard-reachable
  // toggle that reveals its sub-tree inline.
  let row;
  if (selecting) {
    row = (
      <button
        type="button"
        aria-pressed={selected}
        aria-label={`Select ${processAccessibleLabel(process)}`}
        onClick={() =>
          actions.toggleSelection({
            kind: "kill",
            key: rowKey,
            hostId: killHostId,
            pids: [process.pid],
          })
        }
        className={cn(
          rowClassName,
          "outline-none focus-visible:bg-foreground/5 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring",
        )}
        style={rowStyle}
      >
        {inner}
      </button>
    );
  } else if (!canExpand) {
    row = (
      <div className={rowClassName} style={rowStyle}>
        {inner}
      </div>
    );
  } else {
    row = (
      <button
        type="button"
        aria-expanded={expanded}
        aria-label={processExpandAriaLabel(props.processRow)}
        disabled={searchForcesExpanded}
        onClick={() => props.onToggleExpand(processRowKey(process))}
        className={cn(
          rowClassName,
          "outline-none focus-visible:bg-foreground/5 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default",
        )}
        style={rowStyle}
      >
        {inner}
      </button>
    );
  }
  return (
    <div>
      <div
        className={cn(
          "group relative flex items-center pr-3.5",
          selected && "bg-foreground/5",
          expanded && "sticky z-10 bg-popover",
        )}
        style={expanded ? { top: props.stickyTop } : undefined}
      >
        <ProcessRowSelectCheckbox
          visible={selecting}
          selected={selected}
          label={processAccessibleLabel(process)}
          onToggle={
            selecting
              ? () =>
                  actions.toggleSelection({
                    kind: "kill",
                    key: rowKey,
                    hostId: killHostId,
                    pids: [process.pid],
                  })
              : null
          }
        />
        {row}
        <ProcessRowKillCell
          actions={props.actions}
          killHostId={props.killHostId}
          process={process}
          label={processAccessibleLabel(process)}
        />
      </div>
      {!expanded
        ? null
        : props.processRow.children.map((child) => (
            <ProcessTreeRow
              key={processRowKey(child.process)}
              processRow={child}
              ownerDepth={props.ownerDepth}
              stickyTop={props.stickyTop}
              labelMode="full"
              onToggleExpand={props.onToggleExpand}
              actions={props.actions}
              killHostId={props.killHostId}
              memoryMetric={props.memoryMetric}
            />
          ))}
    </div>
  );
}

function ProcessMetricPair(props: {
  readonly cpuPercent: number;
  readonly memoryBytes: number | null;
  readonly selfCpuPercent: number;
  readonly selfMemoryBytes: number | null;
  readonly treeCpuPercent: number;
  readonly treeMemoryBytes: number | null;
  readonly hasDescendants: boolean;
  readonly className: string;
}) {
  const app = use(ResourceCpuAppContext);
  const selfShare = hostCpuSharePercent(props.selfCpuPercent, app);
  const treeShare = hostCpuSharePercent(props.treeCpuPercent, app);
  const selfCores = hostCpuCoresLabel(props.selfCpuPercent, app);
  const treeCores = hostCpuCoresLabel(props.treeCpuPercent, app);
  const metrics = (
    <MetricPair
      cpuTooltip={!props.hasDescendants}
      cpu={{ perCorePercent: props.cpuPercent }}
      memoryBytes={props.memoryBytes}
      className={props.className}
    />
  );
  if (!props.hasDescendants) return metrics;
  return (
    <TooltipWrapper
      label={
        <div className="space-y-1 text-ui-xs">
          <div>
            Self:{" "}
            {selfShare === null
              ? UNAVAILABLE_DASH
              : formatCpuPercent(selfShare)}{" "}
            CPU{selfCores === null ? "" : ` (${selfCores})`} ·{" "}
            {formatMemoryBytesOrUnavailable(props.selfMemoryBytes)} memory
          </div>
          <div>
            Tree:{" "}
            {treeShare === null
              ? UNAVAILABLE_DASH
              : formatCpuPercent(treeShare)}{" "}
            CPU{treeCores === null ? "" : ` (${treeCores})`} ·{" "}
            {formatMemoryBytesOrUnavailable(props.treeMemoryBytes)} memory
          </div>
          {selfShare === null ? (
            <div>
              This host doesn't report how many processors it has, so there is
              no total to take a CPU share of.
            </div>
          ) : null}
        </div>
      }
      side="left"
      sideOffset={6}
      align="center"
    >
      <div className="shrink-0">{metrics}</div>
    </TooltipWrapper>
  );
}

function MetricPair(props: {
  readonly cpuTooltip: boolean;
  readonly cpu:
    | { readonly perCorePercent: number }
    | { readonly sharePercent: number };
  readonly memoryBytes: number | null;
  readonly className: string;
}) {
  const app = use(ResourceCpuAppContext);
  const share =
    "perCorePercent" in props.cpu
      ? hostCpuSharePercent(props.cpu.perCorePercent, app)
      : props.cpu.sharePercent;
  const perCore =
    "perCorePercent" in props.cpu
      ? props.cpu.perCorePercent
      : props.cpu.sharePercent * (app?.hostCpuCount ?? 0);
  const cores = hostCpuCoresLabel(perCore, app);
  return (
    <div className={cn(METRIC_COLS, props.className)}>
      <TooltipWrapper
        label={
          props.cpuTooltip
            ? (cores ??
              ("sharePercent" in props.cpu
                ? "Core count unavailable."
                : "This host doesn't report how many processors it has, so there is no total to take a CPU share of."))
            : null
        }
        side="left"
        sideOffset={6}
        align="center"
      >
        <span className={CPU_COL}>
          {share === null ? UNAVAILABLE_DASH : formatCpuPercent(share)}
        </span>
      </TooltipWrapper>
      <span className={MEM_COL}>
        {props.memoryBytes === null ? (
          <>
            <span aria-hidden="true">{UNAVAILABLE_DASH}</span>
            <span className="sr-only">Memory unavailable</span>
          </>
        ) : (
          formatMemoryBytes(props.memoryBytes)
        )}
      </span>
    </div>
  );
}

interface TaskRowBuildInput {
  readonly entries: readonly GlobalResourceEpicEntry[];
  readonly canvas: CanvasResourceSnapshot;
  readonly canvasIndex: CanvasResourceIndex;
  readonly recordByOwner: ReadonlyMap<string, EpicNodeRecord>;
  /** A live chat's kind, only where its projection names the row's host. */
  readonly titleKindByOwner: ReadonlyMap<string, ChatTitleKind>;
  readonly epicTitleById: ReadonlyMap<string, string>;
  readonly sortOption: ResourceSortOption;
  readonly memoryMetric: ResourceMemoryMetric;
}

/**
 * The owner kinds an agent's own program runs under - the only shell creators.
 * `terminal-agent` is a wire kind hosts still report; no projected agent has
 * it, so only its running rows can match.
 */
const AGENT_OWNER_KINDS = ["chat", "terminal-agent"] as const;

function isAgentOwnerKind(kind: ResourceOwnerKindWireV14): boolean {
  return AGENT_OWNER_KINDS.some((candidate) => candidate === kind);
}

function buildTaskRows(input: TaskRowBuildInput): TaskDisplayRow[] {
  const rows = input.entries.flatMap((entry): TaskDisplayRow[] => {
    if (entry.owners.length === 0) return [];
    const flatRows = entry.owners.map((snapshot) =>
      buildOwnerRow(snapshot, input),
    );
    const owners = nestShellsUnderCreators(flatRows, input).map((row) =>
      row.shells.length === 0
        ? row
        : { ...row, shells: sortOwnerRows(row.shells, input.sortOption) },
    );
    return [
      {
        entry,
        label: taskLabel(entry.epicId, input.canvas, input.epicTitleById),
        tabOrder: taskTabOrder(entry.epicId, input.canvas),
        // Top-level totals are already subtree-inclusive, so nesting a shell
        // under its creator moves where its usage is reported without changing
        // what the section header adds up to.
        cpuPercent: owners.reduce(
          (sum, owner) => sum + owner.treeCpuPercent,
          0,
        ),
        memoryBytes: sumCompleteMemoryBytes(
          owners.map((owner) => owner.treeMemoryBytes),
        ),
        owners: sortOwnerRows(owners, input.sortOption),
      },
    ];
  });
  return sortTaskRows(rows, input.sortOption);
}

function buildOwnerRow(
  snapshot: OwnerResourceSnapshotWireV15,
  input: TaskRowBuildInput,
): OwnerDisplayRow {
  const key = ownerKey(
    snapshot.owner.epicId,
    snapshot.owner.kind,
    snapshot.owner.ownerId,
    snapshot.owner.hostId,
  );
  const location = input.canvasIndex.locationByOwner.get(key) ?? null;
  const closedTile = input.canvasIndex.closedTileByOwner.get(key) ?? null;
  const record = input.recordByOwner.get(key) ?? null;
  const titleKind = input.titleKindByOwner.get(key) ?? "chat";
  const processRows = buildProcessRows({
    processes: snapshot.processes,
    expandedKeys: NO_EXPANDED_PROCESSES,
    fallback: snapshot,
    sortOption: input.sortOption,
    memoryMetric: input.memoryMetric,
  });
  return {
    snapshot,
    label: ownerLabel({
      snapshot,
      ref: ownerTileRef(location, closedTile),
      record,
      titleKind,
      liveArtifactTitle: null,
    }),
    canOpen: canOpenOwner(snapshot, location, closedTile, record),
    tabOrder:
      input.canvasIndex.tabOrderByOwner.get(key) ?? Number.MAX_SAFE_INTEGER,
    location,
    closedTile,
    record,
    titleKind,
    shells: [],
    synthetic: false,
    treeCpuPercent: processRows.treeCpuPercent,
    ownMemoryBytes: processRows.treeMemoryBytes,
    treeMemoryBytes: processRows.treeMemoryBytes,
  };
}

/**
 * Nests every shell row under a node for its creator. While the creator's own
 * agent program is running, that node IS its owner row; otherwise a Synthetic
 * Agent Row stands in. A shell whose creator names no agent this client can
 * resolve stays where it has always been - flat, at the task level.
 */
function nestShellsUnderCreators(
  rows: readonly OwnerDisplayRow[],
  input: TaskRowBuildInput,
): OwnerDisplayRow[] {
  const shells = rows.filter(
    (row) => row.snapshot.owner.kind === "managed-command",
  );
  if (shells.length === 0) return [...rows];
  const parents = rows.filter(
    (row) => row.snapshot.owner.kind !== "managed-command",
  );
  const runningCreators = new Map(
    parents
      .filter((row) => isAgentOwnerKind(row.snapshot.owner.kind))
      .map((row): [string, OwnerDisplayRow] => [
        row.snapshot.owner.ownerId,
        row,
      ]),
  );
  const syntheticCreators = new Map<string, OwnerDisplayRow>();
  const shellsByCreatorId = new Map<string, OwnerDisplayRow[]>();
  const unparented: OwnerDisplayRow[] = [];

  for (const shell of shells) {
    const creatorId = shell.snapshot.managedCommand?.createdByAgentId ?? "";
    let creator =
      runningCreators.get(creatorId) ??
      syntheticCreators.get(creatorId) ??
      null;
    if (creator === null) {
      creator = buildSyntheticAgentRow(creatorId, shell, input);
      if (creator !== null) syntheticCreators.set(creatorId, creator);
    }
    if (creator === null) {
      unparented.push(shell);
      continue;
    }
    const attached = shellsByCreatorId.get(creatorId);
    if (attached === undefined) shellsByCreatorId.set(creatorId, [shell]);
    else attached.push(shell);
  }

  const attachShells = (row: OwnerDisplayRow): OwnerDisplayRow => {
    if (!isAgentOwnerKind(row.snapshot.owner.kind)) return row;
    const attached = shellsByCreatorId.get(row.snapshot.owner.ownerId) ?? [];
    if (attached.length === 0) return row;
    return {
      ...row,
      shells: attached,
      treeCpuPercent: attached.reduce(
        (sum, shell) => sum + shell.treeCpuPercent,
        row.treeCpuPercent,
      ),
      treeMemoryBytes: sumCompleteMemoryBytes([
        row.ownMemoryBytes,
        ...attached.map((shell) => shell.treeMemoryBytes),
      ]),
    };
  };
  return [
    ...parents.map(attachShells),
    ...[...syntheticCreators.values()].map(attachShells),
    ...unparented,
  ];
}

/**
 * The Synthetic Agent Row for a creator whose own program is not running. Its
 * snapshot is an honest all-zero one: this agent really does own no processes
 * right now, which is what leaves the row with no kill affordance and no usage
 * of its own to report. `null` when nothing in this client names the creator -
 * the caller then leaves the shell flat rather than inventing an unknown node.
 */
function buildSyntheticAgentRow(
  creatorId: string,
  shell: OwnerDisplayRow,
  input: TaskRowBuildInput,
): OwnerDisplayRow | null {
  if (creatorId.length === 0) return null;
  const epicId = shell.snapshot.owner.epicId;
  for (const kind of AGENT_OWNER_KINDS) {
    const key = ownerKey(epicId, kind, creatorId, shell.snapshot.owner.hostId);
    const location = input.canvasIndex.locationByOwner.get(key) ?? null;
    const closedTile = input.canvasIndex.closedTileByOwner.get(key) ?? null;
    const record = input.recordByOwner.get(key) ?? null;
    if (location === null && closedTile === null && record === null) continue;
    const titleKind = input.titleKindByOwner.get(key) ?? "chat";
    const snapshot: OwnerResourceSnapshotWireV15 = {
      owner: {
        kind,
        hostId: shell.snapshot.owner.hostId,
        epicId,
        ownerId: creatorId,
      },
      sampledAt: shell.snapshot.sampledAt,
      rootPids: [],
      activeProcessName: null,
      processCount: 0,
      cpuPercent: 0,
      rssBytes: 0,
      pssBytes: 0,
      privateBytes: 0,
      processes: [],
      harnessId: null,
      managedCommand: null,
    };
    return {
      snapshot,
      label: ownerLabel({
        snapshot,
        ref: ownerTileRef(location, closedTile),
        record,
        titleKind,
        liveArtifactTitle: null,
      }),
      canOpen: canOpenOwner(snapshot, location, closedTile, record),
      tabOrder:
        input.canvasIndex.tabOrderByOwner.get(key) ?? Number.MAX_SAFE_INTEGER,
      location,
      closedTile,
      record,
      titleKind,
      shells: [],
      synthetic: true,
      treeCpuPercent: 0,
      ownMemoryBytes: 0,
      treeMemoryBytes: 0,
    };
  }
  return null;
}

/**
 * The owner rows currently on screen in a task section: a parent's shells
 * count only once the parent is expanded - by hand, or by the search
 * force-expand that reveals a shell whose parent failed to match on its own
 * terms (mirroring `buildOwnerProcessSearchProjection`). Kill targeting must
 * track exactly this: "Select all" must never reap a row the user cannot see.
 */
function visibleOwnerRowsForTask(
  task: TaskDisplayRow,
  searchQuery: string,
  liveOwnerTitleByKey: ReadonlyMap<string, string | null>,
  expandedOwners: ReadonlySet<string>,
): OwnerDisplayRow[] {
  // A matching task renders its owners with an empty query (no forcing), the
  // same substitution TaskResourceSection makes.
  const effectiveQuery = taskRowMatchesSearch(task, searchQuery)
    ? ""
    : searchQuery;
  const searchActive = normalizeResourceSearch(effectiveQuery).length > 0;
  return task.owners.flatMap((row) => {
    if (row.shells.length === 0) return [row];
    const key = ownerRowKey(row);
    let shellsVisible = expandedOwners.has(key);
    if (!shellsVisible && searchActive) {
      const label = resolvedOwnerLabel(
        row,
        liveOwnerTitleByKey.get(key) ?? null,
      );
      shellsVisible = !matchesResourceSearch(effectiveQuery, [
        ...taskSearchTerms(task),
        ...ownerMetadataSearchTerms(row, label),
      ]);
    }
    return shellsVisible ? [row, ...row.shells] : [row];
  });
}

function normalizeResourceSearch(searchQuery: string): string {
  return searchQuery.trim().toLowerCase();
}

function matchesResourceSearch(
  searchQuery: string,
  terms: readonly (string | number | null)[],
): boolean {
  const normalized = normalizeResourceSearch(searchQuery);
  if (normalized.length === 0) return true;
  const haystack = terms
    .map((term) => (term === null ? "" : String(term)))
    .join(" ")
    .toLowerCase();
  return normalized.split(/\s+/).every((token) => haystack.includes(token));
}

function processSearchTerms(
  process: ResourceProcessSnapshotWireV15,
): readonly (string | number | null)[] {
  return [
    // The descriptor's own label, since it is what the row displays; the raw
    // enum values behind it are never shown and so are not searchable.
    processLabel(process),
    process.name,
    process.command,
    process.pid,
    process.parentPid,
    process.rootPid,
  ];
}

function matchingProcessPidsForSearch(
  processes: readonly ResourceProcessSnapshotWireV15[],
  searchQuery: string,
  ancestorTerms: readonly (string | number | null)[],
): ReadonlySet<number> {
  const processByPid = new Map(
    processes.map((process) => [process.pid, process]),
  );
  return new Set(
    processes
      .filter((process) => {
        const lineageTerms: (string | number | null)[] = [...ancestorTerms];
        let current: ResourceProcessSnapshotWireV15 | undefined = process;
        const visitedPids = new Set<number>();
        while (current !== undefined && !visitedPids.has(current.pid)) {
          visitedPids.add(current.pid);
          lineageTerms.push(...processSearchTerms(current));
          current =
            current.parentPid === null
              ? undefined
              : processByPid.get(current.parentPid);
        }
        return matchesResourceSearch(searchQuery, lineageTerms);
      })
      .map((process) => process.pid),
  );
}

function taskRowMatchesSearch(
  task: TaskDisplayRow,
  searchQuery: string,
): boolean {
  return matchesResourceSearch(searchQuery, taskSearchTerms(task));
}

function taskSearchTerms(
  task: TaskDisplayRow,
): readonly (string | number | null)[] {
  return [task.label, task.entry.epicId];
}

function ownerMetadataSearchTerms(
  row: OwnerDisplayRow,
  label: string,
): readonly (string | number | null)[] {
  const snapshot = row.snapshot;
  return [
    label,
    ownerKindLabel(snapshot.owner.kind),
    harnessProviderSubtitle(
      snapshot.harnessId,
      snapshot.owner.kind,
      snapshot.activeProcessName,
    ),
    snapshot.owner.ownerId,
    snapshot.owner.hostId,
  ];
}

function resolvedOwnerLabel(
  row: OwnerDisplayRow,
  liveArtifactTitle: string | null,
): string {
  return ownerLabel({
    snapshot: row.snapshot,
    ref: ownerTileRef(row.location, row.closedTile),
    record: row.record,
    titleKind: row.titleKind,
    liveArtifactTitle,
  });
}

function ownerHierarchyMatchesSearch(
  task: TaskDisplayRow,
  row: OwnerDisplayRow,
  searchQuery: string,
  liveArtifactTitle: string | null,
): boolean {
  const label = resolvedOwnerLabel(row, liveArtifactTitle);
  const ownerTerms = [
    ...taskSearchTerms(task),
    ...ownerMetadataSearchTerms(row, label),
  ];
  return (
    matchesResourceSearch(searchQuery, ownerTerms) ||
    matchingProcessPidsForSearch(
      row.snapshot.processes,
      searchQuery,
      ownerTerms,
    ).size > 0
  );
}

function buildOwnerProcessSearchProjection(input: {
  readonly row: OwnerDisplayRow;
  readonly label: string;
  readonly processRows: OwnerProcessRows;
  readonly searchQuery: string;
  readonly taskTerms: readonly (string | number | null)[];
}): { readonly rows: OwnerProcessRows; readonly forcesExpanded: boolean } {
  const ownerTerms = [
    ...input.taskTerms,
    ...ownerMetadataSearchTerms(input.row, input.label),
  ];
  const ownerMatches = matchesResourceSearch(input.searchQuery, ownerTerms);
  const filteredRows = input.processRows.rootRows.flatMap((root) => {
    const rootTerms = [...ownerTerms, ...processSearchTerms(root.process)];
    const rootMatches = matchesResourceSearch(input.searchQuery, rootTerms);
    return filterProcessDisplayRowsForSearch(
      rootMatches ? [root] : root.children,
      input.searchQuery,
      rootMatches ? ownerTerms : rootTerms,
    );
  });
  return {
    rows: ownerMatches
      ? input.processRows
      : {
          ...input.processRows,
          rows: filteredRows,
          canExpand: filteredRows.length > 0,
        },
    forcesExpanded:
      normalizeResourceSearch(input.searchQuery).length > 0 && !ownerMatches,
  };
}

function filterTaskRowsForSearch(
  rows: readonly TaskDisplayRow[],
  searchQuery: string,
  liveOwnerTitleByKey: ReadonlyMap<string, string | null>,
): TaskDisplayRow[] {
  if (normalizeResourceSearch(searchQuery).length === 0) return [...rows];
  const matches = (row: OwnerDisplayRow, task: TaskDisplayRow): boolean =>
    ownerHierarchyMatchesSearch(
      task,
      row,
      searchQuery,
      liveOwnerTitleByKey.get(ownerRowKey(row)) ?? null,
    );
  return rows.flatMap((task): TaskDisplayRow[] => {
    if (taskRowMatchesSearch(task, searchQuery)) return [task];
    // A parent that matches keeps its whole subtree; one that does not survives
    // only on its matching shells, so searching a shell's name reveals it (the
    // parent force-expands, having failed to match on its own terms).
    const owners = task.owners.flatMap((owner): OwnerDisplayRow[] => {
      if (matches(owner, task)) return [owner];
      const shells = owner.shells.filter((shell) => matches(shell, task));
      if (shells.length === 0) return [];
      // The subtree totals must describe the shells that survived the filter,
      // not the ones it removed - the metrics tooltip renders them even while
      // the row itself is force-expanded.
      const droppedCpu = owner.shells.reduce(
        (sum, shell) =>
          shells.includes(shell) ? sum : sum + shell.treeCpuPercent,
        0,
      );
      return [
        {
          ...owner,
          shells,
          treeCpuPercent: owner.treeCpuPercent - droppedCpu,
          treeMemoryBytes: sumCompleteMemoryBytes([
            owner.ownMemoryBytes,
            ...shells.map((shell) => shell.treeMemoryBytes),
          ]),
        },
      ];
    });
    return owners.length === 0 ? [] : [{ ...task, owners }];
  });
}

function buildResourceSearchProjection(input: {
  readonly desktopApp: DesktopAppResourceUsage | null;
  readonly hostApp: AppResourceUsage | null;
  readonly other: OtherResourceUsage | null;
  readonly restricted: RestrictedResourceUsage | null;
  readonly taskRows: readonly TaskDisplayRow[];
  readonly liveOwnerTitleByKey: ReadonlyMap<string, string | null>;
  readonly searchQuery: string;
  readonly expandedOwners: ReadonlySet<string>;
}): ResourceSearchProjection {
  const desktopApp =
    input.desktopApp !== null &&
    desktopAppMatchesSearch(input.desktopApp, input.searchQuery)
      ? input.desktopApp
      : null;
  const hostApp =
    input.hostApp !== null &&
    hostAppMatchesSearch(input.hostApp, input.searchQuery)
      ? input.hostApp
      : null;
  const other =
    input.other !== null &&
    otherResourcesMatchSearch(input.other, input.searchQuery)
      ? input.other
      : null;
  const restricted =
    input.restricted !== null &&
    matchesResourceSearch(input.searchQuery, ["Restricted"])
      ? input.restricted
      : null;
  const taskRows = filterTaskRowsForSearch(
    input.taskRows,
    input.searchQuery,
    input.liveOwnerTitleByKey,
  );
  const visibleOwnerKeys = new Set(
    taskRows.flatMap((task) =>
      visibleOwnerRowsForTask(
        task,
        input.searchQuery,
        input.liveOwnerTitleByKey,
        input.expandedOwners,
      ).map(ownerRowKey),
    ),
  );
  const visibleKillKeys = buildSearchVisibleKillKeys({
    taskRows,
    other,
    searchQuery: input.searchQuery,
    liveOwnerTitleByKey: input.liveOwnerTitleByKey,
    expandedOwners: input.expandedOwners,
  });
  const active = normalizeResourceSearch(input.searchQuery).length > 0;
  const hasResults =
    desktopApp !== null ||
    hostApp !== null ||
    other !== null ||
    restricted !== null ||
    taskRows.length > 0;
  return {
    desktopApp,
    hostApp,
    other,
    restricted,
    taskRows,
    visibleOwnerKeys,
    visibleKillKeys,
    active,
    noResults: active && !hasResults,
  };
}

function buildSearchVisibleKillKeys(input: {
  readonly taskRows: readonly TaskDisplayRow[];
  readonly other: OtherResourceUsage | null;
  readonly searchQuery: string;
  readonly liveOwnerTitleByKey: ReadonlyMap<string, string | null>;
  readonly expandedOwners: ReadonlySet<string>;
}): ReadonlySet<string> {
  const { taskRows, other, searchQuery, liveOwnerTitleByKey, expandedOwners } =
    input;
  const visibleKeys = new Set<string>();
  for (const task of taskRows) {
    const taskMatches = taskRowMatchesSearch(task, searchQuery);
    for (const owner of visibleOwnerRowsForTask(
      task,
      searchQuery,
      liveOwnerTitleByKey,
      expandedOwners,
    )) {
      const key = ownerRowKey(owner);
      visibleKeys.add(key);
      const label = resolvedOwnerLabel(
        owner,
        liveOwnerTitleByKey.get(key) ?? null,
      );
      const taskTerms = taskSearchTerms(task);
      const ownerTerms = [
        ...taskTerms,
        ...ownerMetadataSearchTerms(owner, label),
      ];
      const ownerMatches =
        taskMatches || matchesResourceSearch(searchQuery, ownerTerms);
      const processKeys = ownerMatches
        ? owner.snapshot.processes.map(processRowKey)
        : searchVisibleProcessKeys(
            owner.snapshot.processes,
            searchQuery,
            ownerTerms,
          );
      for (const processKey of processKeys) visibleKeys.add(processKey);
    }
  }
  if (other === null) return visibleKeys;
  const otherMatches = matchesResourceSearch(searchQuery, ["Other"]);
  const otherProcessKeys = otherMatches
    ? other.processes.map(processRowKey)
    : searchVisibleProcessKeys(other.processes, searchQuery, ["Other"]);
  for (const processKey of otherProcessKeys) visibleKeys.add(processKey);
  if (!otherMatches) {
    const matchingRootPids = matchingOtherRootPids(
      other.processes,
      searchQuery,
    );
    for (const process of other.processes) {
      if (
        process.pid === process.rootPid &&
        matchingRootPids.has(process.pid)
      ) {
        visibleKeys.add(processRowKey(process));
      }
    }
  }
  return visibleKeys;
}

function searchVisibleProcessKeys(
  processes: readonly ResourceProcessSnapshotWireV15[],
  searchQuery: string,
  ancestorTerms: readonly (string | number | null)[],
): ReadonlySet<string> {
  const processByPid = new Map(
    processes.map((process) => [process.pid, process]),
  );
  const structuralRootPids = new Set(
    processes
      .filter(
        (process) =>
          process.parentPid === null || !processByPid.has(process.parentPid),
      )
      .map((process) => process.pid),
  );
  const matchingProcessPids = matchingProcessPidsForSearch(
    processes,
    searchQuery,
    ancestorTerms,
  );
  const visibleKeys = new Set<string>();
  for (const process of processes) {
    if (!matchingProcessPids.has(process.pid)) continue;
    let current: ResourceProcessSnapshotWireV15 | undefined = process;
    const visitedPids = new Set<number>();
    while (current !== undefined && !visitedPids.has(current.pid)) {
      visitedPids.add(current.pid);
      if (
        !structuralRootPids.has(current.pid) ||
        matchingProcessPids.has(current.pid)
      ) {
        visibleKeys.add(processRowKey(current));
      }
      current =
        current.parentPid === null
          ? undefined
          : processByPid.get(current.parentPid);
    }
  }
  return visibleKeys;
}

function desktopAppMatchesSearch(
  app: DesktopAppResourceUsage,
  searchQuery: string,
): boolean {
  if (
    matchesResourceSearch(searchQuery, ["Traycer Desktop", "Main"]) ||
    matchesResourceSearch(searchQuery, ["Traycer Desktop", "Renderer"])
  ) {
    return true;
  }
  const showOther =
    app.other.cpuSharePercent > 0 ||
    app.other.rssBytes > 0 ||
    app.other.processCount > 0;
  return (
    showOther &&
    matchesResourceSearch(searchQuery, ["Traycer Desktop", "Other"])
  );
}

function hostAppMatchesSearch(
  app: AppResourceUsage,
  searchQuery: string,
): boolean {
  if (matchesResourceSearch(searchQuery, ["Traycer Host"])) return true;
  return (
    app.process !== null &&
    matchesResourceSearch(searchQuery, [
      "Traycer Host",
      ...processSearchTerms(app.process),
    ])
  );
}

function otherResourcesMatchSearch(
  other: OtherResourceUsage,
  searchQuery: string,
): boolean {
  return (
    matchesResourceSearch(searchQuery, ["Other"]) ||
    matchingProcessPidsForSearch(other.processes, searchQuery, ["Other"]).size >
      0
  );
}

function matchingOtherRootPids(
  processes: readonly ResourceProcessSnapshotWireV15[],
  searchQuery: string,
): ReadonlySet<number> {
  if (matchesResourceSearch(searchQuery, ["Other"])) {
    return new Set(processes.map((process) => process.rootPid));
  }
  const matchingProcessPids = matchingProcessPidsForSearch(
    processes,
    searchQuery,
    ["Other"],
  );
  const matchingRootPids = new Set<number>();
  for (const process of processes) {
    if (matchingProcessPids.has(process.pid)) {
      matchingRootPids.add(process.rootPid);
    }
  }
  return matchingRootPids;
}

function filterProcessDisplayRowsForSearch(
  rows: readonly ProcessDisplayRow[],
  searchQuery: string,
  ancestorTerms: readonly (string | number | null)[],
): ProcessDisplayRow[] {
  return rows.flatMap((row): ProcessDisplayRow[] => {
    const rowTerms = [...ancestorTerms, ...processSearchTerms(row.process)];
    const children = filterProcessDisplayRowsForSearch(
      row.children,
      searchQuery,
      rowTerms,
    );
    const rowMatches = matchesResourceSearch(searchQuery, rowTerms);
    if (!rowMatches && children.length === 0) return [];
    if (children.length === 0) {
      return [
        {
          ...row,
          canExpand: false,
          expanded: false,
          searchForcesExpanded: false,
          hiddenCount: 0,
          children,
        },
      ];
    }
    return [
      {
        ...row,
        canExpand: true,
        expanded: true,
        searchForcesExpanded: true,
        hiddenCount: 0,
        children,
      },
    ];
  });
}

function filterOwnerProcessRowsForSearch(
  processRows: OwnerProcessRows,
  searchQuery: string,
  includeRoots: boolean,
  ancestorTerms: readonly (string | number | null)[],
): OwnerProcessRows {
  if (normalizeResourceSearch(searchQuery).length === 0) return processRows;
  const rows = filterProcessDisplayRowsForSearch(
    includeRoots ? processRows.rootRows : processRows.rows,
    searchQuery,
    ancestorTerms,
  );
  return {
    ...processRows,
    rows: includeRoots ? processRows.rows : rows,
    rootRows: includeRoots ? rows : processRows.rootRows,
    canExpand: rows.length > 0,
  };
}

function isPlainTerminalListKey(queryKey: readonly unknown[]): boolean {
  return hostQueryKeys.matchesMethodOnAnyHost(queryKey, "terminal.plain.list");
}

/**
 * Retained-tombstone evidence that `buildCanvasResourceIndex` consults through
 * `retainedPlainTerminalTombstoneBlocksClosedRestore`. It lives in Query, not
 * in the canvas snapshot, so the index has to observe it separately: a
 * tombstone that arrives before its presentation fanout leaves the closed-tile
 * row visible while `openResourceOwner` already rejects it, which reads to the
 * user as a click that does nothing. Only the tombstoned ids and the live
 * revision that could overtake them are folded in, so an ordinary projection
 * tick does not churn the index.
 */
function plainTerminalTombstoneEvidence(): string {
  const parts: string[] = [];
  for (const [queryKey, collection] of queryClient.getQueriesData<
    PlainTerminalCollection | undefined
  >({
    predicate: (query) => isPlainTerminalListKey(query.queryKey),
  })) {
    if (collection === undefined) continue;
    for (const [identityKey, revision] of Object.entries(
      collection.deletedRevisionByIdentity,
    )) {
      const live =
        collection.terminalsByIdentity[identityKey]?.record.revision ?? -1;
      parts.push(
        `${String(queryKey[1])}:${identityKey}:${String(revision)}:${String(live)}`,
      );
    }
  }
  return parts.sort().join("|");
}

function subscribeToPlainTerminalTombstones(
  onStoreChange: () => void,
): () => void {
  return subscribeToQueryFamily(
    queryClient,
    isPlainTerminalListKey,
    onStoreChange,
  );
}

function usePlainTerminalTombstoneEvidence(): string {
  // A string snapshot, so a list event that moves no tombstone re-derives it
  // but does not re-render. This panel only mounts while the popover is open.
  return useSyncExternalStore(
    subscribeToPlainTerminalTombstones,
    plainTerminalTombstoneEvidence,
  );
}

function buildCanvasResourceIndex(
  canvas: CanvasResourceSnapshot,
): CanvasResourceIndex {
  const locationByOwner = new Map<string, OpenOwnerLocation>();
  const tabOrderByOwner = new Map<string, number>();
  const openTabIds = new Set(canvas.openTabOrder);
  // Closing a task only removes its tab from the visible strip; its tab and
  // canvas stay preserved so reopening can restore the exact pane/tile focus.
  // Scan visible tabs first, then retained hidden tabs, so an open location
  // wins when duplicate task tabs contain the same owner.
  const indexedTabIds = [
    ...canvas.openTabOrder,
    ...Object.keys(canvas.tabsById).filter((tabId) => !openTabIds.has(tabId)),
  ];
  const candidates = indexedTabIds.flatMap((tabId) => {
    const tab = canvas.tabsById[tabId];
    const state = canvas.canvasByTabId[tabId];
    if (tab === undefined || state === undefined || state.root === null) {
      return [];
    }
    return collectPanes(state.root).flatMap((pane) =>
      pane.tabInstanceIds.flatMap((tileTabId): CanvasOwnerCandidate[] => {
        const ref = state.tilesByInstanceId[tileTabId];
        const ownerKind =
          ref === undefined ? null : resourceOwnerKindForRef(ref);
        if (ref === undefined || ownerKind === null) return [];
        const key = ownerKey(tab.epicId, ownerKind, ref.id, ref.hostId);
        return [
          {
            key,
            location: isOwnerNodeRef(ref)
              ? {
                  epicId: tab.epicId,
                  tabId,
                  paneId: pane.id,
                  tileTabId,
                  ref,
                }
              : null,
          },
        ];
      }),
    );
  });

  candidates.forEach((candidate, order) => {
    if (!tabOrderByOwner.has(candidate.key)) {
      tabOrderByOwner.set(candidate.key, order);
    }
    if (candidate.location !== null && !locationByOwner.has(candidate.key)) {
      locationByOwner.set(candidate.key, candidate.location);
    }
  });

  // A tile closed out of a tab's canvas keeps its payload in
  // `closedTilePayloadsByTabId`; index those refs so the owner row can reopen
  // the tile (terminals have no artifact record, so this preserved ref is the
  // only way to reconstruct their tile).
  const closedTileByOwner = new Map<string, ClosedOwnerTile>();
  for (const tabId of indexedTabIds) {
    const tab = canvas.tabsById[tabId];
    if (tab === undefined) continue;
    for (const payload of Object.values(
      canvas.closedTilePayloadsByTabId[tabId] ?? {},
    )) {
      const node = payload?.node;
      if (node === undefined || !isOwnerNodeRef(node)) continue;
      if (
        retainedPlainTerminalTombstoneBlocksClosedRestore({
          queryClient,
          epicId: tab.epicId,
          node,
        })
      ) {
        continue;
      }
      const ownerKind = resourceOwnerKindForRef(node);
      if (ownerKind === null) continue;
      const key = ownerKey(tab.epicId, ownerKind, node.id, node.hostId);
      if (!closedTileByOwner.has(key)) {
        closedTileByOwner.set(key, { tabId, node });
      }
    }
  }

  return { locationByOwner, closedTileByOwner, tabOrderByOwner };
}

/**
 * Every agent the snapshot can name, for the live-projection lookup: each
 * agent owner, plus each shell's creator - a creator whose own
 * program has exited has no owner row, and its Synthetic Agent Row needs the
 * same lookup to exist and to open. A plain terminal is not an agent.
 */
function collectLiveAgentRefs(
  entries: readonly GlobalResourceEpicEntry[],
): readonly LiveAgentRef[] {
  const byKey = new Map<string, LiveAgentRef>();
  for (const entry of entries) {
    for (const snapshot of entry.owners) {
      const owner = snapshot.owner;
      const agentId = liveAgentIdForSnapshot(snapshot);
      if (agentId === null) continue;
      const key = `${owner.epicId}\x1f${agentId}`;
      if (!byKey.has(key)) {
        byKey.set(key, {
          epicId: owner.epicId,
          agentId,
          processHostId: owner.hostId,
        });
      }
    }
  }
  return [...byKey.values()];
}

/** The agent a snapshot names: the owner itself, or the shell's creator. */
function liveAgentIdForSnapshot(
  snapshot: OwnerResourceSnapshotWireV15,
): string | null {
  const owner = snapshot.owner;
  if (isAgentOwnerKind(owner.kind)) return owner.ownerId;
  if (owner.kind !== "managed-command") return null;
  const creatorId = snapshot.managedCommand?.createdByAgentId ?? "";
  return creatorId.length === 0 ? null : creatorId;
}

interface LiveAgentRef extends RegisteredEpicAgentRef {
  readonly agentId: string;
  /** The host whose resource stream reported this agent's process. */
  readonly processHostId: string;
}

interface LiveOwnerAgent {
  readonly epicId: string;
  readonly agentId: string;
  readonly agent: RegisteredEpicLiveAgent;
  readonly hostId: string;
}

/**
 * Live agents keyed by owner key, every projected agent being a chat.
 *
 * An epic's projection spans hosts, and an agent id is host-minted rather than
 * globally unique, so a projection entry only describes THIS row when it names
 * the same host the process was reported from. A disagreement is dropped rather
 * than reconciled: enabling the row on the projection's host would open a tile
 * bound to a machine the process is not running on. A `null` projection host is
 * the legacy pre-`hostId` chat record, which names no host to disagree with, so
 * it keeps the wire owner's.
 */
function indexLiveAgentsByOwner(
  refs: readonly LiveAgentRef[],
  agents: readonly (RegisteredEpicLiveAgent | null)[],
): ReadonlyMap<string, LiveOwnerAgent> {
  const byOwner = new Map<string, LiveOwnerAgent>();
  refs.forEach((ref, index) => {
    const agent = agents[index] ?? null;
    if (agent === null) return;
    if (agent.hostId !== null && agent.hostId !== ref.processHostId) return;
    byOwner.set(ownerKey(ref.epicId, "chat", ref.agentId, ref.processHostId), {
      epicId: ref.epicId,
      agentId: ref.agentId,
      agent,
      hostId: ref.processHostId,
    });
  });
  return byOwner;
}

/**
 * The record behind an agent row: the live projection first (it is the one
 * source that knows about agents this window never created), the canvas's own
 * record list as the legacy fallback.
 */
function buildRecordByOwner(
  canvas: CanvasResourceSnapshot,
  liveAgentByOwner: ReadonlyMap<string, LiveOwnerAgent>,
): ReadonlyMap<string, EpicNodeRecord> {
  const records = new Map<string, EpicNodeRecord>(
    Object.entries(canvas.artifactTreeByEpicId).flatMap(
      ([epicId, epicRecords]) =>
        (epicRecords ?? []).flatMap((record): [string, EpicNodeRecord][] => {
          const kind = resourceOwnerKindForNodeType(record.type);
          if (kind === null) return [];
          return [[ownerKey(epicId, kind, record.id, record.hostId), record]];
        }),
    ),
  );
  for (const [key, live] of liveAgentByOwner) {
    // An untitled live agent keeps whatever name the legacy record had.
    records.set(key, {
      id: live.agentId,
      parentId: null,
      name: live.agent.title ?? records.get(key)?.name ?? "",
      type: "chat",
      hostId: live.hostId,
    });
  }
  return records;
}

function sortTaskRows(
  rows: readonly TaskDisplayRow[],
  sortOption: ResourceSortOption,
): TaskDisplayRow[] {
  const sorted = [...rows];
  switch (sortOption) {
    case "memory":
      sorted.sort((a, b) =>
        compareNullableMemoryDescending(a.memoryBytes, b.memoryBytes),
      );
      break;
    case "cpu":
      sorted.sort((a, b) => b.cpuPercent - a.cpuPercent);
      break;
    case "name":
      sorted.sort((a, b) => a.label.localeCompare(b.label));
      break;
    case "tab":
      sorted.sort((a, b) => a.tabOrder - b.tabOrder);
      break;
  }
  return sorted;
}

function sortDesktopProcessGroups(
  groups: readonly DesktopProcessGroupEntry[],
  sortOption: ResourceSortOption,
): readonly DesktopProcessGroupEntry[] {
  const sorted = [...groups];
  switch (sortOption) {
    case "memory":
      sorted.sort((a, b) => b.usage.rssBytes - a.usage.rssBytes);
      break;
    case "cpu":
      sorted.sort((a, b) => b.usage.cpuSharePercent - a.usage.cpuSharePercent);
      break;
    case "name":
      sorted.sort((a, b) => a.label.localeCompare(b.label));
      break;
    case "tab":
      // Process groups have no tab identity; keep the fixed
      // Main / Renderer / Other order.
      break;
  }
  return sorted;
}

function sortOwnerRows(
  rows: readonly OwnerDisplayRow[],
  sortOption: ResourceSortOption,
): OwnerDisplayRow[] {
  const sorted = [...rows];
  switch (sortOption) {
    case "memory":
      sorted.sort((a, b) =>
        compareNullableMemoryDescending(a.treeMemoryBytes, b.treeMemoryBytes),
      );
      break;
    case "cpu":
      sorted.sort((a, b) => b.treeCpuPercent - a.treeCpuPercent);
      break;
    case "name":
      sorted.sort((a, b) => a.label.localeCompare(b.label));
      break;
    case "tab":
      sorted.sort((a, b) => a.tabOrder - b.tabOrder);
      break;
  }
  return sorted;
}

/** Known values sort high-to-low; unavailable readings always sort last. */
function compareNullableMemoryDescending(
  left: number | null,
  right: number | null,
): number {
  if (left === null) return right === null ? 0 : 1;
  if (right === null) return -1;
  return right - left;
}

/**
 * The closed tile a row names, as the store holds it now: the row was built at
 * render, and its payload can have been retired since.
 */
function liveClosedOwnerTile(
  indexed: ClosedOwnerTile | null,
): ClosedOwnerTile | null {
  if (indexed === null) return null;
  const { instanceId } = indexed.node;
  const node =
    useEpicCanvasStore.getState().closedTilePayloadsByTabId[indexed.tabId]?.[
      instanceId
    ]?.node;
  if (
    node === undefined ||
    !isOwnerNodeRef(node) ||
    isTileInstanceUnrestorable(instanceId)
  ) {
    return null;
  }
  return { tabId: indexed.tabId, node };
}

function openResourceOwner(args: {
  readonly row: OwnerDisplayRow;
  readonly canvas: CanvasResourceSnapshot;
  readonly epicTitleById: ReadonlyMap<string, string>;
  readonly navigate: NavigateFn;
  readonly navigateNested: NavigateNestedFocus;
  readonly activeEpicId: string | null;
  readonly activeTabId: string | null;
  readonly desktopNestedFocusEnabled: boolean;
}): boolean {
  const location = args.row.location;
  if (location !== null) {
    commitOwnerFocus({
      epicId: location.epicId,
      tabId: location.tabId,
      name: undefined,
      focus: focusForOwner(args.row.snapshot),
      preparation: {
        kind: "activate-tile",
        paneId: location.paneId,
        tileTabId: location.tileTabId,
      },
      navigate: args.navigate,
      navigateNested: args.navigateNested,
      activeEpicId: args.activeEpicId,
      activeTabId: args.activeTabId,
      desktopNestedFocusEnabled: args.desktopNestedFocusEnabled,
    });
    return true;
  }

  const snapshot = args.row.snapshot;

  // No live tile, but the tile's payload survived its close (same store the
  // notification reopen path reads). Reopen the preserved ref in its original
  // tab - `setActiveTab` reinserts a hidden tab into the strip, and the
  // open-tile preparation re-adds the tile to that tab's canvas. This is the
  // only reopen path for terminals, whose refs (cwd, title) cannot be rebuilt
  // from the resource snapshot or an artifact record.
  const closedTile = liveClosedOwnerTile(args.row.closedTile);
  if (closedTile !== null) {
    if (
      rejectClosedPlainTerminalRestore({
        queryClient,
        epicId: snapshot.owner.epicId,
        node: closedTile.node,
      })
    ) {
      return false;
    }
    commitOwnerFocus({
      epicId: snapshot.owner.epicId,
      tabId: closedTile.tabId,
      name: undefined,
      focus: focusForOwner(snapshot),
      // A preserved tile the human already chose to keep once: reopening it is
      // a return to their own tab, not a glance at a new one.
      preparation: {
        kind: "open-tile",
        node: closedTile.node,
        gesture: "explicit",
      },
      navigate: args.navigate,
      navigateNested: args.navigateNested,
      activeEpicId: args.activeEpicId,
      activeTabId: args.activeTabId,
      desktopNestedFocusEnabled: args.desktopNestedFocusEnabled,
    });
    return true;
  }

  // A shell has no canvas node to reopen - its output window is built from the
  // command id alone, and the canvas's content-id dedup turns "open" into
  // "focus the one that is already there".
  if (snapshot.owner.kind === "managed-command") {
    commitOwnerFocus({
      epicId: snapshot.owner.epicId,
      tabId: null,
      name: taskLabel(snapshot.owner.epicId, args.canvas, args.epicTitleById),
      focus: focusForOwner(snapshot),
      preparation: {
        kind: "open-tile",
        node: makeManagedCommandOutputTileRef({
          commandId: snapshot.owner.ownerId,
          hostId: snapshot.owner.hostId,
        }),
        // Same glance every other shell door is (see
        // `useOpenManagedCommandOutput`): jumping from a resource row to the
        // log is a look, and the strip should not keep it unasked. `single` is
        // the gesture that lands a preview tab.
        gesture: "single",
      },
      navigate: args.navigate,
      navigateNested: args.navigateNested,
      activeEpicId: args.activeEpicId,
      activeTabId: args.activeTabId,
      desktopNestedFocusEnabled: args.desktopNestedFocusEnabled,
    });
    return true;
  }

  if (
    snapshot.owner.kind !== "chat" &&
    snapshot.owner.kind !== "terminal-agent"
  ) {
    return false;
  }
  // The row's record is the live projection's agent when this window has the
  // epic mounted (an agent created elsewhere has no other representation
  // here), else the canvas's own legacy record.
  const record = args.row.record;
  if (record === null) return false;
  if (record.type !== "chat") return false;
  commitOwnerFocus({
    epicId: snapshot.owner.epicId,
    tabId: null,
    name: taskLabel(snapshot.owner.epicId, args.canvas, args.epicTitleById),
    focus: focusForOwner(snapshot),
    preparation: {
      kind: "open-tile",
      node: {
        id: record.id,
        instanceId: uuidv4(),
        type: "chat",
        // The tile's `name` is the fallback `useEpicTabDisplayTitle` lands on
        // when the live doc has no title, and an untitled chat projects as
        // `null` there - so an unnamed record has to carry the render-tier
        // fallback itself, by its kind, exactly as the palette's openers do.
        name: displayTitle(record.name, args.row.titleKind),
        hostId: record.hostId,
      },
      gesture: "explicit",
    },
    navigate: args.navigate,
    navigateNested: args.navigateNested,
    activeEpicId: args.activeEpicId,
    activeTabId: args.activeTabId,
    desktopNestedFocusEnabled: args.desktopNestedFocusEnabled,
  });
  return true;
}

/**
 * Commits an owner's focus target through the nested-focus opener boundary.
 *
 * Same-route (the owner's tab is already the active route) delegates to
 * `useEpicNestedFocusNavigation` so the search patch, duplicate-target skip,
 * and desktop-only gating stay identical to every other in-place focus
 * change in the app.
 *
 * Cross-route passes an unresolved preparation payload to the top-level
 * navigation controller. The controller resolves/creates and activates the
 * exact header tab first, then prepares nested focus and issues one correlated
 * route navigation carrying that target.
 */
function commitOwnerFocus(args: {
  readonly epicId: string;
  readonly tabId: string | null;
  readonly name: string | undefined;
  readonly focus: EpicRouteFocus;
  readonly preparation: EpicPostResolvePreparation;
  readonly navigate: NavigateFn;
  readonly navigateNested: NavigateNestedFocus;
  readonly activeEpicId: string | null;
  readonly activeTabId: string | null;
  readonly desktopNestedFocusEnabled: boolean;
}): void {
  if (
    args.tabId !== null &&
    args.epicId === args.activeEpicId &&
    args.tabId === args.activeTabId
  ) {
    const tabId = args.tabId;
    args.navigateNested(
      args.epicId,
      tabId,
      () => prepareResourceTarget(tabId, args.preparation),
      "user",
    );
    return;
  }
  activateTabIntent(
    args.navigate,
    resourceEpicTabIntent({
      epicId: args.epicId,
      tabId: args.tabId,
      name: args.name,
      focus: args.focus,
      preparation: args.preparation,
      includeNestedFocus: args.desktopNestedFocusEnabled,
    }),
    undefined,
  );
}

function prepareResourceTarget(
  tabId: string,
  preparation: EpicPostResolvePreparation,
): NestedFocusTarget | null {
  const canvas = useEpicCanvasStore.getState();
  if (preparation.kind === "open-tile") {
    // `commitWithoutNavigation`: the caller already wrapped this in its own
    // `navigateNested`, so the open must not issue a second route write.
    return openTileWithNavigation(
      tileIntent(preparation.node, { tabId }, preparation.gesture, "direct_ui"),
      commitWithoutNavigation,
      // A person picked this row out of the resource popover. The navigator
      // above claims nothing either way, so this says who asked in case the
      // caller's wrapping `navigateNested` ever becomes this one's.
      { ...MANUAL_TILE_OPEN, provenance: "user" },
    );
  }
  return canvas.prepareSetActiveTileTabFocusTarget(
    tabId,
    preparation.paneId,
    preparation.tileTabId,
  );
}

// Terminals and shells are not artifacts, so neither has an artifact id to
// focus - the tile preparation is the whole of what they navigate to.
function focusForOwner(snapshot: OwnerResourceSnapshotWireV15): EpicRouteFocus {
  const kind = snapshot.owner.kind;
  return {
    focusedAt: Date.now(),
    focusArtifactId:
      kind === "terminal" || kind === "managed-command"
        ? undefined
        : snapshot.owner.ownerId,
    focusAgentPublicId: undefined,
    focusThreadId: undefined,
    migrationSource: undefined,
  };
}

function taskLabel(
  epicId: string,
  canvas: CanvasResourceSnapshot,
  epicTitleById: ReadonlyMap<string, string>,
): string {
  for (const tabId of canvas.openTabOrder) {
    const tab = canvas.tabsById[tabId];
    if (tab?.epicId === epicId && tab.name.length > 0) return tab.name;
  }
  const title = epicTitleById.get(epicId);
  if (title !== undefined && title.length > 0) return title;
  return "Task";
}

function taskTabOrder(epicId: string, canvas: CanvasResourceSnapshot): number {
  const index = canvas.openTabOrder.findIndex(
    (tabId) => canvas.tabsById[tabId]?.epicId === epicId,
  );
  return index === -1 ? Number.MAX_SAFE_INTEGER : index;
}

function ownerKey(
  epicId: string,
  kind: ResourceOwnerKindWireV14,
  ownerId: string,
  hostId: string,
): string {
  if (kind === "terminal") {
    return JSON.stringify([epicId, kind, hostId, ownerId]);
  }
  return `${epicId}\x1f${kind}\x1f${ownerId}`;
}

function ownerRowKey(row: OwnerDisplayRow): string {
  return ownerKey(
    row.snapshot.owner.epicId,
    row.snapshot.owner.kind,
    row.snapshot.owner.ownerId,
    row.snapshot.owner.hostId,
  );
}

function resourceOwnerKindForNodeType(
  type: string,
): ResourceOwnerKindWireV14 | null {
  if (type === "chat") return "chat";
  return null;
}

function resourceOwnerKindForRef(
  ref: EpicCanvasTileRef,
): ResourceOwnerKindWireV14 | null {
  if (ref.type === "terminal") return "terminal";
  return resourceOwnerKindForNodeType(ref.type);
}

function isOwnerNodeRef(ref: EpicCanvasTileRef): ref is EpicNodeRef {
  return ref.type === "terminal" || ref.type === "chat";
}

function ownerKindLabel(kind: ResourceOwnerKindWireV14): string {
  // Several owner kinds render side by side here, so a raw Terminal has to stay
  // distinguishable from an Agent using the Terminal interface - qualification
  // is warranted. It uses the interface axis rather than coining "Chat agent" /
  // "Terminal agent" as sibling nouns, which would restate the entity model the
  // rename removes.
  if (kind === "terminal") return "Terminal";
  if (kind === "terminal-agent") return "Agent (Terminal)";
  if (kind === "managed-command") {
    // The KIND, not this shell's name: it sits in a column of classes
    // ("Terminal", "Agent (Chat)"), and a monitor is a shell. The row title
    // beside it is where the monitor flag speaks.
    return MANAGED_COMMAND_NOUN;
  }
  return "Agent (messages)";
}

/**
 * Row title for a managed command. Its own description is the only name it
 * has - it is not a canvas node, so none of the tile/record fallbacks the
 * other owner kinds walk apply to it.
 *
 * Straight through `managedCommandTitle`, exactly as the Shells list names the
 * same shell: the owner frame carries `monitoring` precisely so one process
 * tree is not labelled two different ways. An owner the host sent without
 * naming (nothing does today) falls back to the umbrella noun rather than to a
 * third one - "Managed command" is the term the UI does not use.
 */
function managedCommandLabel(
  managedCommand: ManagedCommandOwnerWire | null,
): string {
  if (managedCommand === null) return MANAGED_COMMAND_NOUN;
  return managedCommandTitle(managedCommand);
}

// Subtitle beside the provider icon. Always non-empty so the icon never sits
// alone on its line: a known provider shows its friendly name ("Claude Code"),
// a harness-less owner (plain terminal) keeps its kind label; the running
// process name trails either when present.
function harnessProviderSubtitle(
  harnessId: string | null,
  kind: ResourceOwnerKindWireV14,
  activeProcessName: string | null,
): string {
  // A managed command already names itself in the row title, so its subtitle
  // spends the width on what is actually running instead of repeating it.
  if (kind === "managed-command") {
    return activeProcessName ?? MANAGED_COMMAND_NOUN;
  }
  const providerId = harnessId === null ? null : normalizeProviderId(harnessId);
  const base =
    providerId === null ? ownerKindLabel(kind) : agentProviderLabel(providerId);
  return activeProcessName === null ? base : `${base} · ${activeProcessName}`;
}

/**
 * The owner's tile ref for labelling - the live canvas tile when one is
 * open, otherwise the preserved closed-tile payload's ref, so a closed
 * terminal keeps its manually-set title readable after the tile leaves the
 * canvas.
 */
function ownerTileRef(
  location: OpenOwnerLocation | null,
  closedTile: ClosedOwnerTile | null,
): EpicNodeRef | null {
  return location?.ref ?? closedTile?.node ?? null;
}

function ownerLabel(input: {
  readonly snapshot: OwnerResourceSnapshotWireV15;
  readonly ref: EpicNodeRef | null;
  readonly record: EpicNodeRecord | null;
  readonly titleKind: ChatTitleKind;
  readonly liveArtifactTitle: string | null;
}): string {
  const { snapshot, ref, record, titleKind, liveArtifactTitle } = input;
  if (snapshot.owner.kind === "terminal") {
    if (ref?.type === "terminal" && ref.titleSource === "manual") {
      return ref.name;
    }
    return terminalSessionTitle({
      title: null,
      activeProcessName: snapshot.activeProcessName,
      currentCwd: null,
      taskHome: null,
    });
  }
  if (snapshot.owner.kind === "chat") {
    // An untitled chat falls back to its kind's name, the one the tile it
    // opens carries ("Untitled agent" when no live record on this host names
    // its kind; this light surface carries no first-user-message to derive
    // from).
    return displayTitle(
      liveArtifactTitle || ref?.name || record?.name || "",
      titleKind,
    );
  }
  if (snapshot.owner.kind === "managed-command") {
    return managedCommandLabel(snapshot.managedCommand);
  }
  if (liveArtifactTitle !== null) return liveArtifactTitle;
  if (ref !== null) return ref.name;
  if (record !== null) return record.name;
  return ownerKindLabel(snapshot.owner.kind);
}

function canOpenOwner(
  snapshot: OwnerResourceSnapshotWireV15,
  location: OpenOwnerLocation | null,
  closedTile: ClosedOwnerTile | null,
  record: EpicNodeRecord | null,
): boolean {
  if (location !== null) return true;
  if (closedTile !== null) return true;
  // A shell's output window is a pure pointer (command id + host), so it can
  // always be opened - there is no tile payload or artifact record to have lost.
  if (snapshot.owner.kind === "managed-command") return true;
  if (snapshot.owner.kind === "terminal") return false;
  return record !== null;
}

function memoryShareBarClass(memorySharePercent: number): string {
  if (memorySharePercent >= 35) return "bg-destructive/80";
  if (memorySharePercent >= 20) return "bg-amber-500/80";
  return "bg-foreground/40";
}

function processLabel(process: ResourceProcessSnapshotWireV15): string {
  if (process.descriptor !== null) {
    return chromiumProcessLabel(process.descriptor);
  }
  if (process.command !== null && process.command.trim().length > 0) {
    return process.command;
  }
  return `${process.name} (${process.pid})`;
}

/**
 * Chromium's descriptor labels are intentionally short and semantic, so two
 * renderer (or other same-role) rows need their numeric identity in controls'
 * accessible names. Keep the PID out of the visible label: it is an action
 * disambiguator, not display copy.
 */
function processAccessibleLabel(
  process: ResourceProcessSnapshotWireV15,
): string {
  const label = processLabel(process);
  return process.descriptor === null ? label : `${label}, PID ${process.pid}`;
}

function chromiumProcessLabel(
  descriptor: ChromiumProcessDescriptorWire,
): string {
  if (descriptor.role === "browser") {
    return descriptor.runtime === "sessions"
      ? "Browser sessions"
      : "Browser REPL";
  }
  const prefix = descriptor.runtime === "sessions" ? "Browser" : "Browser REPL";
  switch (descriptor.role) {
    case "renderer":
      return `${prefix} page`;
    case "gpu":
      return `${prefix} GPU`;
    case "network":
      return `${prefix} network`;
    case "storage":
      return `${prefix} storage`;
    case "audio":
      return `${prefix} audio`;
    case "utility":
      return `${prefix} utility`;
    case "subprocess":
      return `${prefix} subprocess`;
  }
}

function processLeafLabel(
  process: ResourceProcessSnapshotWireV15,
  hiddenCount: number,
): string {
  return leafLabelFrom(processLabel(process), hiddenCount);
}

/**
 * Compact label for an unattributed (Other) root: the executable basename
 * rather than the full command path, which for provider binaries is a long
 * install path that adds no signal at the collapsed level. The full command
 * remains visible on the expanded row.
 */
function processCompactLeafLabel(
  process: ResourceProcessSnapshotWireV15,
  hiddenCount: number,
): string {
  return leafLabelFrom(processBasename(process), hiddenCount);
}

function processBasename(process: ResourceProcessSnapshotWireV15): string {
  if (process.descriptor !== null) return processLabel(process);
  const source = process.name.length > 0 ? process.name : processLabel(process);
  const segments = source.split("/");
  const base = segments[segments.length - 1];
  return base.length > 0 ? base : source;
}

function leafLabelFrom(label: string, hiddenCount: number): string {
  if (hiddenCount === 0) return label;
  return `${label} (${countLabel(hiddenCount, "sub-process", "sub-processes")})`;
}

function processRowKey(process: ResourceProcessSnapshotWireV15): string {
  return `${process.rootPid}:${process.pid}`;
}

/**
 * Comparator for sibling process rows. Sorts on the SUBTREE aggregates, not a
 * process's own usage, so a parent with a heavy descendant bubbles above a
 * lighter sibling even while collapsed - matching the inclusive values the
 * collapsed rows display. "tab" has no meaning for OS processes; null keeps
 * the host's wire order.
 */
function processRowComparator(
  sortOption: ResourceSortOption,
): ((a: ProcessDisplayRow, b: ProcessDisplayRow) => number) | null {
  switch (sortOption) {
    case "memory":
      return (a, b) =>
        compareNullableMemoryDescending(a.treeMemoryBytes, b.treeMemoryBytes);
    case "cpu":
      return (a, b) => b.treeCpuPercent - a.treeCpuPercent;
    case "name":
      return (a, b) =>
        processLabel(a.process).localeCompare(processLabel(b.process));
    case "tab":
      return null;
  }
}

function buildProcessRows(input: {
  readonly processes: readonly ResourceProcessSnapshotWireV15[];
  readonly expandedKeys: ReadonlySet<string>;
  // Every call site passes a whole `@1.5` aggregate, so name the reading shape
  // the metric selector already takes rather than a narrower structural echo.
  readonly fallback: ResourceMemoryUsage & { readonly cpuPercent: number };
  readonly sortOption: ResourceSortOption;
  readonly memoryMetric: ResourceMemoryMetric;
}): OwnerProcessRows {
  const { processes, expandedKeys, fallback, sortOption, memoryMetric } = input;
  const fallbackMemoryBytes = resourceMemoryBytes(fallback, memoryMetric);
  if (processes.length === 0) {
    return {
      rows: [],
      rootRows: [],
      canExpand: false,
      selfCpuPercent: fallback.cpuPercent,
      selfMemoryBytes: fallbackMemoryBytes,
      treeCpuPercent: fallback.cpuPercent,
      treeMemoryBytes: fallbackMemoryBytes,
    };
  }

  const processByPid = new Map(
    processes.map((process) => [process.pid, process]),
  );
  const childrenByParent = processes.reduce((byParent, process) => {
    if (process.parentPid === null || !processByPid.has(process.parentPid)) {
      return byParent;
    }
    const siblings = byParent.get(process.parentPid) ?? [];
    siblings.push(process);
    byParent.set(process.parentPid, siblings);
    return byParent;
  }, new Map<number, ResourceProcessSnapshotWireV15[]>());

  // Rootness is purely structural: parentless, or parent outside this list.
  // `pid === rootPid` must NOT qualify — an owner can carry a second tracked
  // root that is an OS descendant of its first (e.g. a harness child under the
  // owner's PTY), and counting it as a root while `childrenByParent` also
  // attaches it under its in-list parent would double-count its subtree.
  const roots = processes.filter(
    (process) =>
      process.parentPid === null || !processByPid.has(process.parentPid),
  );
  const completeRoots = roots.length === 0 ? processes : roots;

  const compareRows = processRowComparator(sortOption);
  const sortSiblingRows = (
    siblingRows: readonly ProcessDisplayRow[],
  ): readonly ProcessDisplayRow[] =>
    compareRows === null ? siblingRows : [...siblingRows].sort(compareRows);

  const buildRow = (
    process: ResourceProcessSnapshotWireV15,
    depth: number,
    ancestors: ReadonlySet<number>,
  ): ProcessDisplayRow => {
    const childProcesses = (childrenByParent.get(process.pid) ?? []).filter(
      (child) => !ancestors.has(child.pid),
    );
    const nextAncestors = new Set(ancestors);
    nextAncestors.add(process.pid);
    const children = sortSiblingRows(
      childProcesses.map((child) => buildRow(child, depth + 1, nextAncestors)),
    );
    const treeCpuPercent = children.reduce(
      (sum, child) => sum + child.treeCpuPercent,
      process.cpuPercent,
    );
    const selfMemoryBytes = resourceMemoryBytes(process, memoryMetric);
    const treeMemoryBytes = sumCompleteMemoryBytes([
      selfMemoryBytes,
      ...children.map((child) => child.treeMemoryBytes),
    ]);
    return {
      process,
      selfMemoryBytes,
      depth,
      canExpand: children.length > 0,
      expanded: children.length > 0 && expandedKeys.has(processRowKey(process)),
      searchForcesExpanded: false,
      hiddenCount: children.reduce(
        (sum, child) => sum + 1 + child.hiddenCount,
        0,
      ),
      treeCpuPercent,
      treeMemoryBytes,
      children,
    };
  };

  const rootRows = sortSiblingRows(
    completeRoots.map((root) => buildRow(root, 0, new Set())),
  );
  const rows = rootRows.flatMap((root) => root.children);
  return {
    rows,
    rootRows,
    canExpand: rows.length > 0,
    selfCpuPercent: rootRows.reduce(
      (sum, root) => sum + root.process.cpuPercent,
      0,
    ),
    selfMemoryBytes: sumCompleteMemoryBytes(
      rootRows.map((root) => root.selfMemoryBytes),
    ),
    treeCpuPercent: rootRows.reduce(
      (sum, root) => sum + root.treeCpuPercent,
      0,
    ),
    treeMemoryBytes: sumCompleteMemoryBytes(
      rootRows.map((root) => root.treeMemoryBytes),
    ),
  };
}

function countLabel(count: number, singular: string, plural: string): string {
  return `${formatProcessCount(count)} ${count === 1 ? singular : plural}`;
}

/**
 * The strip's icon draws no number, so its hover carries the CPU reading - or
 * why there is none, which the bare icon would otherwise hide.
 */
function resourceTooltipLabel(
  scope: HostScope,
  hasExplicitPick: boolean,
  trigger: ResourceMonitorPopoverTrigger,
  cpuView: StatusBarResourceMetricView | null,
): string {
  const label = watchesNamedHost(scope, hasExplicitPick)
    ? `Resources · ${scope.hostLabel}`
    : "Resources";
  if (trigger.trigger !== "header-button" || trigger.form !== "strip") {
    return label;
  }
  if (cpuView === null) return label;
  if (cpuView.value !== null)
    return `${label} · CPU ${cpuView.value}${cpuView.cpuCoresLabel === null ? "" : ` (${cpuView.cpuCoresLabel})`}`;
  return cpuView.unavailableReason === null
    ? label
    : `${label} · ${cpuView.unavailableReason}`;
}

/** The Compact forms: one CPU reading, whatever Metrics says. */
function isCompactForm(form: BarReadingForm): boolean {
  return form === "strip" || form === "readout";
}

/** Every form but the bare icons prints numbers the stream feeds. */
function printsReadings(form: BarReadingForm): boolean {
  return form !== "glyph" && form !== "tile";
}

/**
 * Whether a closed trigger draws the readings at all: a custom trigger is a
 * readout (the status bar's segment), and a header button is one in every
 * form but the bare icons.
 */
function triggerPrintsReadings(
  trigger: ResourceMonitorPopoverTrigger,
): boolean {
  return trigger.trigger === "custom" || printsReadings(trigger.form);
}

/**
 * How the header button draws in each form: the glyph alone (phone header),
 * the rail's outlined tile, the top strip's CPU icon (warning-colored when hot), the expanded
 * strip's outlined "cpu N%" tile, or - Detailed - the chosen metrics, in the
 * top strip's bounded share of the header or as the side strip's full-width
 * block.
 */
function readingButtonLook(
  form: BarReadingForm,
  views: ReadonlyArray<StatusBarResourceMetricView>,
  cpuPercent: number | null,
): Pick<
  ComponentProps<typeof Button>,
  "variant" | "size" | "aria-label" | "className" | "children"
> {
  switch (form) {
    case "glyph":
      return {
        variant: "muted",
        size: "icon-sm",
        "aria-label": "Resources",
        className: undefined,
        children: <Cpu className="size-3.5" />,
      };
    case "tile":
      return {
        variant: "outline",
        size: "sm",
        "aria-label": "Resources",
        className: "w-full shadow-xs",
        children: <Cpu className="size-3.5" />,
      };
    case "strip":
      return {
        variant: "muted",
        size: "icon-sm",
        "aria-label": "Resources",
        className: undefined,
        children: (
          <Cpu
            className={cn(
              "size-3.5",
              isCpuWarning(cpuPercent) && RUNNING_LOW_TEXT_CLASS_NAME,
            )}
          />
        ),
      };
    case "readout":
      return {
        variant: "outline",
        size: "sm",
        "aria-label": statusBarResourceSegmentLabel(views),
        className: "w-full shadow-xs",
        children: <CpuReading view={views[0]} cpuPercent={cpuPercent} />,
      };
    case "inline":
      return {
        variant: "ghost",
        size: "sm",
        "aria-label": statusBarResourceSegmentLabel(views),
        className: "min-w-0 shrink",
        children: <ResourceReadout views={views} cpuPercent={cpuPercent} />,
      };
    case "rows":
      return {
        variant: "ghost",
        size: "inline",
        "aria-label": statusBarResourceSegmentLabel(views),
        className: "w-full",
        children: <ResourceReadout views={views} cpuPercent={cpuPercent} />,
      };
  }
}

/**
 * The resource readings on a reading button: the status bar segment's
 * metrics, drawn the same way, on the one line every bar reading uses
 * (`ReadingsLine`) - whole readings only. The chip rides at the head of the
 * line, so it centres with the readings it heads the way the usage tile's
 * provider icons do. With every metric switched off it says what it is,
 * and with not even that fitting it draws the chip alone - never a cut
 * label; the button's accessible name and tooltip still say "Resources".
 */
function ResourceReadout(props: {
  readonly views: ReadonlyArray<StatusBarResourceMetricView>;
  readonly cpuPercent: number | null;
}): ReactNode {
  const cpuWarning = isCpuWarning(props.cpuPercent);
  return (
    <ReadingsLine
      align="start"
      tone="muted"
      lead={<Cpu className="size-3.5" />}
      fallback={<Cpu className="size-3.5 shrink-0" />}
    >
      {props.views.length === 0 ? (
        <span>Resources</span>
      ) : (
        props.views.map((view) => (
          <StatusBarMetric
            key={view.metric}
            view={view}
            warning={view.metric === "cpu" && cpuWarning}
          />
        ))
      )}
    </ReadingsLine>
  );
}
