import { expect, test } from "@playwright/test";
import { boxOf, fixture } from "./support/fixtures.ts";

test("long move reviews scroll between fixed controls within the safe viewport", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(fixture("one-plan-move"));
  const dialog = page.getByRole("dialog", { name: "Move Studio to Personal" });
  const body = dialog.getByTestId("one-plan-move-review-body");
  const title = dialog.getByRole("heading", {
    name: "Move Studio to Personal",
  });
  const confirm = dialog.getByRole("button", { name: "Move to Personal" });
  const last = body.getByText("Tool 24", { exact: true });
  await expect(confirm).toBeVisible();
  const waitForLayout = async (): Promise<void> => {
    await dialog.evaluate(async (node) => {
      await document.fonts.ready;
      await Promise.all(
        node.getAnimations().map((animation) => animation.finished),
      );
    });
  };
  await waitForLayout();

  const bounds = await boxOf(dialog);
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.y).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(1280);
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(720);
  const top = await boxOf(title);
  const bottom = await boxOf(confirm);
  await expect(last).not.toBeInViewport();
  await body.hover();
  await page.mouse.wheel(0, 5000);
  await expect(last).toBeInViewport({ ratio: 1 });
  expect(await body.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
  expect(await boxOf(title)).toEqual(top);
  expect(await boxOf(confirm)).toEqual(bottom);
  await expect(title).toBeInViewport({ ratio: 1 });
  await expect(confirm).toBeInViewport({ ratio: 1 });

  await page.setViewportSize({ width: 640, height: 480 });
  for (const left of [60, 0]) {
    await page.evaluate((inset) => {
      const { style } = document.documentElement;
      style.setProperty("--safe-area-inset-left", String(inset) + "px");
      style.setProperty("--safe-area-inset-right", String(60 - inset) + "px");
    }, left);
    await waitForLayout();
    const landscape = await boxOf(dialog);
    expect(landscape.x).toBeGreaterThanOrEqual(left);
    expect(landscape.x + landscape.width).toBeLessThanOrEqual(580 + left);
    await expect(title).toBeInViewport({ ratio: 1 });
    await expect(confirm).toBeInViewport({ ratio: 1 });
  }
});

test("a host with many skills lists each once, folded until opened", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(`${fixture("one-plan-move")}?skills=1`);
  const dialog = page.getByRole("dialog");
  const stay = dialog.getByTestId("one-plan-move-section-stay");
  await expect(stay.getByText("30 skills", { exact: true })).toBeVisible();
  await expect(stay.getByText(/and 25 more$/u)).toBeVisible();
  await expect(stay.getByText("write-changelog")).toHaveCount(0);

  const folded = await boxOf(stay);
  await stay.getByRole("button", { name: "Show all 30" }).click();
  const last = stay.getByText("write-changelog", { exact: true });
  await expect(last).toHaveCount(1);
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport({ ratio: 1 });
  // The list scrolls inside its card instead of growing by its whole height.
  expect((await boxOf(stay)).height - folded.height).toBeLessThan(270);
  await expect(
    dialog.getByRole("button", { name: "Move to Personal" }),
  ).toBeInViewport({ ratio: 1 });

  await stay.getByRole("button", { name: "Hide list" }).click();
  await expect(last).toHaveCount(0);
});

test("team grants remain beside the action throughout a long review in a short window", async ({
  page,
}) => {
  await page.setViewportSize({ width: 640, height: 480 });
  await page.goto(`${fixture("one-plan-move")}?team=1`);
  const dialog = page.getByRole("dialog", { name: "Move Studio to Acme" });
  const summary = dialog.getByText(
    "Team members can run work, access files, and use sign-ins on this computer. Admins and Editors can claim it.",
    { exact: false },
  );
  const confirm = dialog.getByRole("button", { name: "Move to Acme" });
  const body = dialog.getByTestId("one-plan-move-review-body");
  await expect(summary).toBeInViewport({ ratio: 1 });
  await expect(confirm).toBeInViewport({ ratio: 1 });
  const description = dialog.locator('[data-slot="dialog-description"]');
  expect(await dialog.getAttribute("aria-describedby")).toBe(
    await description.getAttribute("id"),
  );
  await expect(description).toContainText(await summary.innerText());
  const warning = body.getByTestId("one-plan-move-team-warning");
  expect(
    await warning.evaluate(
      (node) => node === node.parentElement?.firstElementChild,
    ),
  ).toBe(true);
  await body.evaluate((node) => {
    node.scrollTop = node.scrollHeight;
  });
  await expect(summary).toBeInViewport({ ratio: 1 });
  await expect(confirm).toBeInViewport({ ratio: 1 });
});
