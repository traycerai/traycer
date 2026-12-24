import { useLayoutEffect, type ReactNode } from "react";
import { useTopLevelStripPairPreview } from "@/components/epic-canvas/dnd/dnd-store";
import { LeaderDigitBadge } from "@/components/ui/leader-digit-badge";
import { leaderDigitFor } from "@/components/ui/leader-digit-shortcuts";
import { useEpicActivityStatus } from "@/hooks/epic/use-epic-activity-status";
import { useRegisteredEpicTitleGenerating } from "@/lib/epic-selectors";
import { NO_TAB_COLORS, type HeaderTab } from "@/stores/tabs/types";
import {
  StripTabContextMenu,
  StripTabTitleInput,
} from "../strip-tab-item-parts";
import { TabLeadingIcon } from "../tab-leading-icon";
import type { StripTabItem, StripTabItemInput } from "../use-strip-tab-item";
import { useLiveAgentsInStrip } from "./strip-agents-mode";
import type { SideTabLiveAgents } from "./agent-meter";
import { useSideTabLiveAgents } from "./side-tab-live-agents";
import { railBadgeOf, type RailBadgeKind } from "./rail-badge-kind";
import { sideTabSessionOf, type DropIndicator } from "./side-strip-item-input";
import { SIDE_TAB_TITLE_INPUT_CLASS } from "./side-strip-tokens";
import { RailSectionCard } from "./strip-section-detail";
import {
  sectionStyleOf,
  taskStatusOf,
  twoLineRowOf,
} from "./strip-section-row";
import type { StripTaskRow } from "./strip-sections";
import {
  stripAgentGroupId,
  stripTaskRowId,
  type StripTaskGroup,
} from "./strip-task-group";
import {
  SideTabRow,
  type SideTabRowShape,
  type SideTabRowStatus,
  type SideTabRowVariant,
} from "./side-tab-row";
import { SplitPairPreview } from "../split-pair-preview";
import { SideTabHoverCardBody } from "./side-tab-hover-card";
import { joinedAttribute, type SheetJoin } from "./side-tab-join";
import { sideTabTileOf, sideTabTitleIconOf } from "../tab-identity";
import { useTaskNeedsYouReading } from "./task-needs-you-reading";
import type { TaskCounts } from "./count-ping";
import { useMobileStripForm } from "../mobile-strip-form-context";
import { FLAGGED_FAILURE, type TaskFailures } from "./task-failures";
import { TaskFailedRead } from "./task-summary-bots";
import { hasUnreadNonTerminalFailure } from "@/components/notifications/notification-indicator-tones";
import { cn } from "@/lib/utils";

/**
 * One task tab's row over its `useStripTabItem` result, inside the tab's own
 * menu. The menu's trigger is a box-less wrapper, because the row takes its
 * element props through `frame` rather than as its own props.
 */
