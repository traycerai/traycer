import { expect, test, type Locator, type Page } from "@playwright/test";

import {
  callControl,
  expectEndReachesDriver,
  expectInside,
  expectPressable,
  startCall,
  UNDRAWN_CHAT,
} from "./support/call.ts";
import { boxOf, centreOf, fixture, nextFrames } from "./support/fixtures.ts";

// While a call's message box is off screen, the app's chrome draws the call.
// Whether it fits each of those places with a long bot name, leaves the
// controls beside it pressable and keeps its words readable is real layout:
// jsdom lays nothing out.

test.use({ deviceScaleFactor: 1 });

const LONG_NAME =
  "Release engineering bot for the platform infrastructure and billing teams";

async function expectUsableCall(
  page: Page,
  place: string,
  neighbours: ReadonlyArray<Locator>,
): Promise<void> {
  await expect(callControl(page)).toHaveAttribute("data-place", place);
  await nextFrames(page, 2);
  const mute = page.getByTestId("header-call-mute");
  const end = page.getByTestId("header-call-end");
  for (const target of [callControl(page), mute, end, ...neighbours]) {
    await expectPressable(page, target);
  }
  await page.evaluate(() => window.__callPresses?.splice(0));
  for (const target of [mute, end]) {
    const { x, y } = await centreOf(target);
    await page.mouse.click(x, y);
  }
  expect(await page.evaluate(() => window.__callPresses)).toEqual([
    "mute",
    "end",
  ]);
  // The pointer leaves, so no tooltip stands over the next reading.
  await page.mouse.move(0, 0);
  expect(
    await page.evaluate(() => {
      const root = document.documentElement;
      return root.scrollWidth - root.clientWidth;
    }),
  ).toBe(0);
}

/** The name and what the call is doing both show on the one line. */
async function expectNameAndStateShown(page: Page): Promise<void> {
  const button = page.getByTestId("header-call-return");
  const name = button.getByText(LONG_NAME, { exact: true });
  const state = button.getByText("Listening", { exact: true });
  const line = await boxOf(name.locator(".."));
  expectInside(line, await boxOf(button));
  expectInside(await boxOf(name), line);
  expectInside(await boxOf(state), line);
  expect((await boxOf(name)).width).toBeGreaterThan(0);
}

async function openColumn(page: Page, query: string): Promise<void> {
  await page.goto(`${fixture("app-column-top")}?${query}`);
  await page.waitForFunction(() => window.__appColumnTopProbe !== undefined);
  await page.locator("main").waitFor();
  await page.evaluate(() => window.__appColumnTopProbe?.openTabs(7));
  await startCall(page, LONG_NAME, UNDRAWN_CHAT);
}

function historyBellAccount(page: Page): ReadonlyArray<Locator> {
  return [
    page.getByRole("button", { name: "History", exact: true }),
    page.getByTestId("notifications-bell"),
    page.getByTestId("user-menu-trigger"),
  ];
}

test("in a Windows window the header holds the call from 1152px, and a row under it holds it below that", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1500, height: 700 });
  await openColumn(page, "placement=top&account=1&history=1&wco=win");
  const header = page.getByTestId("app-header");

  for (const width of [1500, 1152]) {
    await page.setViewportSize({ width, height: 700 });
    await expectUsableCall(page, "header", historyBellAccount(page));
    await expectNameAndStateShown(page);
  }
  for (const width of [1151, 960, 600]) {
    await page.setViewportSize({ width, height: 600 });
    await expectUsableCall(page, "row", historyBellAccount(page));
    const above = await boxOf(header);
    expect((await boxOf(callControl(page))).y).toBeGreaterThanOrEqual(
      above.y + above.height - 0.5,
    );
  }
});

test("a narrow macOS window holds the call in its header", async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 600 });
  await openColumn(page, "placement=top&account=1&history=1&wco=mac");

  await expectUsableCall(page, "header", historyBellAccount(page));
});

test("the narrowest task list and its rail each hold the call", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 800 });
  await openColumn(page, "placement=left&account=1&history=1&wco=mac");

  // The list clamps to its least width.
  await page.evaluate(() => window.__appColumnTopProbe?.setStripWidth(1));
  await expectUsableCall(page, "strip", historyBellAccount(page));

  await page.evaluate(
    'import("/src/stores/layout/side-tab-strip-store.ts").then((m) => { m.useSideTabStripStore.getState().setCollapsed(true); })',
  );
  await expectUsableCall(page, "rail", historyBellAccount(page));
});

test("a phone holds the call in a row when upright and in its header when sideways", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto(
    `${fixture("side-tab-strip")}?edge=left&shell=touch&viewer=1`,
  );
  await expect(page.getByTestId("app-header")).toBeVisible();
  await startCall(page, LONG_NAME, UNDRAWN_CHAT);
  const header = page.getByTestId("app-header");
  const usage = header.getByRole("button", { name: "Usage limits" });
  const resources = header.getByRole("button", { name: "Resources" });

  await expectUsableCall(page, "row", [
    header.getByTestId("mobile-nav-trigger"),
    usage,
    resources,
  ]);
  const above = await boxOf(header);
  expect((await boxOf(callControl(page))).y).toBeGreaterThanOrEqual(
    above.y + above.height - 0.5,
  );

  await page.setViewportSize({ width: 844, height: 402 });
  const sidebar = header.getByRole("button", { name: "Show sidebar" });
  await expectUsableCall(page, "phone", [sidebar, usage, resources]);
  const call = await boxOf(callControl(page));
  expectInside(call, await boxOf(header));
  const leading = await boxOf(sidebar);
  expect(call.x).toBeGreaterThanOrEqual(leading.x + leading.width);
  expect(call.x + call.width).toBeLessThanOrEqual((await boxOf(usage)).x);
});

test("a sideways phone typing elsewhere keeps the whole call above its keyboard", async ({
  page,
}) => {
  const viewport = { width: 844, height: 402 };
  const keyboard = 208;
  await page.setViewportSize(viewport);
  await page.goto(
    `${fixture("side-tab-strip")}?edge=left&shell=touch&viewer=1`,
  );
  const header = page.getByTestId("app-header");
  await expect(header).toBeVisible();
  await startCall(page, LONG_NAME, UNDRAWN_CHAT);

  // The keyboard lies over the page, and the entry typed into is no call's
  // message box.
  await page.evaluate(`(async () => {
    const { KEYBOARD_FOCUS_OWNER_PROPS } = await import("/src/hooks/ui/use-keyboard-focus-layout.ts");
    const owner = document.createElement("div");
    for (const name of Object.keys(KEYBOARD_FOCUS_OWNER_PROPS)) owner.setAttribute(name, "");
    const entry = document.createElement("textarea");
    owner.append(entry);
    document.body.prepend(owner);
    document.documentElement.style.setProperty("--keyboard-inset", "${String(keyboard)}px");
    window.__sideTabStripProbe.setKeyboardOpen(true);
    entry.focus();
  })()`);

  await expect(header).toBeHidden();
  await expect(callControl(page)).toHaveAttribute("data-place", "row");
  await nextFrames(page, 2);
  await expectPressable(page, callControl(page));
  expectInside(await boxOf(callControl(page)), {
    x: 0,
    y: 0,
    width: viewport.width,
    height: viewport.height - keyboard,
  });
  await expectEndReachesDriver(page);
});
