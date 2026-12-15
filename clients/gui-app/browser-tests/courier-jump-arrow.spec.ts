import { expect, test, type Page } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";

declare global {
  interface Window {
    __arrowTooltipSeen?: boolean;
    __arrowTooltipSampling?: boolean;
    __arrowTooltipSamples?: number;
    __arrowTooltipObserver?: MutationObserver;
    __arrowScrollEnded?: Promise<void>;
  }
}

const URL = `${fixture("courier-old-chat-eye")}?history=folded&long=1`;
const SCROLLER = '[data-testid="chat-messages-scroll"]';
const PILL = "[data-chat-scroll-pill]";

async function openChat(page: Page, width: number): Promise<void> {
  await page.setViewportSize({ width, height: width === 390 ? 844 : 800 });
  await page.goto(`${URL}&w=${width}`);
  await expect(page.getByTestId("chat-tile")).toBeVisible();
  await page.waitForFunction(() => window.__eyeProbe?.ready === true);
}

async function scrollUpUntilArrow(page: Page): Promise<void> {
  const transcript = page.locator(SCROLLER);
  const arrow = page.locator(PILL);
  await expect(transcript).toBeVisible();
  for (let count = 0; count < 3; count += 1) {
    if ((await arrow.getAttribute("aria-hidden")) !== "true") break;
    if (await transcript.evaluate((node) => node.scrollTop <= 0)) break;
    await transcript.hover();
    await page.evaluate(() => {
      const node = document.querySelector(
        '[data-testid="chat-messages-scroll"]',
      );
      if (node === null) throw new Error("scroller is missing");
      window.__arrowScrollEnded = new Promise<void>((resolve) => {
        node.addEventListener("scrollend", () => resolve(), { once: true });
      });
    });
    await page.mouse.wheel(0, -500);
    await page.evaluate(() => window.__arrowScrollEnded);
  }
  await expect(arrow).not.toHaveAttribute("aria-hidden", "true");
  await expect(arrow).toBeVisible();
}

async function tapScrollUp(page: Page): Promise<void> {
  const scroller = page.locator(SCROLLER);
  const bounds = await scroller.boundingBox();
  if (bounds === null) throw new Error("scroller has no bounds");
  const client = await page.context().newCDPSession(page);
  const x = bounds.x + bounds.width / 2;
  const startY = bounds.y + Math.min(300, bounds.height / 2);
  await client.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x, y: startY }],
  });
  for (let step = 1; step <= 8; step += 1) {
    await client.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x, y: startY + step * 24 }],
    });
  }
  await client.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
  await expect(page.locator(PILL)).not.toHaveAttribute("aria-hidden", "true");
  await page.evaluate(async () => {
    const scroller = document.querySelector<HTMLElement>(
      '[data-testid="chat-messages-scroll"]',
    );
    if (scroller === null) throw new Error("scroller is missing");
    await new Promise<void>((resolve, reject) => {
      let previousTop = scroller.scrollTop;
      let stableFrames = 0;
      let frames = 0;
      const sample = (): void => {
        const currentTop = scroller.scrollTop;
        stableFrames = currentTop === previousTop ? stableFrames + 1 : 0;
        previousTop = currentTop;
        frames += 1;
        if (stableFrames >= 10) resolve();
        else if (frames >= 240) reject(new Error("scroll did not settle"));
        else requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    });
  });
}

