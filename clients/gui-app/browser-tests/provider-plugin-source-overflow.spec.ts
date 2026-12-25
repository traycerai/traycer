import { expect, test } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";

// A plugin installed from a folder reports that folder as its source. The two
// real plugin lists (`provider-plugin-source-overflow.html`) must fit it into
// the row: unshrunk, it carried the switch and the remove button out of the
// card and made the whole tab scroll sideways. jsdom has no layout to see it.

for (const width of [900, 390]) {
  for (const list of ["host-list", "provider-list"]) {
    test(`a long plugin source stays inside its row (${list}, ${String(width)}px)`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 700 });
      await page.goto(fixture("provider-plugin-source-overflow"));
      const box = page.getByTestId(list);
      const row = box
        .getByRole("listitem")
        .filter({ has: page.getByText("long-source", { exact: true }) });
      const remove = row.getByRole("button", { name: "Remove long-source" });
      await expect(remove).toBeVisible();

      expect(
        await box.evaluate((node) => node.scrollWidth - node.clientWidth),
      ).toBe(0);

      const [rowBox, removeBox, nameBox] = await Promise.all([
        row.boundingBox(),
        remove.boundingBox(),
        row.getByText("long-source", { exact: true }).boundingBox(),
      ]);
      if (rowBox === null || removeBox === null || nameBox === null) {
        throw new Error("no layout boxes");
      }
      expect(removeBox.x + removeBox.width).toBeLessThanOrEqual(
        rowBox.x + rowBox.width,
      );
      // Beside the name, not wrapped onto a line of its own.
      expect(removeBox.y).toBeLessThan(nameBox.y + nameBox.height);
    });
  }
}

test("a shortened plugin source shows in full on hover", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 700 });
  await page.goto(fixture("provider-plugin-source-overflow"));
  const list = page.getByTestId("host-list");
  await list.getByText(/^\/synthetic\/home/).hover();
  await expect(page.getByRole("tooltip")).toContainText(
    "/fixture-marketplace/long-source/1.9.0",
  );
});
