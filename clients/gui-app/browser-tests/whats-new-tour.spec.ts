import { expect, test, type Page, type TestInfo } from "@playwright/test";

import { boxOf, fixture, nextFrames } from "./support/fixtures.ts";

// The What's new tour as the browser draws it, on a desktop, on a phone held
// upright and on its side. The claims: every screen of the tour keeps its
// words, its picture, its next button and its way out inside the window and off
// each other; a floor stays dark until its light is turned on, by the button, the
// lamp or its switch; and over the app the tour takes the whole window, from inside
// another dialog too, and gives it back.
//
// Pictures of every screen are saved with the test's output path.

const SIZES = {
  desktop: { width: 1280, height: 800 },
  phone: { width: 390, height: 844 },
  "small-phone": { width: 360, height: 640 },
  "phone-on-its-side": { width: 844, height: 390 },
  "narrow-window": { width: 768, height: 850 },
} as const;
type Size = keyof typeof SIZES;

const FLOORS = [0, 1, 2, 3, 4, 5];

async function open(page: Page, size: Size, query: string): Promise<void> {
  await page.setViewportSize(SIZES[size]);
  await page.goto(`${fixture("whats-new-tour")}${query}`);
  await expect(
    page.locator(".whats-new-world, dialog, p").first(),
  ).toBeAttached();
}

/** The words and controls of a screen fit, each whole and none on another. */
async function expectFits(page: Page): Promise<void> {
  const window_ = page.viewportSize();
  if (window_ === null) throw new Error("no viewport");
  await page
    .locator(".whats-new-copy")
    .evaluate((copy) =>
      Promise.all(
        [
          ...copy.getAnimations({ subtree: true }),
          ...(document.querySelector(".whats-new-window")?.getAnimations() ??
            []),
        ].map((each) => each.finished),
      ),
    );
  const copy = await boxOf(page.locator(".whats-new-copy"));
  expect(copy.x).toBeGreaterThanOrEqual(0);
  expect(copy.y).toBeGreaterThanOrEqual(0);
  expect(copy.x + copy.width).toBeLessThanOrEqual(window_.width + 1);
  expect(copy.y + copy.height).toBeLessThanOrEqual(window_.height + 1);
  const sideways = await page
    .locator(".whats-new-copy")
    .evaluate((node) => node.scrollWidth - node.clientWidth);
  expect(sideways).toBeLessThanOrEqual(0);
  const way = await boxOf(page.locator(".whats-new-go"));
  expect(way.y + way.height).toBeLessThanOrEqual(window_.height);
  const pinned = page.locator(
    ".whats-new-window, .whats-new-setup, .whats-new-leave, .whats-new-lift",
  );
  const boxes = [copy];
  for (const each of await pinned.all()) {
    if (await each.isVisible()) boxes.push(await boxOf(each));
  }
  for (const box of boxes) {
    expect(box.x + box.width).toBeLessThanOrEqual(window_.width + 1);
  }
  boxes.forEach((a, i) =>
    boxes.slice(i + 1).forEach((b) => {
      const apart =
        a.x + a.width <= b.x ||
        b.x + b.width <= a.x ||
        a.y + a.height <= b.y ||
        b.y + b.height <= a.y;
      expect(apart, JSON.stringify([a, b])).toBe(true);
    }),
  );
}

/** Everything drawn in a floor's picture is inside its frame. */
async function expectPictureFits(page: Page): Promise<void> {
  const spill = await page.locator(".whats-new-window").evaluate((frame) => {
    const { left, right, top, bottom } = frame.getBoundingClientRect();
    return Array.from(frame.querySelectorAll(".whats-new-scene *"))
      .filter((node) => {
        const box = node.getBoundingClientRect();
        if (box.width === 0 || box.height === 0) return false;
        for (let at: Element | null = node; at; at = at.parentElement) {
          if (getComputedStyle(at).opacity === "0") return false;
          if (at === frame) break;
        }
        return (
          box.left < left - 1 ||
          box.right > right + 1 ||
          box.top < top - 1 ||
          box.bottom > bottom + 1
        );
      })
      .map((node) => node.className.toString());
  });
  expect(spill).toEqual([]);
}

