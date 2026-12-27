import { expect, test } from "@playwright/test";
import { boxOf, fixture, nextFrames } from "./support/fixtures.ts";

declare global {
  interface Window {
    __discordStandingLifecycle?: {
      resolveInitial(): void;
      removeGrant(): Promise<void>;
    };
  }
}

const STANDING_LABEL =
  "Allow this bot to join other Discord servers without asking";

for (const width of [335, 390, 1280]) {
  test(`Discord standing changes from loading to granted to removed at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 860 });
    await page.goto(`${fixture("discord-standing-lifecycle")}?width=${width}`);
    await expect(
      page.getByRole("button", { name: "Allow", exact: true }),
    ).toBeVisible();
    const notNow = page.getByRole("button", { name: "Not now", exact: true });
    await expect(notNow).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await nextFrames(page, 2);
    const before = await boxOf(notNow);
    const grant = page.getByRole("button", {
      name: STANDING_LABEL,
      exact: true,
    });
    await expect(grant).toHaveCount(0);
    await page.evaluate(() =>
      window.__discordStandingLifecycle?.resolveInitial(),
    );
    await expect(page.getByText(STANDING_LABEL, { exact: true })).toHaveCount(
      0,
    );
    await nextFrames(page, 2);
    const granted = await boxOf(notNow);
    await page.evaluate(() => window.__discordStandingLifecycle?.removeGrant());
    await expect(grant).toBeVisible();
    await nextFrames(page, 2);
    const offered = await boxOf(grant);
    expect(await boxOf(notNow)).toEqual(before);
    expect(granted).toEqual(before);
    expect(offered.y).toBeGreaterThanOrEqual(before.y + before.height);
    expect(
      await notNow.evaluate((button, box) => {
        const hit = document.elementFromPoint(
          box.x + box.width / 2,
          box.y + box.height / 2,
        );
        return hit !== null && button.contains(hit);
      }, before),
    ).toBe(true);
  });
}

for (const [width, viewport] of [
  [800, 860],
  [390, 844],
] as const) {
  test(`two file edit approvals keep bulk and individual Deny visible at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: viewport });
    await page.goto(
      `${fixture("discord-standing-lifecycle")}?card=file-edits&width=${width}`,
    );
    const column = page.getByTestId("request-column");
    await expect(
      column.getByRole("button", { name: "Deny all" }),
    ).toBeVisible();
    await expect(
      column.getByRole("button", { name: "Approve all" }),
    ).toBeVisible();
    for (const id of ["edit-a", "edit-b"]) {
      const row = page.locator(`[data-approval-id="${id}"]`);
      await expect(
        row.getByRole("button", { name: "Deny", exact: true }),
      ).toBeVisible();
      await expect(
        row.getByRole("button", { name: "Approve", exact: true }),
      ).toBeVisible();
    }
    await page.evaluate(() => document.fonts.ready);
    await nextFrames(page, 2);
    const frame = await boxOf(column);
    const buttons = await column.getByRole("button").all();
    expect(buttons).toHaveLength(6);
    const boxes = await Promise.all(buttons.map((button) => boxOf(button)));
    for (const [index, box] of boxes.entries()) {
      expect(box.x).toBeGreaterThanOrEqual(frame.x);
      expect(box.x + box.width).toBeLessThanOrEqual(frame.x + frame.width);
      expect(box.width).toBeCloseTo(boxes[0].width, 0);
      if (index > 0)
        expect(box.y).toBeGreaterThanOrEqual(
          boxes[index - 1].y + boxes[index - 1].height,
        );
    }
  });
}
