import { expect, test, type Locator, type Page } from "@playwright/test";

import {
  boxOf,
  fixture,
  waitForFiniteAnimations,
  type Box,
} from "./support/fixtures.ts";

// The dialog is centred, so any change of height moves its top edge as well.
// It holds one box from the form to the signed-in account, on every width.

const VIEWPORTS = [
  { name: "a desktop", width: 1100, height: 760 },
  { name: "a phone", width: 375, height: 667 },
] as const;
const PROVIDERS = ["claude-code", "codex"] as const;

async function openDialog(page: Page, query: string): Promise<Locator> {
  await page.goto(`${fixture("add-profile-dialog")}?provider=${query}`);
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("button", { name: "Sign in" })).toBeEnabled();
  await waitForFiniteAnimations(page);
  return dialog;
}

async function untilWaiting(page: Page, dialog: Locator): Promise<Box[]> {
  const boxes = [await boxOf(dialog)];
  await dialog.getByRole("button", { name: "Sign in" }).click();
  await expect(dialog.getByText("Opening the sign-in page…")).toBeVisible();
  boxes.push(await boxOf(dialog));
  await page.evaluate(() => window.dispatchEvent(new Event("start-sign-in")));
  await expect(
    dialog.getByRole("button", { name: "Copy sign-in link" }),
  ).toBeVisible();
  boxes.push(await boxOf(dialog));
  return boxes;
}

async function endSignIn(
  page: Page,
  end: "signed-in" | "not-finished" | "not-named" | "code-rejected",
): Promise<void> {
  await page.evaluate(
    (detail) =>
      window.dispatchEvent(new CustomEvent("end-sign-in", { detail })),
    end,
  );
}

for (const { name, width, height } of VIEWPORTS) {
  test.describe(`on ${name}`, () => {
    test.use({ viewport: { width, height } });

    for (const provider of PROVIDERS) {
      test(`${provider} keeps one box from the form to the signed-in account`, async ({
        page,
      }) => {
        const dialog = await openDialog(page, provider);
        const boxes = await untilWaiting(page, dialog);
        await endSignIn(page, "signed-in");
        await expect(dialog.getByText("Finishing profile setup")).toBeVisible();
        boxes.push(await boxOf(dialog));

        expect(boxes).toEqual(boxes.map(() => boxes[0]));
        expect(boxes[0].y).toBeGreaterThanOrEqual(0);
        expect(boxes[0].y + boxes[0].height).toBeLessThanOrEqual(height);
      });
    }

    test("a sign-in that did not finish keeps the box too", async ({
      page,
    }) => {
      const dialog = await openDialog(page, "claude-code");
      const [box] = await untilWaiting(page, dialog);
      await endSignIn(page, "not-finished");
      await expect(dialog.getByRole("button", { name: "Retry" })).toBeVisible();

      expect(await boxOf(dialog)).toEqual(box);
    });

    test("an account that is not ready yet and a long name keep the box too", async ({
      page,
    }) => {
      const dialog = await openDialog(page, "claude-code&names");
      const [box] = await untilWaiting(page, dialog);
      await endSignIn(page, "not-named");
      await expect(dialog.getByText("Not ready yet")).toBeVisible();
      expect(await boxOf(dialog)).toEqual(box);

      await endSignIn(page, "signed-in");
      await expect(dialog.getByText(/^Signed in as The shared/)).toBeVisible();
      expect(await boxOf(dialog)).toEqual(box);
    });

    test("a color another profile uses keeps the box too", async ({ page }) => {
      const dialog = await openDialog(page, "claude-code");
      const box = await boxOf(dialog);
      await dialog
        .getByRole("button", { name: /^Use color/ })
        .first()
        .click();
      await expect(dialog.getByText("Already used by Work")).toBeVisible();
      expect(await boxOf(dialog)).toEqual(box);
    });

    test("a computer that answers after the dialog opened keeps the box too", async ({
      page,
    }) => {
      await page.goto(
        `${fixture("add-profile-dialog")}?provider=claude-code&unanswered`,
      );
      const dialog = page.getByRole("dialog");
      const signIn = dialog.getByRole("button", { name: "Sign in" });
      await expect(signIn).toBeDisabled();
      await waitForFiniteAnimations(page);
      const box = await boxOf(dialog);

      await page.evaluate(() =>
        window.dispatchEvent(new Event("computer-answers")),
      );
      await expect(signIn).toBeEnabled();
      const boxes = await untilWaiting(page, dialog);
      await expect(dialog.getByText("7CH1-OXNVU")).toBeVisible();
      expect(boxes).toEqual(boxes.map(() => box));
    });

    test("a code that did not work keeps the box too", async ({ page }) => {
      const dialog = await openDialog(page, "claude-code");
      const [box] = await untilWaiting(page, dialog);
      const code = dialog.getByRole("textbox", { name: "Paste the code" });

      await code.fill("abc");
      await expect(dialog.getByText("The code should look like")).toBeVisible();
      expect(await boxOf(dialog)).toEqual(box);

      await code.fill("abc#xyz");
      await code.press("Enter");
      await expect(dialog.getByText("Couldn't send the code")).toBeVisible();
      expect(await boxOf(dialog)).toEqual(box);

      await endSignIn(page, "code-rejected");
      await expect(dialog.getByText("That code didn't work")).toBeVisible();
      await expect(code).toBeVisible();
      expect(await boxOf(dialog)).toEqual(box);
    });
  });
}
