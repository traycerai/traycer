import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The chat view eye floating at the top right of the conversation
// (`src/__tests__/browser/courier-old-chat-eye.tsx?history=folded&find=1&long=1`).
// Across wide desktop, narrow desktop (w=360) and phone (390x844), in both
// views:
// - sits in the chat pane's top right corner (within ~40 px of the
//   conversation's top, right edge inside the pane);
// - does not intersect the minimap rail where drawn, nor the composer;
// - steps below the tile's open find bar without intersecting it, and returns
//   when the bar closes;
// - keeps the same button element focused across a keyboard switch;
// - on a phone, a tap reveals the new view's words and hides them after 2 s.

const FLOATING = '[data-testid="courier-floating-eye"]';
const EYE = '[data-testid="courier-detailed-view-toggle"]';
const WORDS = '[data-testid="courier-detailed-view-words"]';
const FIND_BAR = '[data-testid="tile-find-bar"]';
const MINIMAP_GROUP =
  '[data-testid="chat-turn-minimap"] [aria-label="Message minimap controls"]';
const MINIMAP_BUTTON = '[data-testid="chat-turn-minimap-hit-strip"]';
const DOCK_OVERLAY = "[data-chat-lower-surfaces-overlay]";
const COMPOSER = "[data-composer-shell]";
const PANE = "[data-chat-pane]";
const TRANSCRIPT = "[data-chat-transcript]";

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

async function box(target: Locator): Promise<Box> {
  const found = await target.boundingBox();
  if (found === null) throw new Error("the element has no box");
  return found;
}

function intersects(a: Box, b: Box): boolean {
  return (
    a.x < b.x + b.width - 0.5 &&
    a.x + a.width > b.x + 0.5 &&
    a.y < b.y + b.height - 0.5 &&
    a.y + a.height > b.y + 0.5
  );
}

async function wordsWidth(page: Page): Promise<number> {
  const words = page.locator(WORDS);
  if ((await words.count()) === 0) return 0;
  return (await box(words)).width;
}

async function openScrollingChat(
  page: Page,
  options: { readonly width: number | null; readonly detailed: boolean },
): Promise<void> {
  const params = new URLSearchParams({
    history: "folded",
    find: "1",
    long: "1",
  });
  if (options.width !== null) params.set("w", String(options.width));
  await page.goto(`${fixture("courier-old-chat-eye")}?${params.toString()}`);
  await expect(page.getByTestId("chat-tile")).toBeVisible();
  await page.waitForFunction(() => window.__eyeProbe?.ready === true);
  await expect(page.locator(EYE)).toBeVisible();
  await page.evaluate(
    (isDetailed) => window.__eyeProbe?.chooseView(isDetailed),
    options.detailed,
  );
  await expect(page.locator(EYE)).toHaveAttribute(
    "aria-pressed",
    String(options.detailed),
  );
  await nextFrames(page, 6);
}

interface LayoutCase {
  readonly name: string;
  readonly viewport: { readonly width: number; readonly height: number };
  readonly tileWidth: number | null;
  readonly phone: boolean;
}

const LAYOUTS: ReadonlyArray<LayoutCase> = [
  {
    name: "desktop 1280 wide",
    viewport: { width: 1280, height: 800 },
    tileWidth: null,
    phone: false,
  },
  {
    name: "desktop 1280 narrow (w=360)",
    viewport: { width: 1280, height: 800 },
    tileWidth: 360,
    phone: false,
  },
  {
    name: "phone 390",
    viewport: { width: 390, height: 844 },
    tileWidth: null,
    phone: true,
  },
];

