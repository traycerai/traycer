import { HeaderTabLabel } from "./header-tab-label";
import type { CSSProperties } from "react";
import { useDraftTaskReservation } from "@/stores/home/pending-task";
import type { ReactNode } from "react";
import { useSurfaceNotificationIndicatorState } from "@/components/notifications/notification-indicator-context";
import { HoverCard } from "@/components/ui/hover-card";
import { useEpicActivityStatus } from "@/hooks/epic/use-epic-activity-status";
import { useRegisteredEpicTitleGenerating } from "@/lib/epic-selectors";
import { cn } from "@/lib/utils";
import { SplitMemberChrome } from "./split-tab-chrome";
import { usePublishTravelOutline } from "./strip-selection-travel";
import { useSurfaceJoinPane } from "./surface-join-pane";
import { TabChromeBackground, TabColorEdgeLine } from "./tab-chrome-background";
import { useHeaderTabTitle } from "./header-tab-presentation";
import { TAB_BOX_CLASS } from "./tab-chrome-tokens";
import {
  tabAppearance,
  type HeaderTab,
  type HeaderTabAppearance,
} from "@/stores/tabs/types";
import type { NotificationIndicatorState } from "@/stores/notifications/notification-indicator-state";
import type { HeaderTabDragGhost } from "@/components/epic-canvas/dnd/dnd-store";
import { TabLeadingIcon } from "./tab-leading-icon";
import type { SheetJoinPane } from "./side-strip/side-tab-join";
import { SideTabHoverCardBody } from "./side-strip/side-tab-hover-card";
import { railBadgeOf } from "./side-strip/rail-badge-kind";
import { useSideTabLiveAgents } from "./side-strip/side-tab-live-agents";

/**
 * The active session tab needs background-coloured text and icons on its
 * full-strength `--warning-foreground` fill. Reversing the warning pair
 * preserves contrast. layout-editor/__tests__/layout-editor-contrast.test.ts
 * reads this constant to check 4.5:1 across palettes.
 *
 * Apply it on the content wrapper because headerTabClassName lacks session
 * state. The drag overlay and split preview share this visual.
 */
export const SESSION_TAB_LABEL_CLASS = "text-background";

interface HeaderTabVisualProps {
  readonly tab: HeaderTab;
  readonly appearance: HeaderTabAppearance | null;
  readonly indicatorState: NotificationIndicatorState;
  readonly displayName: string;
  readonly chrome: "own" | "member";
  readonly isActive: boolean;
  /** Whether the active tab runs into its task's sheet; see `TabChromeBackground`. */
  readonly joined: boolean;
  /** The selection is still sliding here; see `strip-selection-travel.ts`. */
  readonly concealed: boolean;
  readonly titleControl: ReactNode;
  readonly trailingControl: ReactNode;
  readonly leaderVisible: boolean;
  /**
   * Whether the hover card may open: shut while renaming, a drag source, or a
   * pair-merge preview is active on this tab - the same gate the vertical
   * strip's row applies (`hoverCardAllowed`, `side-tab-row.tsx`), so a hover
   * card never fights an in-flight rename input or drag ghost for the
   * pointer.
   */
  readonly enabled: boolean;
  /**
   * While a drop over this tab would split with it: what the tab draws in
   * place of its icon and title, the pair it will become (`SplitPairPreview`).
   * The tab's own box stays, joined when the tab is the active one.
   */
  readonly pairPreview: ReactNode | null;
}

/** The task whose title a tab shows: its own, or the one its draft's Send opens. */
function useTitleTaskId(tab: HeaderTab): string | null {
  const sendingTask = useDraftTaskReservation(
    tab.kind === "draft" ? tab.id : null,
  );
  return tab.kind === "epic" ? tab.epicId : (sendingTask?.epicId ?? null);
}

