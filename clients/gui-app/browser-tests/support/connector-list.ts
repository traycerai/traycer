import { expect, type Locator, type Page } from "@playwright/test";
import { fixture, settledLayer } from "./fixtures.ts";

declare global {
  interface Window {
    __connectorList?: {
      readonly placesReads: () => number;
      readonly answer: (
        operation: string,
        answer: {
          readonly kind: "result";
          readonly result: Readonly<Record<string, unknown>>;
        },
      ) => void;
      readonly finish: (id: string, account: string, bots: number) => void;
      readonly connect: (id: string) => void;
      readonly attempts: () => readonly string[];
      readonly prepares: () => readonly {
        provider: string;
        selection: unknown;
      }[];
      readonly toastCount: () => number;
      readonly rereadPage: () => Promise<void>;
      readonly hold: (request: string) => void;
      readonly release: () => void;
      readonly requests: () => readonly string[];
      readonly createdTrigger: () => unknown;
      readonly failBindingCreate: () => void;
      readonly loseBindingCreateAnswer: () => void;
      readonly pagerDutyServices: (
        first: readonly { readonly key: string; readonly label: string }[],
        later: readonly { readonly key: string; readonly label: string }[],
      ) => void;
    };
  }
}

export const CUSTOM = "server:44444444-0000-4000-8000-00000000000";

export const region = (page: Page): Locator =>
  page.getByRole("region", { name: "Connectors" });

const tab = (page: Page, name: RegExp): Locator =>
  page.getByRole("tab", { name });
export const yoursTab = (page: Page): Locator => tab(page, /^Your connectors/);
export const addTab = (page: Page): Locator => tab(page, /^Add a connector/);
export const heading = (page: Page, name: RegExp): Locator =>
  page.getByRole("heading", { name });

/** Waits for the list: its switch, or the heading a lone part has. */
export async function ready(page: Page): Promise<void> {
  await expect(
    yoursTab(page)
      .or(heading(page, /^(Your connectors|Add a connector)/))
      .first(),
  ).toBeVisible({ timeout: 30_000 });
}

/** The real Connectors page with `scene` connected. */
export async function open(page: Page, scene: string): Promise<void> {
  await page.goto(`${fixture("connector-list")}?scene=${scene}`);
  await ready(page);
}

export async function openSettingsDialog(
  page: Page,
  scene: string,
): Promise<void> {
  await page.goto(
    `${fixture("connector-settings-dialog")}?scene=${scene}&environment=Studio`,
  );
  await settledLayer(page, page.getByRole("dialog"));
  await ready(page);
}

/** The connectors of one part of the list, open or not, top to bottom. */
function listed(page: Page, part: "yours" | "add"): Locator {
  return region(page).locator(
    `[data-slot=tabs-content][id$="-content-${part}"] > div > ul > li`,
  );
}

export const rows = (page: Page): Locator => listed(page, "yours");
export const tiles = (page: Page): Locator => listed(page, "add");

/** The part on screen, by the switch. */
export async function expectOpen(
  page: Page,
  part: "yours" | "add",
): Promise<void> {
  const [on, off] =
    part === "yours"
      ? [yoursTab(page), addTab(page)]
      : [addTab(page), yoursTab(page)];
  await expect(on).toHaveAttribute("aria-selected", "true");
  await expect(off).toHaveAttribute("aria-selected", "false");
}

export async function ids(list: Locator): Promise<(string | null)[]> {
  return list.evaluateAll((items) =>
    items.map((item) => item.getAttribute("data-connector")),
  );
}

export function connector(page: Page, id: string): Locator {
  return page.locator(`li[data-connector="${id}"]`);
}

export function buttonIn(page: Page, id: string, name: string): Locator {
  return connector(page, id).getByRole("button", { name, exact: true });
}

export const item = (page: Page, name: string): Locator =>
  page.getByRole("menuitem", { name, exact: true });

export const search = (page: Page): Locator =>
  page.getByRole("searchbox", { name: "Search connectors" });

/** Focus is somewhere in the connector's tile or row. */
export async function expectFocusIn(page: Page, id: string): Promise<void> {
  await expect(connector(page, id).locator(":focus")).toHaveCount(1);
}

/** Presses the connector's tile from the keyboard and waits for its row. */
export async function connectByKeyboard(
  page: Page,
  id: string,
  name: string,
): Promise<void> {
  await buttonIn(page, id, `Connect ${name}`).press("Enter");
  await expect(
    connector(page, id).getByText("Finish connecting in your browser").first(),
  ).toBeVisible();
}

/** The server refuses the open attempt, and the person comes back. */
export async function refuse(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.__connectorList?.answer("status", {
      kind: "result",
      result: {
        kind: "refused",
        code: "connector_provider_refused",
        reason: null,
      },
    });
    window.dispatchEvent(new Event("focus"));
  });
}

/** Nothing in the page's connectors, or in an open window, is past its edge. */
export async function expectNothingBeyond(page: Page): Promise<void> {
  // The page's own pane scrolls, not the document.
  const beyond = await page.evaluate(() => ({
    page: [...document.querySelectorAll("main")].reduce(
      (most, main) => Math.max(most, main.scrollWidth - main.clientWidth),
      0,
    ),
    content: [
      ...document.querySelectorAll(
        "li[data-connector] *, [role='dialog'], [role='dialog'] *",
      ),
    ]
      .filter((element) => {
        const box = element.getBoundingClientRect();
        return (
          box.width > 0 &&
          (box.left < -0.5 || box.right > window.innerWidth + 0.5)
        );
      })
      .map((element) => element.textContent),
  }));
  expect(beyond).toEqual({ page: 0, content: [] });
}

export const hold = (page: Page, request: string): Promise<void> =>
  page.evaluate((held) => window.__connectorList?.hold(held), request);
export const release = (page: Page): Promise<void> =>
  page.evaluate(() => window.__connectorList?.release());

export async function box(
  locator: Locator,
): Promise<{ top: number; bottom: number; left: number; right: number }> {
  const at = await locator.boundingBox();
  if (at === null) throw new Error("not drawn");
  return {
    top: at.y,
    bottom: at.y + at.height,
    left: at.x,
    right: at.x + at.width,
  };
}

/** The state line, and that no button stands beside it. */
export async function expectButtonsBelow(
  page: Page,
  line: Locator,
  buttons: readonly string[],
): Promise<void> {
  const words = await box(line);
  for (const name of buttons)
    expect(
      (await box(buttonIn(page, "pagerduty", name))).top,
    ).toBeGreaterThanOrEqual(words.bottom);
}
