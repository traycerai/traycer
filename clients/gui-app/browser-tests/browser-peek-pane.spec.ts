import { expect, test } from "@playwright/test";

import { boxOf, centreOf, fixture, nextFrames } from "./support/fixtures.ts";

test("Continue here and Reconnecting leave the pane, picture and centre target in place", async ({
  page,
}) => {
  await page.clock.install();
  await page.goto(fixture("browser-peek-pane"));
  const area = page.locator("[data-browser-viewport-area]");
  const picture = page.getByAltText("Browser screencast");
  const surface = page.locator("[data-screencast-surface]");
  const continueHere = page.getByRole("button", { name: "Continue here" });
  const reconnecting = page.getByText("Reconnecting", { exact: true });
  const widthInput = page.getByRole("spinbutton", { name: "Viewport width" });
  await expect(picture).toHaveJSProperty("naturalWidth", 800);
  await expect(widthInput).toHaveCount(0);
  await expect(continueHere).toHaveCount(0);
  await expect(reconnecting).toHaveCount(0);
  await nextFrames(page, 2);

  // The baseline is taken before any editor opens.
  const initial = { area: await boxOf(area), picture: await boxOf(picture) };
  expect(initial.area.width).toBeGreaterThan(0);
  expect(initial.area.height).toBeGreaterThan(0);
  expect(initial.picture.width).toBeGreaterThan(0);
  expect(initial.picture.height).toBeGreaterThan(0);
  const centre = await centreOf(picture);
  const centreHitsSurface = (): Promise<boolean> =>
    surface.evaluate(
      (element, point) =>
        document
          .elementFromPoint(point.x, point.y)
          ?.closest("[data-screencast-surface]") === element,
      centre,
    );
  expect(await centreHitsSurface()).toBe(true);

  const expectUnmoved = async (when: string): Promise<void> => {
    await nextFrames(page, 2);
    await expect(widthInput, when).toHaveCount(0);
    await expect(picture, when).toBeVisible();
    expect.soft(await boxOf(area), `${when}: pane`).toEqual(initial.area);
    expect
      .soft(await boxOf(picture), `${when}: picture`)
      .toEqual(initial.picture);
    expect.soft(await centreHitsSurface(), `${when}: centre`).toBe(true);
  };

  await page.getByRole("button", { name: "Show offer" }).click();
  await expect(continueHere).toBeVisible();
  await expectUnmoved("with Continue here");

  await page.getByRole("button", { name: "Clear offer" }).click();
  await expect(continueHere).toHaveCount(0);
  await expectUnmoved("after Continue here");

  await page.getByRole("button", { name: "Disconnect" }).click();
  await page.clock.fastForward(5_001);
  await expect(reconnecting).toBeVisible();
  await expectUnmoved("while Reconnecting");

  await page.getByRole("button", { name: "Reconnect" }).click();
  await expect(reconnecting).toHaveCount(0);
  await expectUnmoved("after Reconnecting");

  // The size row opens only when asked. Read the dimensions, then close it.
  await page.getByRole("button", { name: "Responsive viewport" }).click();
  await expect(widthInput).toHaveValue("800");
  await expect(
    page.getByRole("spinbutton", { name: "Viewport height" }),
  ).toHaveValue("600");
  await page.getByRole("button", { name: "Close size controls" }).click();
  await expect(widthInput).toHaveCount(0);
  await expectUnmoved("after opening and closing the size editor");
});
