import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";
import { waitForFiniteAnimations } from "./support/layout-editor/waits.ts";

// The bots' small controls get a finger-sized target on touch and stay as
// they were with a mouse at desktop width. Three kinds, each with the phone
// reading and the desktop reading:
//
// - "hit": a surface carrying `data-mobile-shell-touch-scope` (the thread header,
//   the migration row, the working line, the usage dialog) extends a 28px button's hit area to 44px without moving a pixel.
//   On touch a point 20px above and below the button's centre lands on it;
//   with a mouse it does not, and the button keeps its size.
// - "height": a row that is `pointer-coarse:min-h-11` is 44px tall on touch
//   and its own height with a mouse.
// - "box": an icon control that is `icon-sm-touch` in the phone layout is
//   44px square there and `icon-xs` otherwise.
//
// Hit areas and sizes are the claims, so a real browser, with touch on for
// the phone readings (`pointer: coarse`, and below md for the layout).

const SHOTS_DIR = process.env.MOBILE_S1_SHOTS_DIR;
const SIDE = process.env.MOBILE_S1_SIDE ?? "after";
const MIN_TOUCH_PX = 43.5;
const HIT_PROBE_PX = 20;

declare global {
  interface Window {
    __chatMigrationRowProbe?: {
      readonly ready: true;
      readonly show: (
        state: "waiting" | "could-not-finish" | "leftovers",
      ) => Promise<void>;
      readonly setTheme: (mode: "light" | "dark") => void;
      readonly canvasClicks: () => number;
    };
    __foldProbe?: {
      readonly ready: true;
      readonly setOldHistory: (state: "unfolded" | "folded") => void;
      readonly reopen: (state: "unfolded" | "folded") => void;
      readonly setPaneVisible: (visible: boolean) => void;
    };
  }
}

type Kind = "hit" | "height" | "box";

interface Surface {
  readonly name: string;
  readonly kind: Kind;
  /** `phone`: the phone's drawer, else the desktop column. */
  readonly open: (page: Page, phone: boolean) => Promise<void>;
  readonly target: (page: Page) => Locator;
  /** The control's size with a mouse at 1280, as it was; `null` leaves a width free. */
  readonly desktop: { readonly width: number | null; readonly height: number };
}

async function noNetwork(page: Page): Promise<void> {
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === "localhost" || url.hostname === "127.0.0.1") {
      if (url.port === "9") await route.abort();
      else await route.continue();
    } else await route.abort();
  });
}

const QUESTION_CARD = 'section[aria-label="Question from the agent"]';

