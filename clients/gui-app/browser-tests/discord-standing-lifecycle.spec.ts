import { expect, test } from "@playwright/test";
import {
  boxOf,
  centreOf,
  fixture,
  nextFrames,
  type Box,
} from "./support/fixtures.ts";

declare global {
  interface Window {
    __discordStandingLifecycle?: {
      resolveInitial(): void;
      isSettled(): boolean;
      removeGrant(): Promise<void>;
    };
  }
}

const STANDING_LABEL =
  "Allow this bot to join other Discord servers without asking";

const COLUMN_WIDTHS = [158, 335, 390, 480, 520, 600, 780] as const;

for (const placement of ["top", "bottom"] as const) {
  test(`Discord standing keeps Not now anchored at all seven column widths (${placement})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1200, height: 844 });
    await page.goto(`${fixture("discord-standing-lifecycle")}?width=780`);
    const column = page.getByTestId("request-column");
    // Model a chat following its last item: the lower edge stays put
    // even when the row grows or shrinks after a permission read.
    if (placement === "bottom") {
      await page.addStyleTag({
        content:
          '[data-testid="request-column"] { position: fixed; bottom: 0; inset-inline: 0; }',
      });
    }
    await expect(
      page.getByRole("button", { name: "Allow", exact: true }),
    ).toBeVisible();
    const notNow = page.getByRole("button", { name: "Not now", exact: true });
    await expect(notNow).toBeVisible();
    const reserved = page.getByText(STANDING_LABEL, { exact: true });
    const grant = page.getByRole("button", {
      name: STANDING_LABEL,
      exact: true,
    });
    const initial = new Map<number, { card: Box; dismiss: Box }>();

    for (const state of ["loading", "granted", "revoked"] as const) {
      if (state === "granted") {
        await page.evaluate(() =>
          window.__discordStandingLifecycle?.resolveInitial(),
        );
        await page.waitForFunction(
          () => window.__discordStandingLifecycle?.isSettled() === true,
        );
        await nextFrames(page, 2);
      }
      if (state === "revoked") {
        await page.evaluate(() =>
          window.__discordStandingLifecycle?.removeGrant(),
        );
        await expect(grant).toBeVisible();
      } else {
        await expect(reserved).toBeDisabled();
        await expect(reserved).toHaveAttribute("aria-hidden", "true");
        await expect(reserved).toBeHidden();
        await expect(grant).toHaveCount(0);
      }

      for (const width of COLUMN_WIDTHS) {
        await column.evaluate((element, nextWidth) => {
          element.style.width = `${String(nextWidth)}px`;
        }, width);
        await nextFrames(page, 2);
        const card = await boxOf(column);
        const dismiss = await boxOf(notNow);
        expect(card.width).toBe(width);
        if (placement === "bottom")
          expect(card.y + card.height).toBeCloseTo(844, 0);
        else expect(card.y).toBe(0);
        if (state === "loading") initial.set(width, { card, dismiss });
        else
          expect({ card, dismiss }, `${state} at ${width}px`).toEqual(
            initial.get(width),
          );

        const centre = await centreOf(notNow);
        expect(
          await notNow.evaluate(
            (button, point) =>
              button.contains(document.elementFromPoint(point.x, point.y)),
            centre,
          ),
        ).toBe(true);
        if (state === "revoked") {
          expect((await boxOf(grant)).y).toBeGreaterThanOrEqual(
            dismiss.y + dismiss.height,
          );
        }
      }
    }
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
