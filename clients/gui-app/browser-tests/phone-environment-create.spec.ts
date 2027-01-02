import { expect, test } from "@playwright/test";
import { fixture, settledLayer } from "./support/fixtures.ts";

test("a long name leaves the selected member's role visible on the phone", async ({
  page,
}) => {
  const name = "AlexandraMontgomeryEngineeringPlatformGroup";
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto(fixture("phone-environment-create"));
  const dialog = await settledLayer(page, page.getByRole("dialog"));
  await dialog.getByRole("radio", { name: "People I choose" }).click();
  await dialog.getByRole("checkbox", { name }).click();
  const role = dialog.getByRole("combobox", { name: "Role for " + name });
  for (const width of [320, 375, 390]) {
    await page.setViewportSize({ width, height: 720 });
    await expect(role).toBeInViewport({ ratio: 1 });
    expect(
      await dialog
        .getByText(name, { exact: true })
        .evaluate(
          (node) => node.clientWidth > 0 && node.clientWidth < node.scrollWidth,
        ),
    ).toBe(true);
    await role.click();
    await page.getByRole("option", { name: "Editor" }).click();
    await expect(role).toHaveText("Editor");
  }
});