const SURFACES: readonly Surface[] = [
  {
    name: "the question card's Skip",
    kind: "hit",
    open: async (page) => {
      await page.goto(`${fixture("courier-question-card")}?options=3`);
      await expect(page.locator(QUESTION_CARD)).toBeVisible();
    },
    target: (page) =>
      page.locator(QUESTION_CARD).getByRole("button", { name: "Skip" }),
    desktop: { width: null, height: 32 },
  },
  {
    name: "the thread header's Follow",
    kind: "hit",
    open: async (page) => {
      await page.goto(`${fixture("courier-thread-header")}?name=short`);
      await expect(page.getByTestId("courier-thread-follow")).toBeVisible();
    },
    target: (page) => page.getByTestId("courier-thread-follow"),
    desktop: { width: 28, height: 28 },
  },
  {
    name: "the thread header's More",
    kind: "hit",
    open: async (page) => {
      await page.goto(`${fixture("courier-thread-header")}?name=short`);
      await expect(page.getByTestId("courier-thread-more")).toBeVisible();
    },
    target: (page) => page.getByTestId("courier-thread-more"),
    desktop: { width: 28, height: 28 },
  },
  {
    name: "the migration row's Try again",
    kind: "hit",
    open: async (page) => {
      await page.goto(fixture("chat-migration-row"));
      await page.waitForFunction(
        () => window.__chatMigrationRowProbe?.ready === true,
      );
      await page.evaluate(() =>
        window.__chatMigrationRowProbe?.show("could-not-finish"),
      );
      await expect(
        page.getByTestId("chat-migration-row").getByRole("button", {
          name: "Try again",
        }),
      ).toBeVisible();
    },
    target: (page) =>
      page
        .getByTestId("chat-migration-row")
        .getByRole("button", { name: "Try again" }),
    desktop: { width: null, height: 28 },
  },
  {
    name: "the working line's Stop",
    kind: "hit",
    open: async (page) => {
      await page.goto(fixture("courier-working-line"));
      await expect(
        page.getByRole("button", { name: "Stop", exact: true }),
      ).toBeVisible();
    },
    target: (page) => page.getByRole("button", { name: "Stop", exact: true }),
    desktop: { width: null, height: 24 },
  },
  {
    name: "the usage dialog's Close",
    kind: "hit",
    open: async (page) => {
      await noNetwork(page);
      await page.goto(fixture("sandbox-usage-flow"));
      await page
        .getByTestId("card-alpha")
        .getByRole("button", { name: "View usage for Alpha" })
        .click();
      await expect(page.getByRole("dialog")).toBeVisible();
      // The dialog zooms in from 95%: probe it at rest, not mid-zoom.
      await waitForFiniteAnimations(page);
    },
    target: (page) =>
      page
        .getByRole("dialog")
        .getByRole("button", { name: "Close", exact: true }),
    desktop: { width: 28, height: 28 },
  },
  {
    name: "the reply bar's Cancel",
    kind: "box",
    open: async (page) => {
      await page.goto(`${fixture("courier-thread-header")}?name=short&reply=1`);
      await expect(page.getByTestId("courier-reply-bar")).toBeVisible();
    },
    target: (page) => page.getByRole("button", { name: "Cancel reply" }),
    desktop: { width: 24, height: 24 },
  },
  {
    name: "a bot row's Bot settings",
    kind: "box",
    open: async (page, phone) => {
      await page.goto(
        `${fixture("task-panel-bot-row")}?drawer=${phone ? "1" : "0"}`,
      );
      await expect(
        page.getByRole("button", { name: "Bot settings", exact: true }).first(),
      ).toBeVisible();
    },
    target: (page) =>
      page.getByRole("button", { name: "Bot settings", exact: true }).first(),
    desktop: { width: 24, height: 24 },
  },
  {
    name: "a bot row's New thread",
    kind: "box",
    open: async (page, phone) => {
      await page.goto(
        `${fixture("task-panel-bot-row")}?drawer=${phone ? "1" : "0"}`,
      );
      await expect(
        page.getByRole("button", { name: "New thread", exact: true }).first(),
      ).toBeVisible();
    },
    target: (page) =>
      page.getByRole("button", { name: "New thread", exact: true }).first(),
    desktop: { width: 24, height: 24 },
  },
  {
    name: "a thread row under a bot",
    kind: "height",
    open: async (page, phone) => {
      await page.goto(
        `${fixture("task-panel-bot-row")}?drawer=${phone ? "1" : "0"}`,
      );
      await expect(
        page.getByText("Old question", { exact: true }).first(),
      ).toBeVisible();
    },
    target: (page) =>
      page
        .getByText("Old question", { exact: true })
        .first()
        .locator("xpath=ancestor::*[contains(@class, 'ms-3 flex')][1]"),
    desktop: { width: null, height: 28 },
  },
  {
    name: "a one-line panel row (a thread in the Threads tab)",
    kind: "height",
    open: async (page, phone) => {
      await page.goto(
        `${fixture("task-panel-bot-row")}?drawer=${phone ? "1" : "0"}`,
      );
      await expect(
        page.getByText("Old question", { exact: true }).last(),
      ).toBeVisible();
    },
    target: (page) =>
      page
        .getByText("Old question", { exact: true })
        .last()
        .locator("xpath=ancestor::button[1]"),
    desktop: { width: null, height: 32 },
  },
  {
    name: "the panel's Add a bot (a panel icon button)",
    kind: "box",
    open: async (page, phone) => {
      await page.goto(
        `${fixture("task-panel-bot-row")}?drawer=${phone ? "1" : "0"}`,
      );
      await expect(
        page.getByRole("button", { name: "Add a bot", exact: true }),
      ).toBeVisible();
    },
    target: (page) =>
      page.getByRole("button", { name: "Add a bot", exact: true }),
    desktop: { width: 24, height: 24 },
  },
  {
    name: "the old-history fold's toggle",
    kind: "height",
    open: async (page) => {
      await page.goto(`${fixture("chat-old-history-fold")}?after=0`);
      await page.waitForFunction(() => window.__foldProbe?.ready === true);
      await page.evaluate(() => {
        window.__foldProbe?.setOldHistory("folded");
      });
      await expect(page.getByTestId("old-history-fold")).toBeVisible();
    },
    target: (page) => page.getByTestId("old-history-fold").getByRole("button"),
    // The divider label's natural height (`text-ui-xs`, like the Compacted
    // marker); a coarse pointer still gets 44.
    desktop: { width: null, height: 24 },
  },
];

