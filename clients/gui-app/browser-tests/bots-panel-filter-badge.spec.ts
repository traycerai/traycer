import { expect, test, type Page } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";

async function open(page: Page, query: string): Promise<void> {
  await page.goto(`${fixture("bots-panel-list")}${query}`);
  await page.waitForFunction(() => window.__botsPanelProbe?.ready === true);
  await nextFrames(page, 6);
}

async function toggleStatus(
  page: Page,
  status: "Needs you" | "Unread",
): Promise<void> {
  const trigger = page.getByTestId("task-panel-bots-filter").first();
  if ((await page.getByRole("menu").count()) === 0) await trigger.click();
  await page
    .getByRole("menuitemcheckbox", { name: new RegExp(`^${status} ·`) })
    .click();
}

for (const form of [
  { name: "desktop", width: 1280, height: 800, suffix: "" },
  { name: "phone drawer", width: 390, height: 844, suffix: "&drawer=1" },
]) {
  test.describe(form.name, () => {
    test.use({
      viewport: { width: form.width, height: form.height },
      colorScheme: "dark",
    });

    test("hides archived and worker rows until Unread is selected", async ({
      page,
    }, testInfo) => {
      await open(page, `?pending=hidden${form.suffix}`);
      const archivedOrWorker = page.getByText(/Archived ·|Worker ·/);
      await expect(archivedOrWorker).toHaveCount(0);
      await expect(page.getByText(/Open \(/)).toHaveCount(0);
      await toggleStatus(page, "Unread");
      await expect(archivedOrWorker).toHaveCount(25);
      await page.screenshot({
        path: testInfo.outputPath("unread-archived-and-worker.png"),
      });
    });

    test("shows the whole badge with two filters on", async ({
      page,
    }, testInfo) => {
      await open(page, `?pending=all${form.suffix}`);
      await toggleStatus(page, "Needs you");
      await toggleStatus(page, "Unread");
      await page.keyboard.press("Escape");
      const filter = page.getByTestId("task-panel-bots-filter").first();
      const badge = filter.getByText("2", { exact: true });
      await expect(badge).toBeVisible();
      const hitTests = await badge.evaluate((element) => {
        element.style.pointerEvents = "auto";
        const rect = element.getBoundingClientRect();
        return [
          [rect.left + rect.width / 2, rect.top + rect.height / 2],
          [rect.left + rect.width / 2, rect.top + 1],
        ].map(([x, y]) => document.elementFromPoint(x, y) === element);
      });
      expect(hitTests).toEqual([true, true]);
      await page.screenshot({
        path: testInfo.outputPath("two-filter-badge.png"),
      });
    });
  });
}

test.describe("desktop folded header", () => {
  test.use({ viewport: { width: 1280, height: 800 }, colorScheme: "dark" });

  for (const width of [240, 345]) {
    test(`keeps the folded Bots header controls inside a ${width}px section with two filters`, async ({
      page,
    }) => {
      await open(page, "?pending=all");
      await toggleStatus(page, "Needs you");
      await toggleStatus(page, "Unread");
      await page.keyboard.press("Escape");
      await page.evaluate(
        `import("/src/stores/epics/left-panel-store.ts").then((m) => { m.useLeftPanelStore.setState({ sidebarWidthPx: ${width} }); })`,
      );
      const expandArtifacts = page.getByRole("button", {
        name: "Expand Artifacts",
      });
      if (await expandArtifacts.count()) await expandArtifacts.click();
      await page.getByRole("button", { name: "Collapse Bots" }).click();
      const section = page.getByTestId("epic-left-panel-section-bots");
      const controls = [
        page.getByRole("button", { name: "Expand Bots" }),
        page.getByRole("button", { name: /Bots \d+/ }),
        page.getByTestId("task-panel-bots-filter"),
      ];
      const boxes = await Promise.all(
        controls.map((control) => control.boundingBox()),
      );
      const sectionBox = await section.boundingBox();
      const placedBoxes = boxes.filter(
        (box): box is Exclude<typeof box, null> => box !== null,
      );
      if (sectionBox === null || placedBoxes.length !== boxes.length) {
        throw new Error("the folded Bots header is missing a laid-out control");
      }
      for (const box of placedBoxes) {
        expect(box.x).toBeGreaterThanOrEqual(sectionBox.x);
        expect(box.x + box.width).toBeLessThanOrEqual(
          sectionBox.x + sectionBox.width + 0.5,
        );
        expect(box.y).toBeGreaterThanOrEqual(sectionBox.y);
        expect(box.y + box.height).toBeLessThanOrEqual(
          sectionBox.y + sectionBox.height + 0.5,
        );
      }
      for (let left = 0; left < placedBoxes.length; left += 1) {
        for (let right = left + 1; right < placedBoxes.length; right += 1) {
          expect(
            placedBoxes[left].x + placedBoxes[left].width <=
              placedBoxes[right].x ||
              placedBoxes[right].x + placedBoxes[right].width <=
                placedBoxes[left].x,
          ).toBe(true);
        }
      }
      const title = page.getByText("Bots", { exact: true });
      const titleFits = await title.evaluate(
        (element) =>
          element.scrollWidth <= element.clientWidth && element.clientWidth > 0,
      );
      expect(titleFits).toBe(true);
    });
  }
});
