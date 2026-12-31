import { expect, type Locator, type Page } from "@playwright/test";
import type {
  FactoryDashboardNotice,
  FactoryDashboardPersonEdit,
  FactoryDashboardRequest,
  FactoryDashboardRequestAbout,
  FactoryDashboardV2,
  FactoryWidgetV2,
  HostFactoryDashboardRequestRequest,
} from "@traycer/protocol/host/factory-dashboard";
import { boxOf, fixture, type Box } from "./fixtures.ts";

/** The part of the fixture page's probe these specs drive. */
declare global {
  interface Window {
    __taskDashboard?: {
      readonly task: {
        readonly dashboard: () => FactoryDashboardV2;
        readonly writes: () => readonly string[];
        readonly request: (requestId: string) => FactoryDashboardRequest;
        readonly send: (requestId: string) => void;
        readonly preview: (
          requestId: string,
          edits: readonly FactoryDashboardPersonEdit[],
        ) => void;
        readonly refuse: (requestId: string, reason: string) => void;
        readonly agentEdits: (
          agentId: string,
          edits: readonly FactoryDashboardPersonEdit[],
          items: FactoryDashboardNotice["items"],
        ) => void;
        readonly personEdits: (
          edits: readonly FactoryDashboardPersonEdit[],
        ) => void;
        readonly holdWrites: () => () => void;
        readonly handlers: {
          readonly "host.factory.dashboard.request"?: (
            request: HostFactoryDashboardRequestRequest,
          ) => unknown;
        };
      };
      readonly refresh: () => Promise<void>;
      readonly draft: (chatId: string) => string;
      readonly takeDraft: (chatId: string, sent: boolean) => void;
      readonly openChats: () => readonly string[];
      readonly agentRemovesTab: (tabId: string) => Promise<void>;
      readonly tabIds: () => readonly string[];
    };
  }
}

/** Noon of the fixture's day, `DASHBOARD_NOW` in its figures. */
export const PAGE_NOW = Date.UTC(2026, 11, 21, 12);

/** Two of the fixture task's agents. */
export const BOOT_AGENT = { id: "agent-boot", title: "Boot time" } as const;
export const REVIEWS_AGENT = { id: "agent-reviews", title: "Reviews" } as const;

/** Loads the page on its own day; `params` is its query. */
export async function loadDashboard(page: Page, params: string): Promise<void> {
  await page.clock.install({ time: PAGE_NOW });
  await page.goto(`${fixture("task-dashboard")}?${params}`);
}

export async function openDialog(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Open dashboard" }).click();
  await expect(
    page.getByRole("tablist", { name: "Dashboard tabs" }),
  ).toBeVisible();
}

export async function reopenAfter(page: Page): Promise<void> {
  await page.evaluate(() => window.__taskDashboard?.refresh());
  await openDialog(page);
}

export function held(page: Page): Promise<FactoryDashboardV2> {
  return page.evaluate(() => {
    const probe = window.__taskDashboard;
    if (probe === undefined) throw new Error("no probe");
    return probe.task.dashboard();
  });
}

export function writes(page: Page): Promise<readonly string[]> {
  return page.evaluate(() => window.__taskDashboard?.task.writes() ?? []);
}

export function requestState(page: Page, requestId: string): Promise<string> {
  return page.evaluate((id) => {
    const probe = window.__taskDashboard;
    if (probe === undefined) throw new Error("no probe");
    return probe.task.request(id).state;
  }, requestId);
}

/** A chart of a tab as the computer holds it, or `null`. */
export async function heldChart(
  page: Page,
  tabId: string,
  widgetId: string,
): Promise<FactoryWidgetV2 | null> {
  const dashboard = await held(page);
  const tab = dashboard.tabs.find((entry) => entry.tabId === tabId);
  return tab?.effective.find((entry) => entry.widgetId === widgetId) ?? null;
}

export async function chartOf(
  page: Page,
  tabId: string,
  widgetId: string,
): Promise<FactoryWidgetV2> {
  const widget = await heldChart(page, tabId, widgetId);
  if (widget === null) throw new Error(`no chart ${widgetId} on ${tabId}`);
  return widget;
}

