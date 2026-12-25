import type { KeyboardEvent, ReactNode } from "react";
import { House } from "lucide-react";
import { useLayoutRegion } from "@/components/layout-editor/use-layout-region";
import { NO_TAB_COLORS } from "@/stores/tabs/types";
import { FixedTabContextMenu } from "../tab-strip-context-menu";
import {
  SideTabRow,
  type SideRowFrame,
  type SideTabRowVariant,
} from "./side-tab-row";
import { NO_LIVE_AGENTS } from "./side-tab-live-agents";
import {
  FIXED_ROW_ICON_CLASS,
  swallowWhileMenuOpen,
  type SideFixedRowAlign,
} from "./side-fixed-row";
import { NO_TILE_COUNTS, SIDE_FIXED_ROW_TONE } from "./side-strip-tokens";

const HOME_LABEL = "Home";

interface SideHomeRowProps {
  readonly variant: SideTabRowVariant;
  /** The expanded row's alignment; the rail's tile is centred either way. */
  readonly align: SideFixedRowAlign;
  readonly isActive: boolean;
  readonly onActivate: () => void;
}

/**
 * Home in the vertical strip, inside Home's own menu (L-19): the same
 * pairing as the top strip's `HomeStripSlot`. It is not a strip tab, so it
 * has no drag, no close and no Alt-digit.
 */
export function SideHomeRow(props: SideHomeRowProps): ReactNode {
  return (
    <FixedTabContextMenu regionId="homeTab">
      <SideHomeRowBody {...props} />
    </FixedTabContextMenu>
  );
}

function SideHomeRowBody(props: SideHomeRowProps): ReactNode {
  const { variant, align, isActive, onActivate } = props;
  const { ref } = useLayoutRegion({ regionId: "homeTab", instanceId: null });
  const icon = <House className="size-4" />;
  const titleIcon = <House className={FIXED_ROW_ICON_CLASS[align]} />;
  const frame: SideRowFrame = {
    ref,
    role: "tab",
    tabIndex: 0,
    "aria-selected": isActive,
    "aria-label": HOME_LABEL,
    "data-testid": "tab-home",
    "data-tab-kind": "home",
    onMouseDownCapture: swallowWhileMenuOpen,
    onClickCapture: swallowWhileMenuOpen,
    onClick: onActivate,
    onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      onActivate();
    },
    className: "cursor-pointer [-webkit-app-region:no-drag]",
  };
  return (
    <SideTabRow
      frame={frame}
      variant={variant}
      shape="row"
      active={isActive}
      session={null}
      colors={NO_TAB_COLORS}
      titleIcon={titleIcon}
      tile={{ kind: "icon", icon }}
      badge={null}
      counts={NO_TILE_COUNTS}
      agents={NO_LIVE_AGENTS}
      status={null}
      section={align === "task-rows" ? SIDE_FIXED_ROW_TONE : null}
      unread={null}
      disclosure={null}
      title={HOME_LABEL}
      hoverCardBody={HOME_LABEL}
      // The expanded row already reads "Home"; only the rail's bare icon needs it said.
      hoverCardOnOverflow={variant === "expanded"}
      leaderBadge={null}
      close={null}
      dropIndicator={null}
      pairPreview={null}
      dragSource={false}
    />
  );
}
