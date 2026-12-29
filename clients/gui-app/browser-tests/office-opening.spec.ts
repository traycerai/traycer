import { expect, test, type Locator } from "@playwright/test";
import { fixture } from "./support/fixtures.ts";

async function hasPaintedFloor(canvas: Locator): Promise<boolean> {
  return canvas.evaluate((node) => {
    if (!(node instanceof HTMLCanvasElement))
      throw new Error("expected the office canvas");
    const context = node.getContext("2d");
    if (context === null) throw new Error("expected a 2D context");
    return (
      context.getImageData(
        Math.floor(node.width / 2),
        Math.floor(node.height / 2),
        1,
        1,
      ).data[3] !== 0
    );
  });
}

test("opens the office after its messages are held", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${fixture("office-bot-mascots")}?opening=1`);
  const tile = page.locator("[data-comm-graph-frame]");
  const surface = tile.locator("canvas");
  await expect(tile.getByText("Loading messages")).toBeVisible();
  const peopleBefore = await tile
    .getByTestId(/^comm-graph-office-agent-/)
    .count();
  if (peopleBefore > 0) {
    // Capture the provisional floor as well when running this witness on the base.
    await expect.poll(() => hasPaintedFloor(surface)).toBe(true);
  }
  await tile.screenshot({ path: testInfo.outputPath("office-opening.png") });
  await page.getByRole("button", { name: "Deliver messages" }).click();
  await expect(tile.getByText("Loading messages")).toHaveCount(0);
  await expect(
    tile.getByTestId("comm-graph-office-agent-preview-worker-120"),
  ).toBeAttached();
  await expect.poll(() => hasPaintedFloor(surface)).toBe(true);
  await tile.screenshot({ path: testInfo.outputPath("office-loaded.png") });

  expect(peopleBefore).toBe(0);
  await expect(surface).toHaveAttribute("data-visible-person", "true");
});