async function boxOf(target: Locator) {
  const found = await target.boundingBox();
  if (found === null) throw new Error("the element has no box");
  return found;
}

/** Whether the point `dy` above or below the control's centre lands on it. */
async function hitsAt(
  target: Locator,
  dy: number,
): Promise<{ readonly above: boolean; readonly below: boolean }> {
  return target.evaluate((node, offset) => {
    const box = node.getBoundingClientRect();
    const x = box.left + box.width / 2;
    const y = box.top + box.height / 2;
    const lands = (py: number): boolean => {
      const hit = document.elementFromPoint(x, py);
      return hit !== null && (hit === node || node.contains(hit));
    };
    return { above: lands(y - offset), below: lands(y + offset) };
  }, dy);
}

for (const width of [360, 390] as const) {
  test.describe(`touch phone ${String(width)} wide`, () => {
    test.use({
      viewport: { width, height: 800 },
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 1,
    });

    for (const surface of SURFACES) {
      test(`${surface.name} is a finger-sized target`, async ({ page }) => {
        await surface.open(page, true);
        await nextFrames(page, 4);
        const target = surface.target(page);
        await expect(target).toBeVisible();
        if (
          SHOTS_DIR !== undefined &&
          surface.name === "a bot row's Bot settings"
        ) {
          await page.screenshot({
            path: `${SHOTS_DIR}/fix16-${SIDE}-${String(width)}.png`,
          });
        }

        if (surface.kind === "hit") {
          const hits = await hitsAt(target, HIT_PROBE_PX);
          expect(hits, "a point 20px above and below its centre").toEqual({
            above: true,
            below: true,
          });
        } else {
          const box = await boxOf(target);
          expect(box.height).toBeGreaterThanOrEqual(MIN_TOUCH_PX);
          if (surface.kind === "box") {
            expect(box.width).toBeGreaterThanOrEqual(MIN_TOUCH_PX);
          }
        }
      });
    }
  });
}

test.describe("desktop width with a mouse", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  for (const surface of SURFACES) {
    test(`${surface.name} keeps its size and gains no hit area`, async ({
      page,
    }) => {
      await surface.open(page, false);
      await nextFrames(page, 4);
      const target = surface.target(page);
      await expect(target).toBeVisible();

      const box = await boxOf(target);
      expect(
        Math.abs(box.height - surface.desktop.height),
        "its height",
      ).toBeLessThanOrEqual(1);
      if (surface.desktop.width !== null) {
        expect(
          Math.abs(box.width - surface.desktop.width),
          "its width",
        ).toBeLessThanOrEqual(1);
      }
      if (surface.kind === "hit") {
        const hits = await hitsAt(target, HIT_PROBE_PX);
        expect(hits).toEqual({ above: false, below: false });
      }
    });
  }
});
