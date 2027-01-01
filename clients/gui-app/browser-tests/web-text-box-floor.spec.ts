import { expect, test, type Page } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";

/** The text size of every text box on the page, in px. */
async function textSizes(page: Page, search: string): Promise<number[]> {
  await page.goto(`${fixture("web-text-box-floor")}${search}`);
  const boxes = page.getByRole("textbox");
  // Three inputs, four textareas and the message box.
  await expect(boxes).toHaveCount(8);
  return boxes.evaluateAll((elements) =>
    elements.map((element) => parseFloat(getComputedStyle(element).fontSize)),
  );
}

test.describe("on a touch screen", () => {
  test.use({
    viewport: { width: 390, height: 800 },
    hasTouch: true,
    isMobile: true,
  });

  test("the website's text boxes are all 16px or more, and the other shells keep theirs", async ({
    page,
  }) => {
    const elsewhere = await textSizes(page, "");
    expect(Math.min(...elsewhere)).toBeLessThan(16);

    const website = await textSizes(page, "?web");
    expect(Math.min(...website)).toBeGreaterThanOrEqual(16);
  });
});

test("with a mouse the website's text boxes keep their sizes", async ({
  page,
}) => {
  const elsewhere = await textSizes(page, "");

  expect(await textSizes(page, "?web")).toEqual(elsewhere);
});