for (const layout of LAYOUTS) {
  test.describe(layout.name, () => {
    test.use({
      viewport: layout.viewport,
      deviceScaleFactor: 1,
      isMobile: layout.phone,
      hasTouch: layout.phone,
    });

    for (const detailed of [false, true]) {
      const view = detailed ? "detailed" : "focused";

      test(`${view}: sits in the pane's top right corner, clear of the minimap rail and composer`, async ({
        page,
      }) => {
        await openScrollingChat(page, { width: layout.tileWidth, detailed });

        await expect(page.locator(EYE)).toHaveCount(1);
        await expect(page.locator(FLOATING).locator(EYE)).toHaveCount(1);

        const eyeBox = await box(page.locator(EYE));
        const paneBox = await box(page.locator(PANE).first());
        const transcriptBox = await box(page.locator(TRANSCRIPT).first());
        const composerBox = await box(page.locator(COMPOSER).first());

        expect(eyeBox.y).toBeGreaterThanOrEqual(transcriptBox.y - 1);
        expect(eyeBox.y).toBeLessThanOrEqual(transcriptBox.y + 40);
        expect(eyeBox.x + eyeBox.width).toBeLessThanOrEqual(
          paneBox.x + paneBox.width + 1,
        );
        expect(eyeBox.x).toBeGreaterThanOrEqual(paneBox.x + paneBox.width / 2);

        expect(intersects(eyeBox, composerBox)).toBe(false);

        const minimap = page.locator(MINIMAP_GROUP);
        if ((await minimap.count()) > 0 && (await minimap.isVisible())) {
          expect(intersects(eyeBox, await box(minimap))).toBe(false);
        }
      });

      test(`${view}: steps below the open find bar without intersecting it and returns on close`, async ({
        page,
      }) => {
        await openScrollingChat(page, { width: layout.tileWidth, detailed });

        const eye = page.locator(EYE);
        const restTop = (await box(eye)).y;

        await page.evaluate(() => window.__eyeProbe?.openFind());
        const findBar = page.locator(FIND_BAR);
        await expect(findBar).toBeVisible();

        await expect
          .poll(async () => {
            const currentEye = await box(eye);
            const bar = await box(findBar);
            return currentEye.y >= bar.y + bar.height - 1;
          })
          .toBe(true);

        const belowBarEye = await box(eye);
        const barBox = await box(findBar);
        expect(intersects(belowBarEye, barBox)).toBe(false);
        expect(belowBarEye.y).toBeGreaterThanOrEqual(
          barBox.y + barBox.height - 1,
        );

        await page.evaluate(() => window.__eyeProbe?.closeFind());
        await expect(findBar).toHaveCount(0);

        await expect
          .poll(async () => Math.abs((await box(eye)).y - restTop))
          .toBeLessThanOrEqual(1);
      });

      test(`${view}: keyboard Enter switches the view and keeps focus on the same eye element`, async ({
        page,
      }) => {
        await openScrollingChat(page, { width: layout.tileWidth, detailed });

        const eye = page.locator(EYE);
        await eye.focus();
        const beforeHandle = await eye.elementHandle();

        await page.keyboard.press("Enter");
        await expect(eye).toHaveAttribute("aria-pressed", String(!detailed));

        const stillSameFocused = await page.evaluate(
          (el) => document.activeElement === el && el.isConnected,
          beforeHandle,
        );
        expect(stillSameFocused).toBe(true);

        await page.keyboard.press("Enter");
        await expect(eye).toHaveAttribute("aria-pressed", String(detailed));

        const stillSameBack = await page.evaluate(
          (el) => document.activeElement === el && el.isConnected,
          beforeHandle,
        );
        expect(stillSameBack).toBe(true);
      });
    }
  });
}

test.describe("phone 390 tap words", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 1,
    isMobile: true,
    hasTouch: true,
  });

  test("tapping the eye reveals the new view's words and hides them after two seconds", async ({
    page,
  }) => {
    await page.clock.install();
    await openScrollingChat(page, { width: null, detailed: false });

    const eye = page.locator(EYE);
    expect(await wordsWidth(page)).toBeLessThan(1);

    await eye.tap();
    await expect(eye).toHaveAttribute("aria-pressed", "true");
    await expect
      .poll(async () => (await wordsWidth(page)) > 1, { timeout: 2_000 })
      .toBe(true);
    await expect(page.locator(WORDS)).toHaveText("Detailed view");

    await page.clock.runFor(2_100);
    await expect
      .poll(async () => (await wordsWidth(page)) < 1, { timeout: 2_000 })
      .toBe(true);

    await eye.tap();
    await expect(eye).toHaveAttribute("aria-pressed", "false");
    await expect
      .poll(async () => (await wordsWidth(page)) > 1, { timeout: 2_000 })
      .toBe(true);
    await expect(page.locator(WORDS)).toHaveText("Focused view");

    await page.clock.runFor(2_100);
    await expect
      .poll(async () => (await wordsWidth(page)) < 1, { timeout: 2_000 })
      .toBe(true);
  });
});

