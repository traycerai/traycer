import {
  DEFAULT_FACTORY_DASHBOARD_TABS,
  FACTORY_DASHBOARD_TAB_TITLE_MAX,
  type FactoryDashboardTab,
} from "@traycer/protocol/host/factory-dashboard";
import type { MenuItem } from "../../../parts";
import { useNavigator } from "../../../shell/navigator";
import { Confirm, Rename } from "../../../task/sheets";
import { Refusal } from "../../../task/writes";
import { supports, useTaskScope } from "../scope";
import { copyPeer, openCopyLayout } from "./CopyLayout";
import type { ChangeSurface } from "./surface";

// British for "Overview, Work and Usage", with no comma before "and".
const LIST = new Intl.ListFormat("en-GB", { type: "conjunction" });

/** Everything about the dashboard that is not on a chart. */
export function useDashboardMenu({
  surface,
  movable,
  canReset,
  onChange,
  onNewTab,
  onFilter,
  onImage,
}: {
  surface: ChangeSurface;
  /**
   * While a preview adds a tab, a place in the row is not one in the saved
   * order.
   */
  movable: boolean;
  canReset: (tab: FactoryDashboardTab) => boolean;
  onChange: (() => void) | null;
  onNewTab: (() => void) | null;
  /** `null` on a tab with no chart a label narrows. */
  onFilter: (() => void) | null;
  /** `null` where this phone cannot make an image of the tab. */
  onImage: ((wanted: "copy" | "share") => void) | null;
}): readonly MenuItem[] {
  const navigator = useNavigator();
  const scope = useTaskScope();
  const { dashboard, open, writes, canEdit } = surface;
  const { tabs } = dashboard;
  // The row draws a tab as its preview would leave it.
  const saved = tabs.find((tab) => tab.tabId === open.tab.tabId);
  const edited = canEdit && open.saved ? saved : undefined;
  return [
    group([
      item("Change dashboard", "wand.and.stars", onChange),
      item("New tab", "plus", onNewTab),
      item("Filter by label", "line.3.horizontal.decrease", onFilter),
    ]),
    group(
      edited === undefined
        ? []
        : [
            item("Rename tab", "pencil", () =>
              navigator.present({
                title: "Rename tab",
                detents: "fit",
                bare: true,
                render: () => (
                  <Rename
                    label="Rename tab"
                    value={edited.title}
                    save={async (title) => {
                      if (title.length > FACTORY_DASHBOARD_TAB_TITLE_MAX)
                        throw new Refusal(
                          `A tab's name can have up to ${String(FACTORY_DASHBOARD_TAB_TITLE_MAX)} characters.`,
                        );
                      await writes.renameTab(edited.tabId, title);
                    }}
                  />
                ),
              }),
            ),
            moveMenu(
              tabs.findIndex((tab) => tab.tabId === edited.tabId),
              movable && writes.holder === null ? tabs.length : null,
              (index) => void writes.moveTab(edited.tabId, index),
            ),
            tabs.length === 1
              ? { title: "Remove tab", symbol: "trash", disabled: true }
              : {
                  title: "Remove tab",
                  symbol: "trash",
                  destructive: true,
                  children: [
                    {
                      title: `Remove ${edited.title}`,
                      symbol: "trash",
                      destructive: true,
                      onPress: () => void writes.removeTab(edited.tabId),
                    },
                  ],
                },
          ],
    ),
    group([
      item(
        "Reset this tab to default",
        "arrow.counterclockwise",
        open.saved && saved !== undefined && canReset(saved)
          ? () => void writes.resetTab(saved.tabId)
          : null,
      ),
      item(
        "Reset all tabs to default",
        "arrow.counterclockwise",
        edited === undefined
          ? null
          : () =>
              navigator.present({
                title: "Reset all tabs to default?",
                detents: "fit",
                bare: true,
                render: () => (
                  <Confirm
                    title="Reset all tabs to default?"
                    body={resetBody(tabs)}
                    action="Reset all tabs"
                    destructive
                    refused={null}
                    failure="Couldn't reset the dashboard."
                    run={writes.resetAll}
                  />
                ),
              }),
      ),
    ]),
    group([
      item(
        "Copy layout to other tasks",
        "square.on.square",
        supports(copyPeer(scope), "host.factory.dashboard.copyLayout")
          ? () => openCopyLayout(navigator, scope, tabs)
          : null,
      ),
    ]),
    group(
      onImage === null
        ? []
        : [
            item("Copy image", "photo.on.rectangle", () => onImage("copy")),
            item("Share image", "square.and.arrow.up", () => onImage("share")),
          ],
    ),
    group([
      item("Account usage", "chart.bar", () => navigator.openSettings("usage")),
    ]),
  ].filter((entry) => entry.children?.length !== 0);
}

/** Its own block of the menu, between two lines. */
function group(entries: readonly (MenuItem | null)[]): MenuItem {
  return {
    title: "",
    inline: true,
    children: entries.filter((entry) => entry !== null),
  };
}

function item(
  title: string,
  symbol: NonNullable<MenuItem["symbol"]>,
  onPress: (() => void) | null,
): MenuItem | null {
  return onPress === null ? null : { title, symbol, onPress };
}

/** `count` is `null` while no tab can be moved. */
function moveMenu(
  at: number,
  count: number | null,
  onMove: (index: number) => void,
): MenuItem {
  const symbol = "arrow.left.arrow.right";
  if (count === null || count < 2)
    return { title: "Move tab", symbol, disabled: true };
  return {
    title: "Move tab",
    symbol,
    children: [
      {
        title: "Left",
        symbol: "arrow.left",
        disabled: at === 0,
        onPress: () => onMove(at - 1),
      },
      {
        title: "Right",
        symbol: "arrow.right",
        disabled: at === count - 1,
        onPress: () => onMove(at + 1),
      },
    ],
  };
}

/** Says which tabs a reset of the whole row brings back, and which it removes. */
function resetBody(tabs: readonly FactoryDashboardTab[]): string {
  const builtIn = LIST.format(
    DEFAULT_FACTORY_DASHBOARD_TABS.map((tab) => tab.title),
  );
  const own = tabs.filter((tab) => !tab.builtIn).map((tab) => tab.title);
  const brings = `Brings back ${builtIn} as they are in a new task`;
  return own.length === 0
    ? `${brings}.`
    : `${brings}, and removes ${LIST.format(own)}. To get ${own.length === 1 ? own[0] : "these tabs"} back later, ask an agent.`;
}
