import { expect, test, type Locator, type Page } from "@playwright/test";

import {
  bringIntoView,
  card,
  openAt,
  pageFrame,
  raisedCard,
  scrollCardTopTo,
  transcriptNode,
} from "./support/chat-card.ts";
import { boxOf, centreOf, fixture, nextFrames } from "./support/fixtures.ts";
import { atRest } from "./support/phone-artifact.ts";

// Expand on a chat's artifact card, on every screen the app is used on: the
// card goes over the whole window, the shell's sidebar and rail included, and
// comes back to the same place in the chat with the same page. The navigation
// drawer is mounted shut beside it, as the phone's shell keeps it.

test.use({ actionTimeout: 10_000 });

const TITLE = "Report B";

interface Screen {
  readonly name: string;
  readonly viewport: { readonly width: number; readonly height: number };
  readonly touch: boolean;
  /** The fixture's shell, and whether it is the installed app. */
  readonly query: string;
  /** The right inset the screen reports: the Duo's clock column on its side. */
  readonly insetRight: string;
}

const SCREENS: readonly Screen[] = [
  {
    name: "a phone held upright",
    viewport: { width: 390, height: 844 },
    touch: true,
    query: "app&shell",
    insetRight: "0px",
  },
  {
    name: "a Duo on its side",
    viewport: { width: 952, height: 669 },
    touch: true,
    query: "app&shell&sidebar&rail",
    insetRight: "84px",
  },
  {
    name: "a Duo held upright",
    viewport: { width: 669, height: 952 },
    touch: true,
    query: "app&shell&sidebar",
    insetRight: "0px",
  },
  {
    name: "a tablet",
    viewport: { width: 1024, height: 1366 },
    touch: true,
    query: "app&shell&sidebar&rail",
    insetRight: "0px",
  },
  {
    name: "a desktop window",
    viewport: { width: 1200, height: 800 },
    touch: false,
    query: "shell&sidebar&rail",
    insetRight: "0px",
  },
];

/** The middle of each docked column the shell has. */
async function dockedPoints(page: Page) {
  const columns = await page
    .locator('[data-testid="fixture-sidebar"], [data-testid="fixture-rail"]')
    .all();
  return Promise.all(columns.map(centreOf));
}

/** For each point, whether what is hit there is `owner` or inside it. */
function hitsInside(
  owner: Locator,
  points: readonly { readonly x: number; readonly y: number }[],
): Promise<boolean[]> {
  return owner.evaluate(
    (node, at) =>
      at.map(({ x, y }) => node.contains(document.elementFromPoint(x, y))),
    [...points],
  );
}

function scrollTop(page: Page): Promise<number> {
  return page.locator(transcriptNode()).evaluate((node) => node.scrollTop);
}

for (const screen of SCREENS) {
  test.describe(`on ${screen.name}`, () => {
    test.use({
      viewport: screen.viewport,
      hasTouch: screen.touch,
      isMobile: screen.touch,
    });

    test("Expand covers the window, and Close or Escape returns to the same place and page", async ({
      page,
    }, testInfo) => {
      await openAt(
        page,
        `${fixture("chat-artifact-card")}?tall&${screen.query}`,
      );
      await page.evaluate(() => document.fonts.ready);
      await page.evaluate((inset) => {
        document.documentElement.style.setProperty(
          "--safe-area-inset-right",
          inset,
        );
        window.dispatchEvent(new Event("resize"));
      }, screen.insetRight);
      await expect(page.getByTestId("mobile-nav-drawer")).toHaveAttribute(
        "data-overlay-surface",
        "closed",
      );
      await bringIntoView(page, TITLE);

      const dialog = raisedCard(page, TITLE);
      const expand = card(page, TITLE).getByRole("button", { name: "Expand" });
      const press = (button: Locator): Promise<void> =>
        screen.touch ? button.tap() : button.click();
      const html = pageFrame(page, TITLE).locator("html");
      await html.evaluate((node) => {
        node.dataset.beforeExpand = "kept";
      });
      // Position the card below the transcript's top from a nonzero scroll
      // offset so a scroll reset to 0 after closing cannot pass.
      await scrollCardTopTo(page, card(page, TITLE), 40);
      // A desktop card's controls come up under the pointer.
      if (!screen.touch) await card(page, TITLE).hover();
      await atRest(card(page, TITLE));
      const place = await scrollTop(page);
      expect(place).toBeGreaterThan(0);
      const points = await dockedPoints(page);

      const expectRaised = async (): Promise<void> => {
        await press(expand);
        await expect(dialog).toBeVisible();
        await expect
          .poll(() => dialog.evaluate((node) => node.matches(":modal")))
          .toBe(true);
        await nextFrames(page, 2);
      };
      const expectReturned = async (): Promise<void> => {
        await expect(dialog).toHaveCount(0);
        await expect(card(page, TITLE)).toBeVisible();
        await expect
          .poll(async () => Math.abs((await scrollTop(page)) - place))
          .toBeLessThan(1);
        await expect(html).toHaveAttribute("data-before-expand", "kept");
      };

      await expectRaised();
      expect(await boxOf(dialog)).toEqual({
        x: 0,
        y: 0,
        ...screen.viewport,
      });
      expect(await hitsInside(dialog, points)).toEqual(points.map(() => true));
      expect(Math.abs((await scrollTop(page)) - place)).toBeLessThan(1);
      await page.screenshot({ path: testInfo.outputPath("expanded.png") });

      // Listen in the parent for this iframe's own wheel hand-off so a missed
      // wheel cannot pass vacuously, then wheel at the top edge and verify the
      // hidden transcript stays put.
      const raisedFrame = dialog.locator("iframe");
      await raisedFrame.evaluate((node) => {
        if (!(node instanceof HTMLIFrameElement)) return;
        delete node.dataset.wheelHandoff;
        const onMessage = (event: MessageEvent<unknown>): void => {
          if (event.source !== node.contentWindow) return;
          if (
            typeof event.data === "object" &&
            event.data !== null &&
            "method" in event.data &&
            event.data.method === "traycer/notifications/wheel"
          ) {
            node.dataset.wheelHandoff = "seen";
            window.removeEventListener("message", onMessage);
          }
        };
        window.addEventListener("message", onMessage);
      });
      const frameBox = await boxOf(raisedFrame);
      await page.mouse.move(
        frameBox.x + frameBox.width / 2,
        frameBox.y + frameBox.height / 2,
      );
      await page.mouse.wheel(0, -400);
      await expect(raisedFrame).toHaveAttribute("data-wheel-handoff", "seen");
      await nextFrames(page, 4);
      expect(Math.abs((await scrollTop(page)) - place)).toBeLessThan(1);

      await press(dialog.getByRole("button", { name: "Close", exact: true }));
      await expectReturned();

      await expectRaised();
      await page.keyboard.press("Escape");
      await expectReturned();
    });
  });
}
