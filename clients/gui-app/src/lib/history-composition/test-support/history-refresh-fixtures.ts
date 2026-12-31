import {
  historyPanelElement,
  routedHistoryElement,
  settledPoolHistoryPage,
  USER_ID,
} from "@/lib/history-composition/test-support/history-answering-peer-integration";
import {
  row,
  tick,
  type HistoryServer,
  type Reply,
} from "@/lib/history-composition/test-support/history-on-screen";
import { act, fireEvent, render, screen } from "@testing-library/react";
import {
  createContext,
  createElement,
  useContext,
  type ReactElement,
} from "react";
import type {
  ListTasksRequest,
  ListTasksResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import { SidebarTaskHistory } from "@/components/layout/shell/sidebar-task-history";
import { observeOwnHistoryRecordChange } from "@/hooks/home/use-optimistic-activity-history-items";
import { settledPoolTailPageAt16 } from "@/lib/history-composition/test-support/history-wire-fixtures";
import { parseHistorySearch } from "@/lib/history-search";

/** Past the activity layer's debounce. */
export const AFTER_ACTIVITY_DEBOUNCE_MS = 1_000;

export function twoPages(params: ListTasksRequest): Promise<ListTasksResponse> {
  return Promise.resolve(
    params.cursor === undefined
      ? settledPoolHistoryPage([row("listed")], true, "page-two")
      : settledPoolTailPageAt16([row("older")], {
          hasMore: false,
          nextCursor: undefined,
        }),
  );
}

export function shortFirstPage(
  params: ListTasksRequest,
): Promise<ListTasksResponse> {
  return Promise.resolve(
    params.cursor === undefined
      ? settledPoolHistoryPage([row("top"), row("bottom")], true, "page-two")
      : settledPoolTailPageAt16([row("older")], {
          hasMore: false,
          nextCursor: undefined,
        }),
  );
}

export const unavailable: Reply = () =>
  Promise.reject(new Error("list unavailable"));

export interface MountedPanel {
  readonly showPane: (visible: boolean) => void;
  readonly unmount: () => void;
}

export async function mountPanel(
  server: HistoryServer,
  search: object,
): Promise<MountedPanel> {
  const panel = historyPanelElement(
    server.queryClient,
    server.binding,
    parseHistorySearch({ ...search }),
  );
  const inPane = (visible: boolean): ReactElement =>
    createElement(PaneVisibilityContext.Provider, { value: visible }, panel);
  const view = render(inPane(true));
  await server.settle();
  return {
    showPane: (visible) => view.rerender(inPane(visible)),
    unmount: view.unmount,
  };
}

export function ownActivity(taskId: string): void {
  act(() => {
    observeOwnHistoryRecordChange(USER_ID, taskId, Date.now());
  });
}

export function openMoreMenu(): void {
  fireEvent.keyDown(screen.getByRole("button", { name: "More" }), {
    key: "Enter",
  });
}

export async function press(name: string): Promise<void> {
  fireEvent.click(screen.getByRole("button", { name }));
  await tick(0);
}

export async function startSelecting(): Promise<void> {
  openMoreMenu();
  fireEvent.click(screen.getByRole("menuitem", { name: "Select tasks" }));
  await tick(0);
}

export async function showMore(): Promise<void> {
  fireEvent.click(screen.getByTestId("epics-list-show-more"));
  await tick(0);
}

export const SidebarShown = createContext(true);

function PhoneSidebar(): ReactElement {
  return createElement(SidebarTaskHistory, {
    onNavigate: () => undefined,
    shown: useContext(SidebarShown),
    surface: "menu",
  });
}

export function phoneSidebar(server: HistoryServer): ReactElement {
  return routedHistoryElement(server.queryClient, server.binding, PhoneSidebar);
}
