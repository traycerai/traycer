import type { KeyboardEvent, ReactNode } from "react";
import { TracyGlyph } from "@/components/bots/tracy-glyph";
import { useLayoutRegion } from "@/components/layout-editor/use-layout-region";
import { NO_TAB_COLORS } from "@/stores/tabs/types";
import { FixedTabContextMenu } from "../tab-strip-context-menu";
import { tracyRowStatusOf, useTracyRowState } from "../tracy-row-state";
import {
  TRACY_ENTRY_LABEL,
  useOpenTracy,
  type TracyEntry,
} from "../use-tracy-entry";
import { railBadgeOf } from "./rail-badge-kind";
import {
  FIXED_ROW_ICON_CLASS,
  swallowWhileMenuOpen,
  type SideFixedRowAlign,
} from "./side-fixed-row";
import { SIDE_FIXED_ROW_TONE } from "./side-strip-tokens";
import { SideTabHoverCardBody } from "./side-tab-hover-card";
import {
  SideTabRow,
  type SideRowFrame,
  type SideTabRowVariant,
} from "./side-tab-row";

/**
 * Tracy in the vertical strip, after Home: a fixed row, so no drag, no close
 * and no Alt-digit, that is the assistant task's own tab. It carries that
 * task's unread name, counts and live agents, and is filled while it is in
 * front, as the other fixed rows are.
 */
export function SideTracyRow(props: {
  readonly variant: SideTabRowVariant;
  readonly align: SideFixedRowAlign;
  readonly entry: TracyEntry;
}): ReactNode {
  const { variant, align } = props;
  const { epicId, isActive } = props.entry;
  const { ref } = useLayoutRegion({ regionId: "tracyTab", instanceId: null });
  const state = useTracyRowState(epicId);
  const { open, isPending } = useOpenTracy();
  const badge = railBadgeOf(state.indicator);
  const unread = state.indicator.unreadDone;
  const expanded = variant === "expanded";
  const activate = (): void => open(() => undefined);
  const frame: SideRowFrame = {
    ref,
    role: "tab",
    tabIndex: 0,
    "aria-selected": isActive,
    "aria-disabled": isPending || undefined,
    "data-testid": "tab-tracy",
    "data-tab-kind": "tracy",
    onMouseDownCapture: swallowWhileMenuOpen,
    onClickCapture: swallowWhileMenuOpen,
    onClick: activate,
    onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      activate();
    },
    className: "cursor-pointer [-webkit-app-region:no-drag]",
  };
  return (
    <FixedTabContextMenu regionId="tracyTab">
      <SideTabRow
        frame={frame}
        variant={variant}
        shape="row"
        active={isActive}
        session={null}
        colors={NO_TAB_COLORS}
        titleIcon={
          <TracyGlyph size="xs" className={FIXED_ROW_ICON_CLASS[align]} />
        }
        // The rail alone: on the expanded row it would mute the name.
        tile={
          isPending && !expanded
            ? { kind: "generating" }
            : {
                kind: "icon",
                icon: <TracyGlyph size="xs" className={undefined} />,
              }
        }
        badge={badge}
        counts={state.counts}
        agents={state.agents}
        status={tracyRowStatusOf(epicId, state, isPending)}
        section={align === "task-rows" ? SIDE_FIXED_ROW_TONE : null}
        // Read, the row's name keeps a fixed row's tone. The rail's tile shows
        // no name, so it always says one to a screen reader.
        unread={expanded && !unread ? null : unread}
        disclosure={null}
        title={TRACY_ENTRY_LABEL}
        hoverCardBody={
          <SideTabHoverCardBody
            title={TRACY_ENTRY_LABEL}
            epicId={epicId}
            badge={badge}
            agents={state.agents}
          />
        }
        hoverCardOnOverflow={expanded}
        leaderBadge={null}
        close={null}
        dropIndicator={null}
        pairPreview={null}
        dragSource={false}
      />
    </FixedTabContextMenu>
  );
}