test.describe("desktop", () => {
  test.use({ viewport: { width: 1280, height: 800 }, hasTouch: false });

  test("keeps nearby text clickable and jumps only when the arrow is clicked", async ({
    page,
  }) => {
    await openChat(page, 720);
    const scroller = page.locator(SCROLLER);
    await scrollUpUntilArrow(page);
    const arrow = page.locator(PILL);
    const box = await arrow.boundingBox();
    if (box === null) throw new Error("arrow has no bounds");
    const point = { x: box.x + box.width / 2, y: box.y - 4 };
    const hitIsArrow = await page.evaluate(({ x, y }) => {
      const hit = document.elementFromPoint(x, y);
      const button = document.querySelector<HTMLElement>(
        "[data-chat-scroll-pill]",
      );
      return (
        hit !== null &&
        button !== null &&
        (hit === button || button.contains(hit))
      );
    }, point);
    expect(hitIsArrow).toBe(false);
    const parked = await scroller.evaluate((node) => node.scrollTop);
    await page.mouse.click(point.x, point.y);
    await nextFrames(page, 4);
    expect(await scroller.evaluate((node) => node.scrollTop)).toBe(parked);
    await expect(arrow).not.toHaveAttribute("aria-hidden", "true");

    await arrow.click();
    await expect
      .poll(() =>
        scroller.evaluate(
          (node) => node.scrollHeight - node.clientHeight - node.scrollTop,
        ),
      )
      .toBeLessThanOrEqual(1);
    await expect(arrow).toHaveAttribute("aria-hidden", "true");
  });

  test("shows its tooltip on keyboard focus and mouse hover", async ({
    page,
  }) => {
    await openChat(page, 720);
    await scrollUpUntilArrow(page);
    const arrow = page.locator(PILL);
    await page.keyboard.press("Tab");
    await arrow.evaluate((button) => (button as HTMLElement).focus());
    const openTooltip = page
      .locator('[data-slot="tooltip-content"]:not([data-state="closed"])')
      .filter({ hasText: "Jump to latest" });
    await expect(openTooltip).toBeVisible();

    await page.mouse.move(0, 0);
    await arrow.hover();
    await expect(openTooltip).toBeVisible();
  });
});

test.describe("phone", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });

  test("tap jumps to latest without showing the tooltip", async ({ page }) => {
    await openChat(page, 390);
    const scroller = page.locator(SCROLLER);
    await tapScrollUp(page);
    const arrow = page.locator(PILL);
    const box = await arrow.boundingBox();
    if (box === null) throw new Error("arrow has no bounds");
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.evaluate(() => {
      window.__arrowTooltipSeen = false;
      window.__arrowTooltipSampling = false;
      window.__arrowTooltipSamples = 0;
      const recordTooltip = (): void => {
        if (
          Array.from(
            document.querySelectorAll('[data-slot="tooltip-content"]'),
          ).some((element) => element.textContent.includes("Jump to latest"))
        ) {
          window.__arrowTooltipSeen = true;
        }
      };
      window.__arrowTooltipObserver = new MutationObserver(() => {
        try {
          recordTooltip();
        } catch {
          window.__arrowTooltipSeen = true;
        }
      });
      window.__arrowTooltipObserver.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        characterData: true,
      });
      const sample = (): void => {
        try {
          if (window.__arrowTooltipSampling === true) {
            recordTooltip();
            window.__arrowTooltipSamples =
              (window.__arrowTooltipSamples ?? 0) + 1;
          }
        } catch {
          window.__arrowTooltipSeen = true;
          window.__arrowTooltipSamples =
            (window.__arrowTooltipSamples ?? 0) + 1;
        }
        if ((window.__arrowTooltipSamples ?? 0) >= 30) {
          window.__arrowTooltipSampling = false;
          window.__arrowTooltipObserver?.disconnect();
        } else {
          requestAnimationFrame(sample);
        }
      };
      requestAnimationFrame(sample);
    });
    await page.touchscreen.tap(x, y);
    await page.evaluate(() => {
      window.__arrowTooltipSampling = true;
    });
    await nextFrames(page, 30);
    await expect
      .poll(() =>
        page.evaluate(() => {
          return window.__arrowTooltipSamples ?? 0;
        }),
      )
      .toBe(30);
    const tooltipSeen = await page.evaluate(
      () => window.__arrowTooltipSeen === true,
    );
    expect(tooltipSeen).toBe(false);
    await expect
      .poll(() =>
        scroller.evaluate(
          (node) => node.scrollHeight - node.clientHeight - node.scrollTop,
        ),
      )
      .toBeLessThanOrEqual(1);
  });
});