export function SideStripTabRow(props: {
  readonly item: Omit<StripTabItem, "rootRef">;
  readonly rootRef: (node: HTMLDivElement | null) => void;
  readonly input: StripTabItemInput;
  readonly variant: SideTabRowVariant;
  /** A row of its own, or a half of a split pair's row. */
  readonly shape: SideTabRowShape;
  /** Extend a stacked split member's pointer target across the gap. */
  readonly splitGap: "above" | "below" | null;
  readonly dropIndicator: DropIndicator;
  /** How this row joins its task's sheet; `null` for a plain row. */
  readonly joined: SheetJoin | null;
  /** The agents nested under this row, whose chevron and state it carries. */
  readonly group: StripTaskGroup | null;
  /** The strip's section and what it draws on this row; `null` in a list with no sections. */
  readonly section: StripTaskRow | null;
}): ReactNode {
  const { item, input, rootRef } = props;
  const { tab, isActive } = input;
  const epicId = tab.kind === "epic" ? tab.epicId : null;
  const activityStatus = useEpicActivityStatus(epicId);
  const titleGenerating = useRegisteredEpicTitleGenerating(epicId);
  const pairPreview = useTopLevelStripPairPreview(tab.kind, tab.id);
  const agents = useSideTabLiveAgents(epicId);
  const needsYou = useTaskNeedsYouReading(epicId, item.indicatorState);
  // The phone's rows draw the amber flag; the desktop list draws only a
  // counted number, so the desktop rail's tile does too.
  const phone = useMobileStripForm() !== null;
  const gapHitClass = splitGapHitClass(phone, props.variant, props.splitGap);
  const tileNeedsYou = phone || needsYou?.counted === true ? needsYou : null;
  // A strip listing its agents shows a task's state in the strip itself, so
  // its card is only the full title of a name the row cuts short.
  const titleOnlyCard = useLiveAgentsInStrip();
  const badge = railBadgeOf(item.indicatorState);
  const groupDisclosure = props.group?.disclosure ?? null;
  const row = props.section;
  const half = props.shape !== "row";
  const section = row === null ? null : sectionStyleOf(row, half, props.group);
  const statusFor = (failed: TaskFailures | null): SideTabRowStatus | null =>
    taskStatusOf({
      row,
      tabId: tab.id,
      indicator: item.indicatorState,
      agents,
      needsYou,
      failed,
      activityStatus,
      titleGenerating,
      group: props.group,
      half,
    });
  // The rail's tile falls back on the status glyph for a title with no letter.
  const leading = (
    <TabLeadingIcon
      icon={tab.icon}
      titleGenerationPending={titleGenerating}
      activityStatus={activityStatus}
      indicatorState={item.indicatorState}
      tabId={tab.id}
    />
  );
  const fullCard = fullCardOf({
    tab,
    title: item.displayName,
    variant: props.variant,
    row,
    badge,
    agents,
  });
  const rowFor = (failed: TaskFailures | null): ReactNode => (
    <StripTabContextMenu item={item} input={input}>
      <div className="contents">
        <TileCountsCapture
          publish={item.publishTileCounts}
          needsYou={tileNeedsYou}
          failed={failed}
        />
        <SideTabRow
          frame={{
            ...item.dragListeners,
            ...item.rootProps,
            ...joinedAttribute(props.joined),
            id: stripTaskRowId(tab.id),
            ...(groupDisclosure === null
              ? {}
              : {
                  "aria-expanded": groupDisclosure.expanded,
                  "aria-controls": stripAgentGroupId(tab.id),
                }),
            ref: rootRef,
            className: cn(
              "cursor-pointer [-webkit-app-region:no-drag]",
              gapHitClass,
            ),
          }}
          variant={props.variant}
          shape={props.shape}
          active={isActive}
          session={sideTabSessionOf(tab, isActive)}
          colors={item.appearance?.colors ?? NO_TAB_COLORS}
          titleIcon={sideTabTitleIconOf(tab.icon)}
          tile={
            // The session tab is a mode with its own icon, never a monogram.
            tab.kind === "sample-workspace"
              ? { kind: "icon", icon: leading }
              : sideTabTileOf({
                  title: item.displayTab.name,
                  titleGenerating,
                  fallback: leading,
                })
          }
          badge={badge}
          counts={{ needsYou: tileNeedsYou, failed }}
          agents={agents}
          status={statusFor(failed)}
          section={section}
          unread={tab.kind === "epic" ? item.indicatorState.unreadDone : null}
          disclosure={
            groupDisclosure === null
              ? null
              : {
                  expanded: groupDisclosure.expanded,
                  animate: groupDisclosure.animate,
                  controlsId: stripAgentGroupId(tab.id),
                  label: `${groupDisclosure.expanded ? "Hide" : "Show"} agents in ${item.displayName}`,
                  onToggle: groupDisclosure.toggle,
                }
          }
          title={
            item.rename.isEditing ? (
              <StripTabTitleInput
                item={item}
                tab={tab}
                className={SIDE_TAB_TITLE_INPUT_CLASS}
              />
            ) : (
              item.displayName
            )
          }
          hoverCardBody={
            titleOnlyCard ? (
              <div
                data-testid="side-tab-hover-card-body"
                className="text-ui-sm font-medium break-words text-foreground"
              >
                {item.displayName}
              </div>
            ) : (
              fullCard
            )
          }
          hoverCardOnOverflow={titleOnlyCard}
          leaderBadge={
            item.leaderBadge === null ? null : (
              <LeaderDigitBadge
                digit={leaderDigitFor(item.leaderBadge.index)}
                modifier={item.leaderBadge.modifier}
                ariaLabel={item.leaderBadge.hint}
                testId={`tab-digit-${leaderDigitFor(item.leaderBadge.index)}`}
                className={undefined}
              />
            )
          }
          close={{
            label: `Close ${item.displayName}`,
            testId: `tab-close-${tab.kind}-${tab.id}`,
            disabled: !item.canClose,
            onClose: item.close,
          }}
          dropIndicator={props.dropIndicator}
          pairPreview={
            pairPreview === null ? null : (
              <SplitPairPreview
                placement="side"
                side={pairPreview}
                title={item.displayName}
                testId="side-tab-pair-preview"
              />
            )
          }
          dragSource={item.isDragging}
        />
      </div>
    </StripTabContextMenu>
  );
  const flagged = hasUnreadNonTerminalFailure(item.indicatorState);
  // One failure reading for the row or tile, as the desktop task row reads
  // it: an open task counts its failed bots, any other row has the tab's flag.
  if (epicId === null) {
    return rowFor(flagged ? FLAGGED_FAILURE : null);
  }
  return (
    <TaskFailedRead taskId={epicId} fallback={flagged}>
      {rowFor}
    </TaskFailedRead>
  );
}