/** Shared tab paint; activation, drag registration and controls belong to callers. */
export function HeaderTabVisual(props: HeaderTabVisualProps) {
  const epicId = props.tab.kind === "epic" ? props.tab.epicId : null;
  const titleGenerationPending = useRegisteredEpicTitleGenerating(
    useTitleTaskId(props.tab),
  );
  const activityStatus = useEpicActivityStatus(epicId);
  const color = props.appearance?.colors.at(0) ?? null;
  const sessionColor = props.tab.kind === "sample-workspace" ? color : null;
  const badge = railBadgeOf(props.indicatorState);
  const agents = useSideTabLiveAgents(epicId);
  const joinPane = useSurfaceJoinPane(props.joined ? props.tab : null, "top");
  return (
    <>
      {props.chrome === "own" ? (
        <TabChrome
          isActive={props.isActive}
          joined={joinPane}
          concealed={props.concealed}
          color={color}
          session={sessionColor !== null}
        />
      ) : (
        <SplitMemberChrome focused={props.isActive} color={color} />
      )}
      {sessionColor === null ? null : (
        <SessionTabMark color={sessionColor} isActive={props.isActive} />
      )}
      {props.pairPreview ?? (
        <span
          className={cn(
            "relative z-20 flex min-w-0 flex-1 items-center justify-center gap-1.5 outline-none group-data-[tab-layout=shrink]/strip:overflow-hidden",
            sessionColor !== null && props.isActive && SESSION_TAB_LABEL_CLASS,
          )}
        >
          <TabLeadingIcon
            icon={props.tab.icon}
            titleGenerationPending={titleGenerationPending}
            activityStatus={activityStatus}
            indicatorState={props.indicatorState}
            tabId={props.tab.id}
            presentation="glyph"
          />
          {props.titleControl ?? (
            <span
              className="header-tab-label relative flex min-w-0 flex-1 items-center gap-1.5 text-left"
              data-leader-visible={props.leaderVisible}
            >
              <HoverCard
                trigger={
                  <span className="block min-w-0 flex-1">
                    <span
                      data-testid={`tab-title-${props.tab.kind}-${props.tab.id}`}
                      className="header-tab-title block"
                    >
                      <HeaderTabLabel title={props.displayName} />
                    </span>
                  </span>
                }
                content={
                  props.tab.kind === "sample-workspace" ? (
                    // A mode, not a task: no agents, so no "Idle" (matches the
                    // side strip's own sample-workspace body).
                    <div
                      data-testid="side-tab-hover-card-body"
                      className="flex flex-col gap-2"
                    >
                      <div className="text-ui-sm font-medium text-foreground">
                        {props.displayName}
                      </div>
                      <div className="text-muted-foreground">
                        Sample workspace
                      </div>
                    </div>
                  ) : (
                    <SideTabHoverCardBody
                      title={props.displayName}
                      epicId={epicId}
                      badge={badge}
                      agents={agents}
                    />
                  )
                }
                appearance="preview"
                semantics={{ role: "tooltip" }}
                side="bottom"
                align="center"
                sideOffset={4}
                enabled={props.enabled}
                open={null}
                onOpenChange={null}
                testId="header-tab-hover-card"
                className="w-[min(90vw,18rem)] p-3 text-ui-xs"
              />
              {props.trailingControl}
            </span>
          )}
        </span>
      )}
    </>
  );
}

/**
 * The sample workspace tab marks layout editing. layout-editor.css uses
 * :has([data-layout-session-tab]) to exempt it from strip dimming even
 * when the mark is hidden. TabChrome normally fills the active tab.
 * Forced colours keep a visible mark on the active tab too.
 */
function SessionTabMark(props: {
  readonly color: string;
  readonly isActive: boolean;
}) {
  return (
    <span
      aria-hidden
      // The state names itself and `layout-editor.css` paints it, beside the
      // dim rule that reads this same attribute. The tab's colour is the one
      // runtime value here, so it travels as a custom property and every fill
      // is a rule rather than a string built in JS.
      data-layout-session-tab={props.isActive ? "filled" : "rest"}
      // Where every tab's colour mark sits, at the cap's own weight.
      className="pointer-events-none absolute bottom-1 left-1/2 w-6 -translate-x-1/2 rounded-full"
      style={{ "--layout-session-tab-color": props.color } as CSSProperties}
    />
  );
}

