import { expect, test, type Locator, type Page } from "@playwright/test";
import { boxOf, centreOf, fixture, nextFrames } from "./support/fixtures.ts";

declare global {
  interface Window {
    migrationInvitation: {
      invite: () => void;
      openTask: () => void;
      links: readonly string[];
      requestedMove: () => boolean;
    };
  }
}

async function settle(page: Page, element: Locator): Promise<void> {
  await expect(element).toBeVisible();
  await nextFrames(page, 2);
  await element.evaluate(async (node) => {
    await Promise.allSettled(
      node.getAnimations().map((animation) => animation.finished),
    );
  });
}

async function expectHit(control: Locator): Promise<void> {
  const centre = await centreOf(control);
  expect(
    await control.evaluate(
      (node, point) =>
        node.contains(document.elementFromPoint(point.x, point.y)),
      centre,
    ),
    control.toString(),
  ).toBe(true);
}

async function openTogether(
  page: Page,
  view: "lesson" | "wait",
  first: "invitation" | "window",
) {
  await page.goto(`${fixture("migration-invitation")}?${view}`);
  await page.waitForFunction(() => "migrationInvitation" in window);
  const invitation = page
    .locator("[data-sonner-toast]")
    .filter({ hasText: "Move this computer to Personal" });
  const dialog = page.getByRole("dialog");
  const invite = async () => {
    await page.evaluate(() => window.migrationInvitation.invite());
    await settle(page, invitation);
  };
  const open = async () => {
    await page.evaluate(() => window.migrationInvitation.openTask());
    await settle(page, dialog);
  };
  if (first === "invitation") {
    await invite();
    await open();
  } else {
    await open();
    await invite();
  }

  return { dialog, invitation };
}

for (const width of [1280, 1440, 700, 390]) {
  const height = width === 1440 ? 900 : 800;
  for (const view of ["lesson", "wait"] as const) {
    for (const first of ["invitation", "window"] as const) {
      test(`${width}×${height} keeps the migration ${view} buttons clear with the ${first} first`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height });
        const { dialog, invitation } = await openTogether(page, view, first);
        const footer = dialog.locator('[data-slot="dialog-footer"]');
        const top = (await boxOf(footer)).y;
        // Below 768 px notices stand under the header and never move.
        const underHeader = width < 768;
        const start = (await boxOf(invitation)).y;
        const bottom = async () => {
          const box = await boxOf(invitation);
          return box.y + box.height;
        };
        if (underHeader) {
          expect(start).toBeGreaterThanOrEqual(40);
          expect(start).toBeLessThan(100);
          expect(await bottom()).toBeLessThanOrEqual(top - 8);
        } else {
          // The opening zoom is on the parent. Check the gap after it ends.
          await expect
            .poll(async () => Math.round(top - (await bottom())), {
              timeout: 2000,
            })
            .toBe(8);
        }
        const move = invitation.getByText("Move to Personal", { exact: true });
        const later = invitation.getByText("Later", { exact: true });
        await expectHit(move);
        await expectHit(later);
        if (view === "lesson") {
          const learn = footer.getByRole("link", { name: "Learn more" });
          await expectHit(learn);
          await learn.click();
          await expect
            .poll(() => page.evaluate(() => window.migrationInvitation.links))
            .toContain("https://docs.traycer.ai/panels/agents");
        } else {
          await expectHit(footer.getByRole("progressbar"));
        }
        const finish = footer.getByRole("button", {
          name: view === "lesson" ? "Continue" : "Close",
          exact: true,
        });
        await expectHit(finish);
        await finish.click();
        await expect(dialog).toBeHidden();
        if (underHeader) expect((await boxOf(invitation)).y).toBe(start);
        else await expect.poll(bottom).toBe(height - 24);
      });
    }
  }
}

for (const action of ["Move to Personal", "Later"]) {
  test(`${action} works while the migration window is still open`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const { dialog, invitation } = await openTogether(
      page,
      "lesson",
      "invitation",
    );
    await invitation.getByText(action, { exact: true }).click();
    await expect(invitation).toBeHidden();
    await expect(dialog).toBeVisible();
    expect(
      await page.evaluate(() => window.migrationInvitation.requestedMove()),
    ).toBe(action === "Move to Personal");
  });
}