/** Writes `note` in the open form, sends it, and gives back the new request. */
export async function continueInChat(
  page: Page,
  field: string,
  note: string,
): Promise<FactoryDashboardRequest> {
  await page.getByRole("textbox", { name: field }).fill(note);
  await page.getByRole("button", { name: "Continue in chat" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const request = (await held(page)).requests.at(-1);
  if (request === undefined) throw new Error("no request was made");
  return request;
}

/** The person presses send in the chat that holds the request. */
export async function sendDraft(
  page: Page,
  request: FactoryDashboardRequest,
): Promise<void> {
  const chatId = request.agentId;
  if (chatId === null) throw new Error("the request names no chat");
  await page.evaluate(
    (id) => window.__taskDashboard?.takeDraft(id, true),
    chatId,
  );
}

export async function preview(
  page: Page,
  requestId: string,
  edits: readonly FactoryDashboardPersonEdit[],
): Promise<void> {
  await page.evaluate(
    ([id, sent]) => window.__taskDashboard?.task.preview(id, sent),
    [requestId, edits] as const,
  );
}

export async function agentEdits(
  page: Page,
  agentId: string,
  edits: readonly FactoryDashboardPersonEdit[],
  items: FactoryDashboardNotice["items"],
): Promise<void> {
  await page.evaluate(
    ([agent, sent, said]) =>
      window.__taskDashboard?.task.agentEdits(agent, sent, said),
    [agentId, edits, items] as const,
  );
}

export async function personEdits(
  page: Page,
  edits: readonly FactoryDashboardPersonEdit[],
): Promise<void> {
  await page.evaluate(
    (sent) => window.__taskDashboard?.task.personEdits(sent),
    edits,
  );
}

/** A request made without the form, sent, and answered with a preview. */
export async function requestedPreview(
  page: Page,
  about: FactoryDashboardRequestAbout,
  edits: readonly FactoryDashboardPersonEdit[],
): Promise<void> {
  const requestId = await page.evaluate(
    async ([asked, agentId]) => {
      const probe = window.__taskDashboard;
      const request = probe?.task.handlers["host.factory.dashboard.request"];
      if (probe === undefined || request === undefined)
        throw new Error("no probe");
      await request({
        action: "create",
        epicId: probe.task.dashboard().epicId,
        operationId: crypto.randomUUID(),
        about: asked,
        agentId,
        note: "Add reviews",
      });
      const made = probe.task.dashboard().requests.at(-1);
      if (made === undefined) throw new Error("no request was made");
      probe.task.send(made.requestId);
      return made.requestId;
    },
    [about, BOOT_AGENT.id] as const,
  );
  await preview(page, requestId, edits);
}

/**
 * The contrast of each element's text with what is painted behind it, both
 * read through a canvas, which resolves any colour syntax and alpha.
 */
export function contrasts(
  elements: Locator,
): Promise<ReadonlyArray<{ text: string; ratio: number }>> {
  return elements.evaluateAll((nodes) => {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (context === null) throw new Error("no 2d context");
    const paint = (colour: string): void => {
      context.fillStyle = colour;
      context.fillRect(0, 0, 1, 1);
    };
    const luminance = (): number => {
      const [r, g, b] = [...context.getImageData(0, 0, 1, 1).data].map(
        (value) => {
          const c = value / 255;
          return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        },
      );
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    return nodes.map((node) => {
      const chain: Element[] = [];
      for (let at: Element | null = node; at !== null; at = at.parentElement)
        chain.unshift(at);
      paint("white");
      for (const each of chain) paint(getComputedStyle(each).backgroundColor);
      const behind = luminance();
      const style = getComputedStyle(node);
      paint(node instanceof SVGElement ? style.fill : style.color);
      const [light, dark] = [luminance(), behind].sort((a, b) => b - a);
      return {
        text: node.textContent,
        ratio: (light + 0.05) / (dark + 0.05),
      };
    });
  });
}

export function overlap(a: Box, b: Box): boolean {
  return (
    a.x < b.x + b.width - 0.5 &&
    b.x < a.x + a.width - 0.5 &&
    a.y < b.y + b.height - 0.5 &&
    b.y < a.y + a.height - 0.5
  );
}

/** One row of tabs and controls, all inside `surface`, none over another. */
export async function expectOneRow(
  surface: Locator,
  controls: readonly Locator[],
): Promise<void> {
  const outer = await boxOf(surface);
  const boxes: Box[] = [];
  for (const control of controls) boxes.push(await boxOf(control));
  const middle = boxes[0].y + boxes[0].height / 2;
  for (const [index, box] of boxes.entries()) {
    expect(Math.abs(box.y + box.height / 2 - middle)).toBeLessThan(3);
    expect(box.x).toBeGreaterThanOrEqual(outer.x);
    expect(box.x + box.width).toBeLessThanOrEqual(outer.x + outer.width + 0.5);
    for (const other of boxes.slice(index + 1))
      expect(overlap(box, other)).toBe(false);
  }
}

export function sidewaysOverflow(surface: Locator): Promise<number> {
  return surface.evaluate((root) =>
    Math.max(
      0,
      document.documentElement.scrollWidth - window.innerWidth,
      ...[root, ...root.querySelectorAll('[role="tabpanel"]')].map(
        (node) => node.scrollWidth - node.clientWidth,
      ),
    ),
  );
}