export function HeaderTabPreview(props: {
  readonly tab: HeaderTab;
  readonly ghost: HeaderTabDragGhost | null;
  readonly chrome: "own" | "member";
  readonly isActive: boolean;
  readonly joined: boolean;
}) {
  const { displayName } = useHeaderTabTitle(props.tab);
  const indicatorState = useSurfaceNotificationIndicatorState(
    { epicId: props.tab.kind === "epic" ? props.tab.epicId : props.tab.id },
    null,
  );
  return (
    <HeaderTabVisual
      {...props}
      appearance={
        props.ghost === null ? tabAppearance(props.tab) : props.ghost.appearance
      }
      indicatorState={props.ghost?.indicatorState ?? indicatorState}
      displayName={displayName}
      concealed={false}
      titleControl={null}
      trailingControl={null}
      leaderVisible={false}
      // A drag ghost / split-preview visual, never a real tab: no hover
      // card, it would only fight the drag overlay for the pointer.
      enabled={false}
      pairPreview={null}
    />
  );
}

export function SplitFillableMemberVisual(props: {
  readonly label: string;
  readonly focused: boolean;
}) {
  return (
    <>
      <SplitMemberChrome focused={props.focused} color={null} />
      <span className="header-tab-title-text relative z-20 min-w-0 flex-1 text-left italic">
        {props.label}
      </span>
    </>
  );
}

/**
 * An inactive tab's colour: the edge-to-edge line, for every coloured tab (a
 * group member's chains with its siblings into one strip); the session tab
 * wears none.
 */
function InactiveColorMark(props: {
  readonly color: string | null;
  readonly session: boolean;
}) {
  if (props.color === null || props.session) return null;
  return <TabColorEdgeLine color={props.color} />;
}

export function TabChrome(props: {
  readonly isActive: boolean;
  /** The pane of its sheet the active tab runs into, or `null` unjoined. */
  readonly joined: SheetJoinPane | null;
  /**
   * The selection traveller is still on its way to this tab: the box stays
   * laid out but unpainted, so the traveller lands on exactly its rect and
   * the two swap without a seam.
   */
  readonly concealed: boolean;
  readonly color: string | null;
  /** The layout editor's own tab (L-87, L-163). See `borderColor` below. */
  readonly session: boolean;
}) {
  // While the traveller stands in for this box, it wears this box's colour.
  const concealed = props.isActive && props.concealed && !props.session;
  usePublishTravelOutline(concealed, props.color);
  if (!props.isActive) {
    return (
      <>
        <InactiveColorMark color={props.color} session={props.session} />
        <span
          aria-hidden
          data-testid="tab-hover-box"
          className={cn(
            TAB_BOX_CLASS,
            "bg-foreground/5 opacity-0 transition-opacity duration-150 ease-out group-focus-visible/tab:opacity-100 group-has-[:focus-visible]/tab:opacity-100 group-hover/tab:opacity-100",
          )}
        />
      </>
    );
  }
  // When a coloured tab joins its sheet, borderColor traces the cap,
  // bridge and feet. The editor tab marks a mode and keeps its separate box.
  const joined = props.session ? null : props.joined;
  return (
    <>
      {/* Concealed, it keeps its colour line until the traveller lands, so a
          group's line has no gap under the tab being travelled to. */}
      {concealed ? (
        <InactiveColorMark color={props.color} session={props.session} />
      ) : null}
      <TabChromeBackground
        // Keep the full warning fill and the sheet's border. A tint that
        // keeps 4.5:1 for ordinary text in built-in palettes (at most 4.5%)
        // nearly disappears. An amber stroke would merge with the dotted
        // frame within a quarter pixel.
        fill={
          props.session
            ? (props.color ?? "var(--color-background)")
            : "var(--color-background)"
        }
        borderColor={
          props.session
            ? "var(--canvas-border)"
            : (props.color ?? "var(--canvas-border)")
        }
        joined={joined}
        className={cn(
          "transition-opacity duration-300 ease-spring",
          props.concealed && "invisible",
        )}
      />
    </>
  );
}
