import type { KeyboardEvent, ReactNode } from "react";
import { History, Settings } from "lucide-react";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { navigateToTabIntent } from "@/lib/tab-navigation";
import { tabResolveIntent } from "@/stores/tabs/registry";
import { isSettingsPath } from "@/stores/tabs/kinds/settings";
import { isHistoryPath } from "@/stores/tabs/kinds/history";
import { NO_TAB_COLORS, type HeaderTab } from "@/stores/tabs/types";
import {
  SideTabRow,
  type SideRowFrame,
  type SideTabRowVariant,
} from "./side-tab-row";
import { NO_LIVE_AGENTS } from "./side-tab-live-agents";
import { HEADER_STRIP_SCROLL_TEST_ID } from "../header-strip-geometry";
import {
  NO_TILE_COUNTS,
  SIDE_FIXED_ROW_ICON_CLASS,
  SIDE_FIXED_ROW_TONE,
} from "./side-strip-tokens";

const SYSTEM_TAB_ROW = {
  settings: { Icon: Settings, isPath: isSettingsPath },
  history: { Icon: History, isPath: isHistoryPath },
} as const;

/**
 * The Settings or History tab the person opened from its modal ("Open as a
 * tab"), while it is open: a fixed row above the task list's header, under
 * Home, drawn as Home's row is: the icon on the row's padding, where a task
 * title starts, the title after it, and the close where a task row's is. It
 * is not a task: it has no drag, no environment and no group.
 */
export function SideSystemTabRow(props: {
  readonly kind: "settings" | "history";
  readonly variant: SideTabRowVariant;
  readonly tabs: readonly HeaderTab[];
  readonly onClose: (tab: HeaderTab) => void;
}): ReactNode {
  const { kind, variant, tabs, onClose } = props;
  const { Icon, isPath } = SYSTEM_TAB_ROW[kind];
  const navigate = useNavigate();
  const active = useRouterState({
    select: (state) => isPath(state.location.pathname),
  });
  const tab = tabs.find((candidate) => candidate.kind === kind);
  if (tab === undefined) return null;
  const activate = (): void => {
    navigateToTabIntent(navigate, tabResolveIntent(tab), undefined);
  };
  const frame: SideRowFrame = {
    role: "tab",
    tabIndex: 0,
    "aria-selected": active,
    "aria-label": tab.name,
    "data-testid": `tab-${kind}-${kind}`,
    "data-tab-kind": kind,
    onClick: activate,
    onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      if (event.target !== event.currentTarget) return;
      event.preventDefault();
      activate();
    },
    className: "cursor-pointer [-webkit-app-region:no-drag]",
  };
  return (
    <SideTabRow
      frame={frame}
      variant={variant}
      shape="row"
      active={active}
      session={null}
      colors={NO_TAB_COLORS}
      titleIcon={<Icon className={SIDE_FIXED_ROW_ICON_CLASS} />}
      tile={{ kind: "icon", icon: <Icon className="size-4" /> }}
      badge={null}
      counts={NO_TILE_COUNTS}
      agents={NO_LIVE_AGENTS}
      status={null}
      section={SIDE_FIXED_ROW_TONE}
      unread={null}
      disclosure={null}
      title={tab.name}
      hoverCardBody={tab.name}
      hoverCardOnOverflow={variant === "expanded"}
      leaderBadge={null}
      close={{
        label: `Close ${tab.name}`,
        testId: `tab-close-${tab.kind}-${tab.id}`,
        disabled: false,
        onClose: () => {
          const hadFocus =
            document.activeElement instanceof HTMLElement &&
            document.activeElement.closest(
              `[data-testid="tab-${kind}-${kind}"]`,
            ) !== null;
          onClose(tab);
          // The row goes with the tab: keyboard focus moves to the open
          // tabs' list rather than falling to the page.
          if (hadFocus)
            document
              .querySelector<HTMLElement>(
                `[data-testid="${HEADER_STRIP_SCROLL_TEST_ID}"]`,
              )
              ?.focus();
        },
      }}
      dropIndicator={null}
      pairPreview={null}
      dragSource={false}
    />
  );
}