/** The light's switch is whole, and off the words, the picture and the way out. */
async function expectSwitchClear(page: Page): Promise<void> {
  const window_ = page.viewportSize();
  if (window_ === null) throw new Error("no viewport");
  const wall = await boxOf(page.getByRole("switch"));
  expect(wall.x).toBeGreaterThanOrEqual(0);
  expect(wall.y).toBeGreaterThanOrEqual(0);
  const others = page.locator(
    ".whats-new-copy, .whats-new-leave, .whats-new-lift, .whats-new-scene > *, .whats-new-lamp",
  );
  for (const each of await others.all()) {
    if (!(await each.isVisible())) continue;
    const box = await boxOf(each);
    const apart =
      wall.x + wall.width <= box.x ||
      box.x + box.width <= wall.x ||
      wall.y + wall.height <= box.y ||
      box.y + box.height <= wall.y;
    const name = await each.getAttribute("class");
    expect(apart, `${name}: ${JSON.stringify([wall, box])}`).toBe(true);
  }
  // Pressing the lamp works the switch too, but never from the way out.
  const taken = await page.locator(".whats-new-leave").evaluate((leave) => {
    const { left, right, top, bottom } = leave.getBoundingClientRect();
    const middle = (top + bottom) / 2;
    return [
      [left + 2, middle],
      [left + 6, bottom - 3],
      [right - 2, middle],
    ].filter(([x, y]) => !leave.contains(document.elementFromPoint(x, y)));
  });
  expect(taken).toEqual([]);
}

/** What plays in a floor's picture is made of CSS animations: this ends them. */
async function endPicture(page: Page): Promise<void> {
  await page.locator(".whats-new-window").evaluate((node) => {
    for (const animation of node.getAnimations({ subtree: true })) {
      if (animation.effect?.getComputedTiming().endTime !== Infinity)
        animation.finish();
    }
  });
}

/** Where the violet bot's feet are painted: nothing else has its deep violet. */
async function paintedFeet(page: Page): Promise<number> {
  return page.locator(".whats-new-world").evaluate((node) => {
    if (!(node instanceof HTMLCanvasElement)) throw new Error("no canvas");
    const { width, height } = node;
    const pixels = node.getContext("2d")?.getImageData(0, 0, width, height);
    if (pixels === undefined) throw new Error("no picture");
    for (let y = height - 1; y >= 0; y--) {
      let violet = 0;
      for (let x = 0; x < width; x++) {
        const at = (y * width + x) * 4;
        const [r, g, b] = pixels.data.subarray(at, at + 3);
        if (b > 150 && b - g > 100 && b - r > 70) violet++;
      }
      if (violet >= 6) return ((y + 1) * node.clientHeight) / height;
    }
    throw new Error("no violet bot in the picture");
  });
}

async function picture(page: Page, info: TestInfo, name: string) {
  await page.screenshot({ path: info.outputPath(`${name}.png`) });
}

for (const opening of ["from-v1", "new"] as const) {
  for (const size of [
    "desktop",
    "phone",
    "small-phone",
    "phone-on-its-side",
    "narrow-window",
  ] as const) {
    test(`every screen fits: ${opening}, ${size}`, async ({ page }, info) => {
      // Still pictures: each screen is drawn as it ends up.
      await page.emulateMedia({ reducedMotion: "reduce" });
      await open(page, size, `?opening=${opening}`);
      await nextFrames(page, 2);
      await picture(page, info, "intro");
      await page.getByRole("button", { name: "Show me around" }).click();
      for (const floor of FLOORS) {
        await expect(page.locator(".whats-new")).toHaveAttribute(
          "data-step",
          String(floor),
        );
        if (opening === "from-v1") {
          await nextFrames(page, 3);
          await expectFits(page);
          await expectPictureFits(page);
          await expectSwitchClear(page);
          await picture(page, info, `floor-${floor + 1}-in-v1`);
          await page.getByRole("button", { name: "Turn on the light" }).click();
        }
        await expect(page.locator(".whats-new-window")).toHaveAttribute(
          "data-lamp",
          "on",
        );
        if (floor === 5) {
          await page
            .getByRole("button", { name: "Send it to the cloud" })
            .click();
        }
        await nextFrames(page, 3);
        await expectFits(page);
        await expectPictureFits(page);
        if (opening === "from-v1") await expectSwitchClear(page);
        await picture(page, info, `floor-${floor + 1}`);
        await page.locator(".whats-new-go").click();
      }
      await expect(
        page.getByRole("heading", {
          name:
            opening === "new"
              ? "Now make one yours."
              : "Your bots are waiting.",
        }),
      ).toBeVisible();
      await nextFrames(page, 3);
      await expectFits(page);
      await picture(page, info, "end");
      if (opening === "new") return;
      await page.getByRole("button", { name: "Make a new bot" }).click();
      await nextFrames(page, 3);
      await expectFits(page);
      await picture(page, info, "end-making");
    });
  }
}

