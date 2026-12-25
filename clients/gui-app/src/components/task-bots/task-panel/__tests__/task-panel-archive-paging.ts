import { fireEvent, screen, within } from "@testing-library/react";
import { taskPanelLayout } from "@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout";

export const PAGE = 3;

/** A row's height and a viewport that the first page of the list overflows. */
const ROW_PX = 36;
const VIEWPORT_PX = 120;

/** Lays out the list so the first page overflows: only a scroll or a press reveals more. */
export function overflowFirstPage(): void {
  taskPanelLayout.setRowHeight(() => ROW_PX);
  taskPanelLayout.setViewport(VIEWPORT_PX);
}

function panelScroller(): HTMLElement {
  const scroller = screen.getByTestId("task-panel-bots").parentElement;
  if (scroller === null) throw new Error("the Bots list has no scroller");
  return scroller;
}

/** Scrolls the panel as a browser does: the DOM event, and the list's layout. */
export function scrollPanelTo(offset: number): void {
  fireEvent.scroll(panelScroller(), { target: { scrollTop: offset } });
  taskPanelLayout.scrollTo(offset);
}

export function scrollPanelToBottom(): void {
  const scroller = panelScroller();
  scrollPanelTo(scroller.scrollHeight - scroller.clientHeight);
}

function listRows(): HTMLElement[] {
  return Array.from(
    screen
      .getByTestId("task-panel-bots")
      .querySelectorAll<HTMLElement>("[data-row-key]"),
  );
}

const PARENT_ROWS =
  '[data-testid="task-panel-bot-row"], [data-testid="task-panel-archived-bot-row"]';

/** The rows drawn under a bot or archived bot, up to the next one, in order. */
export function rowsUnder(parentId: string): HTMLElement[] {
  const rows = listRows();
  const start = rows.findIndex((row) =>
    Array.from(row.querySelectorAll<HTMLElement>(PARENT_ROWS)).some(
      (parent) => parent.dataset.chatId === parentId,
    ),
  );
  if (start === -1) throw new Error(`no row for ${parentId}`);
  const rest = rows.slice(start + 1);
  const end = rest.findIndex((row) => row.querySelector(PARENT_ROWS) !== null);
  return end === -1 ? rest : rest.slice(0, end);
}

export function archivedThreadIdsUnder(parentId: string): string[] {
  return rowsUnder(parentId).flatMap((row) =>
    Array.from(
      row.querySelectorAll<HTMLElement>(
        '[data-testid="task-panel-archived-thread-row"]',
      ),
      (element) => element.dataset.chatId ?? "",
    ),
  );
}

/** The archived bots drawn, in order. */
export function archivedBotIds(): string[] {
  return screen
    .queryAllByTestId("task-panel-archived-bot-row")
    .map((row) => row.dataset.chatId ?? "");
}

export function showMoreThreads(parentId: string): HTMLElement | null {
  for (const row of rowsUnder(parentId)) {
    const button = within(row).queryByRole("button", {
      name: /^Show more threads for /,
    });
    if (button !== null) return button;
  }
  return null;
}

/** The archived bot's Show threads / Hide threads button. */
export function threadsToggle(botId: string): HTMLElement | null {
  const row = screen
    .getAllByTestId("task-panel-archived-bot-row")
    .find((candidate) => candidate.dataset.chatId === botId);
  if (row === undefined) throw new Error(`no archived row for ${botId}`);
  return within(row).queryByRole("button", {
    name: /^(Show|Hide) threads for /,
  });
}
