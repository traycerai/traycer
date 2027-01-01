import { expect, test, type Page } from "@playwright/test";
import {
  fixture,
  isHitAtCentre,
  nextFrames,
  pinFixtureDate,
} from "./support/fixtures.ts";
import {
  boxOf,
  capsuleOf,
  expectActionsShown,
  groupOf,
  SCROLLER,
  settledBubble,
} from "./support/courier-bubble-line.ts";

test.beforeEach(async ({ page }) => {
  await pinFixtureDate(page);
});

test.use({ viewport: { width: 1440, height: 840 } });

async function open(page: Page, width: number): Promise<void> {
  await page.goto(
    `${fixture("courier-bubble-line-room")}?scene=widths&react=1&width=${String(width)}`,
  );
  await page.waitForFunction(
    () => window.__courierBubbleLineRoom?.ready === true,
  );
  await nextFrames(page, 2);
}

async function moveButtons(
  page: Page,
  position: "above" | "beside" | "below",
): Promise<void> {
  await page.evaluate(`(async () => {
    const { useLayoutStore } = await import("/src/stores/layout/layout-store.ts");
    useLayoutStore.getState().setRegionValues("messageButtons", {position: ${JSON.stringify(position)}});
  })()`);
  await nextFrames(page, 2);
}

test("the same focused action moves from Above to Below and Beside without replacing or scrolling the list", async ({
  page,
}) => {
  await open(page, 1300);
  const { group, bubble } = await settledBubble(page, "block:w-long-bot");
  const line = capsuleOf(group);
  const copy = line.getByRole("button", { name: "Copy text" });
  await copy.focus();
  await expectActionsShown(line);
  const list = await page.locator(SCROLLER).elementHandle();
  const scrollTop = await list.evaluate((el) => el.scrollTop);
  const box = await boxOf(bubble);
  expect((await boxOf(line)).bottom - box.top).toBeCloseTo(13, 0);
  for (const position of ["below", "beside", "above"] as const) {
    await moveButtons(page, position);
    await expect(copy).toBeFocused();
    await expectActionsShown(line);
    expect(await list.evaluate((el) => el.isConnected && el.scrollTop)).toBe(
      scrollTop,
    );
    const pill = await boxOf(line);
    if (position === "above") expect(pill.bottom - box.top).toBeCloseTo(13, 0);
    if (position === "below") expect(box.bottom - pill.top).toBeCloseTo(12, 0);
    if (position === "beside") expect(pill.left - box.right).toBeCloseTo(6, 0);
    expect(await isHitAtCentre(copy)).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(bubble).toBeFocused();
});

test("moving a focused reaction picker returns keyboard focus to React", async ({
  page,
}) => {
  await open(page, 670);
  const { group } = await settledBubble(page, "block:w-long-bot");
  const react = capsuleOf(group).getByRole("button", {
    name: "React",
    exact: true,
  });
  await react.focus();
  await page.keyboard.press("Enter");
  const row = page.getByTestId("courier-reaction-row");
  await expect(row.getByRole("button").first()).toBeFocused();
  await moveButtons(page, "below");
  await expect(row).not.toBeAttached();
  await expect(react).toBeFocused({ timeout: 2500 });
  await expect(page.locator("[data-courier-menu-open]")).toHaveCount(0);
});

test("switching with an open card or dots menu releases the pane and restores direct actions under a resting pointer", async ({
  page,
}) => {
  await open(page, 390);
  const { group, bubble } = await settledBubble(page, "block:w-long-bot");
  const line = capsuleOf(group);
  const pane = page.getByTestId("chat-tile");
  const transcript = page.locator("[data-chat-transcript]");
  await bubble.hover();
  await line.getByRole("button", { name: "Message details" }).click();
  const card = page.getByTestId("courier-message-details");
  await expect(card).toBeVisible();
  await expect(pane).toHaveAttribute("data-courier-menu-open", "");
  await moveButtons(page, "below");
  await expect(card).not.toBeAttached();
  await expect(pane).not.toHaveAttribute("data-courier-menu-open");
  await bubble.hover();
  await expectActionsShown(line);
  await moveButtons(page, "beside");
  const dots = line.getByRole("button", { name: "Message actions" });
  await expectActionsShown(line);
  await expect(dots).toBeVisible();
  expect(
    await transcript.evaluate((el) =>
      getComputedStyle(el).getPropertyValue("--courier-dots-inset"),
    ),
  ).not.toBe("");
  await dots.click();
  await expect(page.getByRole("menuitem", { name: "Reply" })).toBeVisible();
  await expect(pane).toHaveAttribute("data-courier-menu-open", "");
  await moveButtons(page, "above");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(pane).not.toHaveAttribute("data-courier-menu-open");
  await expect(page.getByTestId("courier-action-room")).toHaveCount(0);
  expect(
    await transcript.evaluate((el) =>
      getComputedStyle(el).getPropertyValue("--courier-dots-inset"),
    ),
  ).toBe("");
  const other = groupOf(page, "we will do the prod later");
  await other.locator("[data-courier-bubble-box]").hover();
  await expectActionsShown(capsuleOf(other));
  expect(
    await isHitAtCentre(
      capsuleOf(other).getByRole("button", { name: "Reply" }),
    ),
  ).toBe(true);
});