test("the light's switch keeps its room beside a notch", async ({
  page,
}, info) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await open(page, "phone-on-its-side", "?opening=from-v1");
  await page.addStyleTag({
    content:
      ".whats-new { --safe-area-inset-left: 59px; --safe-area-inset-right: 59px; --safe-area-inset-bottom: 21px; }",
  });
  await page.getByRole("button", { name: "Show me around" }).click();
  for (const floor of FLOORS) {
    await expect(page.locator(".whats-new")).toHaveAttribute(
      "data-step",
      String(floor),
    );
    await page.getByRole("button", { name: "Turn on the light" }).click();
    await nextFrames(page, 3);
    await expectFits(page);
    await expectPictureFits(page);
    await expectSwitchClear(page);
    await picture(page, info, `floor-${floor + 1}`);
    if (floor < 5) await page.locator(".whats-new-go").click();
  }
});

for (const { name, size, top, bottom } of [
  { name: "phone", size: "phone", top: 0, bottom: 0 },
  { name: "phone with a notch", size: "phone", top: 47, bottom: 34 },
  { name: "small phone", size: "small-phone", top: 0, bottom: 0 },
  { name: "small phone with bars", size: "small-phone", top: 24, bottom: 24 },
] as const) {
  test(`the bots stand above the words: ${name}`, async ({ page }, info) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await open(page, size, "?opening=from-v1");
    await page.addStyleTag({
      content: `.whats-new { --safe-area-inset-top: ${top}px; --safe-area-inset-bottom: ${bottom}px; }`,
    });
    await page.getByRole("button", { name: "Show me around" }).click();
    for (const floor of FLOORS) {
      await expect(page.locator(".whats-new")).toHaveAttribute(
        "data-step",
        String(floor),
      );
      await page.getByRole("button", { name: "Turn on the light" }).click();
      await nextFrames(page, 3);
      await picture(page, info, `floor-${floor + 1}`);
      const label = await boxOf(page.locator(".whats-new-label"));
      expect(await paintedFeet(page), `floor ${floor + 1}`).toBeLessThan(
        label.y,
      );
      if (floor === 5) return;
      await page.locator(".whats-new-go").click();
    }
  });
}

for (const size of [
  "desktop",
  "phone",
  "small-phone",
  "phone-on-its-side",
  "narrow-window",
] as const) {
  test(`the setup fits with every agent and many sessions: ${size}`, async ({
    page,
  }, info) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize(SIZES[size]);
    await page.goto(fixture("first-run"));
    await page.getByRole("button", { name: "Come in" }).click();
    const panel = page.locator(".whats-new-setup");
    const agents = panel.locator(
      ".onboarding-provider-card, .onboarding-provider-row",
    );
    await expect(agents).toHaveCount(22);
    await expectFits(page);
    await picture(page, info, "agents");
    // The last one can be reached, and turned off and on.
    await agents.last().scrollIntoViewIfNeeded();
    await expect(agents.last()).toBeInViewport({ ratio: 1 });
    await page.locator(".whats-new-go").click();
    await expect(panel.getByText("Speed up search")).toBeVisible();
    await expectFits(page);
    await picture(page, info, "work");
    await panel.getByRole("button", { name: /^Import/ }).click();
    await expect(
      page.getByRole("button", { name: "See what bots do" }),
    ).toBeVisible();
    await expectFits(page);
    await picture(page, info, "imported");
    await page.locator(".whats-new-go").click();
    await expect(
      page.getByRole("heading", { name: "Give a bot a task." }),
    ).toBeVisible();
  });
}