function splitGapHitClass(
  phone: boolean,
  variant: SideTabRowVariant,
  gap: "above" | "below" | null,
): string | null {
  if (phone || variant !== "expanded") return null;
  if (gap === "below")
    return "md:after:absolute md:after:inset-x-0 md:after:-bottom-1 md:after:h-1 md:after:content-['']";
  if (gap === "above")
    return "md:before:absolute md:before:inset-x-0 md:before:-top-1 md:before:h-1 md:before:content-['']";
  return null;
}

/**
 * The card body a row or tile opens when it is not showing the title alone. The
 * Activity rail's tile has no second line of its own, so the card of a task
 * that needs the person carries the one its row would. An expanded row's card
 * leaves out an unread reply: the row's bold title says it, and the card is
 * the row's description, so saying it again would repeat it.
 */
function fullCardOf(input: {
  readonly tab: HeaderTab;
  readonly title: string;
  readonly variant: SideTabRowVariant;
  readonly row: StripTaskRow | null;
  readonly badge: RailBadgeKind | null;
  readonly agents: SideTabLiveAgents;
}): ReactNode {
  const { tab, title } = input;
  if (tab.kind === "sample-workspace") {
    // A mode, not a task: no agents, so no "Idle".
    return (
      <div
        data-testid="side-tab-hover-card-body"
        className="flex flex-col gap-2"
      >
        <div className="text-ui-sm font-medium text-foreground">{title}</div>
        <div className="text-muted-foreground">Sample workspace</div>
      </div>
    );
  }
  const railRow =
    input.variant === "collapsed" ? twoLineRowOf(input.row) : null;
  if (railRow !== null) return <RailSectionCard title={title} row={railRow} />;
  return (
    <SideTabHoverCardBody
      title={title}
      epicId={tab.kind === "epic" ? tab.epicId : null}
      badge={
        input.variant === "expanded" && input.badge === "unread"
          ? null
          : input.badge
      }
      agents={input.agents}
    />
  );
}

/**
 * Hands the strip item the counts its tile draws, so the dragged copy, drawn
 * outside the strip's per-chat scopes, shows the same.
 */
function TileCountsCapture(props: {
  readonly publish: (counts: TaskCounts) => void;
  readonly needsYou: TaskCounts["needsYou"];
  readonly failed: TaskCounts["failed"];
}): null {
  const { publish, needsYou, failed } = props;
  useLayoutEffect(() => {
    publish({ needsYou, failed });
  }, [publish, needsYou, failed]);
  return null;
}
