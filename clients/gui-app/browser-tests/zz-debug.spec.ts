import { test } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

test("debug tap", async ({ page }) => {
  const logs: string[] = [];
  page.on("console", (m) => logs.push(`console ${m.type()}: ${m.text()}`));
  page.on("pageerror", (e) => logs.push(`pageerror: ${e.message}`));
  await page.goto(`${fixture("task-panel-tabs")}?drawer=1&view=artifacts&tree=1`);
  await page.waitForFunction(() => window.__taskPanelProbe !== undefined);
  await nextFrames(page, 6);
  await page.evaluate(() => {
    for (const type of ["pointerdown", "pointerup", "touchstart", "touchend", "click", "contextmenu"]) {
      document.addEventListener(type, (event) => {
        const el = event.target as HTMLElement;
        console.log(`${type} ${el.tagName} ${el.getAttribute("data-testid") ?? ""} prevented=${String(event.defaultPrevented)}`);
      }, true);
    }
  });
  const row = page.getByTestId("epic-sidebar-item-task-panel-tabs-plan");
  console.log("row box", JSON.stringify(await row.boundingBox()));
  await row.tap({ force: true });
  await page.waitForTimeout(1500);
  console.log("close", await page.evaluate(() => window.__taskPanelProbe?.closeCount()));
  console.log("tiles", JSON.stringify(await page.evaluate(() => window.__taskPanelProbe?.openedTiles())));
  console.log(logs.join("\n"));
});
declare global { interface Window { __taskPanelProbe?: { readonly closeCount: () => number; readonly openedTiles: () => ReadonlyArray<string> } } }