test("the lamp of a floor lights it, and its switch goes back", async ({
  page,
}, info) => {
  await open(page, "desktop", "?opening=from-v1");
  await page.getByRole("button", { name: "Show me around" }).click();
  const lamp = page.getByRole("switch");
  await expect(lamp).not.toBeChecked();
  await expect(
    page.getByText("Review the database changes").first(),
  ).toBeVisible();
  await expect(page.locator(".whats-new-now")).toHaveCSS("opacity", "0");
  await picture(page, info, "a-dark");
  const shade = await boxOf(page.locator(".whats-new-lamp"));
  await page.mouse.click(shade.x + shade.width / 2, shade.y + shade.height / 2);
  await expect(lamp).toBeChecked();
  await expect(page.getByText("Where is this code used?")).toBeVisible();
  await expect(page.locator(".whats-new-before")).toHaveCSS("opacity", "0");
  await picture(page, info, "b-lit");
  await lamp.click();
  await expect(lamp).not.toBeChecked();
  await expect(page.locator(".whats-new-before")).toHaveCSS("opacity", "1");
  await expect(page.locator(".whats-new-now")).toHaveCSS("opacity", "0");
  await expect(
    page.getByRole("button", { name: "Turn on the light" }),
  ).toBeVisible();
  await picture(page, info, "c-dark-again");
});

test("covers the window from inside another dialog, and gives it back", async ({
  page,
}, info) => {
  await open(page, "desktop", "?over");
  const openTour = page.getByRole("button", { name: "Open the tour" });
  await openTour.click();
  const world = page.locator(".whats-new-world");
  await expect(world).toBeVisible();
  expect(await boxOf(world)).toEqual({ x: 0, y: 0, ...SIZES.desktop });
  await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
  await nextFrames(page, 3);
  await picture(page, info, "over-app");
  // The arrows ride although a dialog is open, because it is the one under it.
  await page.keyboard.press("ArrowRight");
  await page
    .getByRole("button", { name: /^Floor 6/ })
    .click({ timeout: 10_000 });
  await page.getByRole("button", { name: "Turn on the light" }).click();
  await page.getByRole("button", { name: "Send it to the cloud" }).click();
  await page.getByRole("button", { name: "Finish" }).click();
  await page
    .getByRole("button", { name: "Make a new bot" })
    .click({ timeout: 10_000 });
  const cat = page.getByRole("button", { name: "Cat" });
  await cat.click();
  await expect(cat).toHaveAttribute("aria-pressed", "true");
  await expect(cat).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(world).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
  await expect(openTour).toBeFocused();
});

test("Escape closes the building first, and then the tour over a dialog", async ({
  page,
}) => {
  await open(page, "phone", "?over");
  await page.getByRole("button", { name: "Open the tour" }).click();
  await page.getByRole("button", { name: "Show me around" }).click();
  await page.getByRole("button", { name: "All floors" }).click();
  const building = page.locator(".whats-new-lift");
  await expect(building).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(building).toBeHidden();
  await expect(page.locator(".whats-new-world")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".whats-new-world")).toHaveCount(0);
  await expect(
    page.getByText("Open the tour again in Settings › Getting started."),
  ).toBeVisible();
});

test("a notice stands clear of the tour's words and buttons", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 700, height: 800 });
  await page.goto(`${fixture("whats-new-tour")}?over&notice`);
  const notice = page.getByText("A notice that waits");
  await expect(notice).toBeVisible();
  await page.getByRole("button", { name: "Open the tour" }).click();
  const expectClear = (): Promise<void> =>
    expect(async () => {
      const words = await boxOf(page.locator(".whats-new-copy"));
      const { y, height } = await boxOf(
        page.locator("[data-sonner-toast]").first(),
      );
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y + height).toBeLessThanOrEqual(words.y);
    }).toPass({ timeout: 10_000 });
  await expectClear();
  await picture(page, info, "notice-intro");
  await page.getByRole("button", { name: "Show me around" }).click();
  await expect(page.locator(".whats-new")).toHaveAttribute("data-step", "0");
  await expectClear();
  await picture(page, info, "notice-floor");
});

