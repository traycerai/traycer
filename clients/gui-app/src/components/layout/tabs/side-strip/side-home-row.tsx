import type { KeyboardEvent, ReactNode, SyntheticEvent } from "react";
import { House } from "lucide-react";
import { useLayoutRegion } from "@/components/layout-editor/use-layout-region";
import { NO_TAB_COLORS } from "@/stores/tabs/types";
import { HomeTabContextMenu } from "../tab-strip-context-menu";
import {
  SideTabRow,
  type SideRowFrame,
  type SideTabRowVariant,
} from "./side-tab-row";
import { NO_LIVE_AGENTS } from "./side-tab-live-agents";

const HOME_LABEL = "Home";

/**
 * What the expanded row lines its icon and label up with: the nav rows above
 * the open tabs, or the task list's section headings below it.
 */
export type SideHomeRowAlign = "nav-rows" | "section-headings";

interface SideHomeRowProps {
  readonly variant: SideTabRowVariant;
  /** The expanded row's alignment; the rail's tile is centred either way. */
  readonly align: SideHomeRowAlign;
  readonly isActive: boolean;
  readonly onActivate: () => void;
}

/**
 * The icon's room on the expanded row, whose own 8px padding comes first.
 * Under the nav rows its label stands where theirs do, after a 16px icon and a
 * 16px space. Over the task list the icon stands in a section heading's icon
 * column and the label where the heading's name starts: the heading's 6px
 * inset, its 20px fold chevron and their 8px gap, less the row's padding, put
 * the icon 26px in, with the heading's 8px gap after it.
 */
const TITLE_ICON_CLASS: Readonly<Record<SideHomeRowAlign, string>> = {
  "nav-rows": "size-4 me-4",
  "section-headings": "size-4 ms-6.5 me-2",
};

/**
 * Home in the vertical strip, inside Home's own menu (L-19): the same
 * pairing as the top strip's `HomeStripSlot`. It is not a strip tab, so it
 * has no drag, no close and no Alt-digit.
 */
export function SideHomeRow(props: SideHomeRowProps): ReactNode {
  return (
    <HomeTabContextMenu>
      <SideHomeRowBody {...props} />
    </HomeTabContextMenu>
  );
}

function SideHomeRowBody(props: SideHomeRowProps): ReactNode {
  const { variant, align, isActive, onActivate } = props;
  const { ref } = useLayoutRegion({ regionId: "homeTab", instanceId: null });
  const icon = <House className="size-4" />;
  const titleIcon = <House className={TITLE_ICON_CLASS[align]} />;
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
      inBlock={false}
      titleIcon={titleIcon}
      tile={{ kind: "icon", icon }}
      badge={null}
      agents={NO_LIVE_AGENTS}
      status={null}
      section={null}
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

/**
 * A touch held until Home's menu opens ends, as it lifts, in a mouse press and
 * a click on the row. Both are the hold's: the press would move focus to the
 * row, which closes the menu, and the click would open Home. The menu is the
 * shared region menu, which keeps its own open state, so the row reads it from
 * the trigger around it. A pointer's own press closes the menu before either.
 */
function swallowWhileMenuOpen(event: SyntheticEvent<HTMLDivElement>): void {
  const trigger = event.currentTarget.closest(
    '[data-slot="context-menu-trigger"]',
  );
  if (trigger?.getAttribute("data-state") !== "open") return;
  event.preventDefault();
  event.stopPropagation();
}