test.describe("short pane with find bar and minimap rail", () => {
  test.use({
    viewport: { width: 1280, height: 360 },
    deviceScaleFactor: 1,
  });

  async function expectEyeClearsRailAndClicks(page: Page): Promise<void> {
    const eye = page.locator(EYE);
    const rail = page.locator(MINIMAP_GROUP);
    const minimapButton = page.locator(MINIMAP_BUTTON);
    const findBar = page.locator(FIND_BAR);

    await expect(findBar).toBeVisible();
    await expect(rail).toBeVisible();
    await expect(eye).toHaveAttribute("aria-pressed", "true");
    await expect(minimapButton).toHaveAttribute("aria-expanded", "false");

    await expect
      .poll(async () => {
        const eyeBox = await box(eye);
        const railBox = await box(rail);
        const barBox = await box(findBar);
        return !intersects(eyeBox, railBox) && !intersects(eyeBox, barBox);
      })
      .toBe(true);

    const eyeBox = await box(eye);
    const railBox = await box(rail);
    const barBox = await box(findBar);
    expect(intersects(eyeBox, railBox)).toBe(false);
    expect(intersects(eyeBox, barBox)).toBe(false);

    await page.mouse.click(
      eyeBox.x + eyeBox.width / 2,
      eyeBox.y + eyeBox.height / 2,
    );

    await expect(eye).toHaveAttribute("aria-pressed", "false");
    await expect(minimapButton).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByTestId("chat-turn-minimap-card")).toHaveCount(0);
  }

  test("moves left of the minimap rail and a real click switches the view without opening the minimap", async ({
    page,
  }) => {
    await openScrollingChat(page, { width: 360, detailed: true });
    await page.evaluate(() => window.__eyeProbe?.openFind());
    await expectEyeClearsRailAndClicks(page);
  });

  test("clears the minimap rail when Detailed view and the find bar open in the same turn", async ({
    page,
  }) => {
    await openScrollingChat(page, { width: 360, detailed: false });
    await page.evaluate(() => {
      window.__eyeProbe?.chooseView(true);
      window.__eyeProbe?.openFind();
    });
    await expectEyeClearsRailAndClicks(page);
  });

  test("clears the minimap rail when the find bar is already open and Detailed view is chosen afterwards", async ({
    page,
  }) => {
    await openScrollingChat(page, { width: 360, detailed: false });
    await page.evaluate(() => window.__eyeProbe?.openFind());
    await expect(page.locator(FIND_BAR)).toBeVisible();

    await page.evaluate(() => window.__eyeProbe?.chooseView(true));
    await expectEyeClearsRailAndClicks(page);
  });

  test("moves left of the minimap rail when minimapSide flips from left to right with no resize", async ({
    page,
  }) => {
    await openScrollingChat(page, { width: 360, detailed: true });
    await page.evaluate(() => window.__eyeProbe?.setMinimapSide("left"));
    await expect(page.getByTestId("chat-turn-minimap")).toHaveAttribute(
      "data-side",
      "left",
    );

    await page.evaluate(() => window.__eyeProbe?.openFind());
    await expect(page.locator(FIND_BAR)).toBeVisible();
    await nextFrames(page, 4);

    await page.evaluate(() => window.__eyeProbe?.setMinimapSide("right"));
    await expect(page.getByTestId("chat-turn-minimap")).toHaveAttribute(
      "data-side",
      "right",
    );

    await expectEyeClearsRailAndClicks(page);
  });
});