for (const size of ["phone", "small-phone", "phone-on-its-side"] as const) {
  test(`a small window has the building behind a button: ${size}`, async ({
    page,
  }, info) => {
    await open(page, size, "?opening=new");
    await page.getByRole("button", { name: "Show me around" }).click();
    const building = page.locator(".whats-new-lift");
    await expect(building).toBeHidden();
    await page.getByRole("button", { name: "All floors" }).click();
    await expect(building).toBeVisible();
    await nextFrames(page, 3);
    const box = await boxOf(building);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(SIZES[size].width);
    await picture(page, info, "building");
    await page.getByRole("button", { name: "Floor 5, Environments" }).click();
    await expect(building).toBeHidden();
    await expect(page.locator(".whats-new")).toHaveAttribute("data-step", "4");
  });
}

for (const size of ["phone", "small-phone"] as const) {
  test(`the Sandboxes floor fits when creation is unavailable: ${size}`, async ({
    page,
  }, info) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await open(page, size, "?opening=new&sandboxes=closed");
    await page.getByRole("button", { name: "Show me around" }).click();
    await page.getByRole("button", { name: "All floors" }).click();
    await page.getByRole("button", { name: "Floor 6, Sandboxes" }).click();
    await expect(page.locator(".whats-new-start-here")).toContainText(
      "New sandboxes aren’t available right now.",
    );
    await page.getByRole("button", { name: "Send it to the cloud" }).click();
    await nextFrames(page, 3);
    await expectFits(page);
    await expectPictureFits(page);
    await picture(page, info, "sandboxes-closed");
  });
}

test("the message on the Sandboxes floor sends the work", async ({
  page,
}, info) => {
  await open(page, "phone", "?opening=new");
  await page.getByRole("button", { name: "Show me around" }).click();
  await page.getByRole("button", { name: "All floors" }).click();
  await page.getByRole("button", { name: "Floor 6, Sandboxes" }).click();
  const reply = page.locator(".whats-new-reply");
  const work = page.locator(".whats-new-puff ul");
  await page.getByRole("button", { name: "Send it to the cloud" }).click();
  await expect(work).toBeVisible();
  await page.getByRole("button", { name: "Play again" }).click();
  await expect(page.locator(".whats-new-window")).toHaveAttribute(
    "data-lamp",
    "on",
  );
  await endPicture(page);
  await expect(work).toBeHidden();
  await expect(reply).toBeHidden();
  await page.locator(".whats-new-send").click();
  const lastResult = work.locator("li > span").last();
  await expect(lastResult).toHaveCSS("opacity", "1", { timeout: 10_000 });
  await expect(lastResult).toBeVisible();
  await expect(reply).toHaveCSS("opacity", "1", { timeout: 10_000 });
  await expect(reply).toBeVisible();
  await expectPictureFits(page);
  await picture(page, info, "sent");
});

test("the answer in Slack comes after the work in Traycer", async ({
  page,
}) => {
  await open(page, "desktop", "?opening=new");
  await page.getByRole("button", { name: "Show me around" }).click();
  await page.getByRole("button", { name: "Floor 3, Connectors" }).click();
  await expect(page.locator(".whats-new-window")).toHaveAttribute(
    "data-lamp",
    "on",
  );
  const startOf = (selector: string): Promise<number> =>
    page
      .locator(selector)
      .evaluate((node) => parseFloat(getComputedStyle(node).animationDelay));
  const asked = await startOf(".whats-new-asks-there");
  const opened = await startOf(".whats-new-same li:nth-child(4)");
  const answered = await startOf(".whats-new-answer");
  expect(asked).toBeLessThan(opened);
  expect(opened).toBeLessThan(answered);
});

test("the telephones on the Calls floor play the call again", async ({
  page,
}) => {
  await open(page, "desktop", "?opening=new");
  await page.getByRole("button", { name: "Show me around" }).click();
  await page.getByRole("button", { name: "Floor 2, Calls" }).click();
  const first = page.locator(".whats-new-said li").first();
  await expect(first).toHaveCSS("opacity", "1", { timeout: 10_000 });
  await page.locator(".whats-new-telephone").click();
  await expect(first).toHaveCSS("opacity", "0");
  await expect(first).toHaveCSS("opacity", "1", { timeout: 10_000 });
  // The one in the message box is back once the call is over.
  await endPicture(page);
  await page.locator(".whats-new-phone > button").click();
  await expect(first).toHaveCSS("opacity", "0");
  await expect(first).toHaveCSS("opacity", "1", { timeout: 10_000 });
});
