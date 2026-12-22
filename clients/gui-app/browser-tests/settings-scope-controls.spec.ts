import { expect, test } from "@playwright/test";
import { boxOf, fixture } from "./support/fixtures.ts";

test("the environment and host halves share one box and meet on a straight edge", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1000, height: 400 });
  await page.goto(fixture("settings-scope-controls"));
  const group = page.getByRole("group", { name: "Editing scope" });
  const environment = page.getByRole("button", { name: "Environment" });
  const host = page.getByTestId("settings-scope-host");

  const expectJoined = async (): Promise<void> => {
    const left = await boxOf(environment);
    const right = await boxOf(host);
    expect(right.x).toBeCloseTo(left.x + left.width, 0);
    expect(right.y).toBe(left.y);
    expect(right.height).toBe(left.height);
    for (const half of [environment, host]) {
      await expect(half).toHaveCSS("border-radius", "0px");
      await expect(half).toHaveCSS("border-top-width", "0px");
    }
    // One box holds both, with nothing between its edge and either half.
    const box = await boxOf(group);
    expect(left.x - box.x).toBe(1);
    expect(box.x + box.width - (right.x + right.width)).toBeCloseTo(1, 0);
    expect(box.height - left.height).toBe(2);
  };
  await expectJoined();

  await host.click();
  await page.getByRole("menuitem", { name: /build-remote-vm/ }).click();
  await expect(host).toHaveAttribute("aria-pressed", "true");
  await expectJoined();
});