test.describe("short pane where the eye does not fit above the dock", () => {
  test.use({
    viewport: { width: 660, height: 600 },
    deviceScaleFactor: 1,
  });

  test("hides the eye when the dock reaches it so clicks pass through, and shows it at normal height", async ({
    page,
  }) => {
    await openScrollingChat(page, { width: null, detailed: false });

    const floating = page.locator(FLOATING);
    const eye = page.locator(EYE);
    const dock = page.locator(DOCK_OVERLAY).first();

    await expect(floating).toHaveCSS("visibility", "visible");
    await expect(floating).not.toHaveClass(/\binvisible\b/);

    const restEyeBox = await box(floating);
    const eyeClearanceBottom = restEyeBox.y + restEyeBox.height + 6;
    let reached = false;
    for (let height = 300; height >= 60; height -= 10) {
      await page.setViewportSize({ width: 660, height });
      await nextFrames(page, 3);
      const currentDockBox = await box(dock);
      if (currentDockBox.y < eyeClearanceBottom) {
        reached = true;
        break;
      }
    }
    if (!reached) {
      throw new Error(
        `dock overlay never reached eye clearance bottom (${String(eyeClearanceBottom)}) down to height 60`,
      );
    }

    await expect(floating).toHaveCSS("visibility", "hidden");
    await expect(floating).toHaveClass(/\binvisible\b/);

    const hiddenEyeBox = await box(floating);
    const shortDockBox = await box(dock);
    expect(shortDockBox.y).toBeLessThan(
      hiddenEyeBox.y + hiddenEyeBox.height + 6,
    );

    const cx = hiddenEyeBox.x + hiddenEyeBox.width / 2;
    const cy = hiddenEyeBox.y + hiddenEyeBox.height / 2;
    const hitInsideEye = await floating.evaluate(
      (node, point) => {
        const hit = document.elementFromPoint(point.x, point.y);
        return hit !== null && (hit === node || node.contains(hit));
      },
      { x: cx, y: cy },
    );
    expect(hitInsideEye).toBe(false);

    await page.mouse.click(cx, cy);
    await expect(eye).toHaveAttribute("aria-pressed", "false");

    await page.setViewportSize({ width: 660, height: 600 });
    await expect(floating).toHaveCSS("visibility", "visible");
    await expect(floating).not.toHaveClass(/\binvisible\b/);
  });
});

test.describe("subagent drill-in in a real chat tile", () => {
  test.use({
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 1,
  });

  test("hides the floating eye while a subagent conversation is open and restores it on close", async ({
    page,
  }) => {
    await page.goto(
      `${fixture("courier-old-chat-eye")}?history=folded&subagent=1`,
    );
    await expect(page.getByTestId("chat-tile")).toBeVisible();
    await page.waitForFunction(() => window.__eyeProbe?.ready === true);
    await page.evaluate(() => window.__eyeProbe?.chooseView(true));

    const floating = page.locator(FLOATING);
    await expect(floating).toBeVisible();

    const openSubagent = page.locator(
      '[data-subagent-open-as-chat="subagent-block-1"]',
    );
    await expect(openSubagent).toBeVisible();
    await openSubagent.click();

    await expect(page.getByTestId("subagent-chat-view")).toBeVisible();
    await expect(floating).toHaveCount(0);
    await expect(page.locator(EYE)).toHaveCount(0);

    await page.getByRole("button", { name: "Back to agent" }).click();

    await expect(page.getByTestId("subagent-chat-view")).toHaveCount(0);
    await expect(floating).toBeVisible();
    await expect(page.locator(EYE)).toHaveCount(1);
  });
});

test.describe("line inserted above the redrawn conversation", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 1,
    isMobile: true,
    hasTouch: true,
  });

  test("moves the eye down with the new transcript after a view switch", async ({
    page,
  }) => {
    await openScrollingChat(page, { width: null, detailed: false });

    const floating = page.locator(FLOATING);
    const transcript = page.locator(TRANSCRIPT).first();
    await expect(page.locator(MINIMAP_GROUP)).toBeHidden();

    // Switch view so the conversation remounts a new [data-chat-transcript].
    await page.evaluate(() => window.__eyeProbe?.chooseView(true));
    await expect(page.locator(EYE)).toHaveAttribute("aria-pressed", "true");
    await expect(transcript).toBeVisible();
    await nextFrames(page, 4);

    const beforeTranscript = await box(transcript);
    await page.evaluate(() => window.__eyeProbe?.insertLineAbove());
    await expect(page.getByTestId("line-above-transcript")).toBeVisible();

    await expect
      .poll(async () => (await box(transcript)).y)
      .toBeGreaterThanOrEqual(beforeTranscript.y + 30);

    await expect
      .poll(async () =>
        Math.abs((await box(floating)).y - ((await box(transcript)).y + 6)),
      )
      .toBeLessThanOrEqual(1);
  });
});
