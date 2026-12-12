import { test } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

test("debug fold", async ({ page }) => {
  const logs: string[] = [];
  page.on("console", (m) => { if (m.type() === "log") logs.push(m.text()); });
  await page.goto(`${fixture("task-panel-tabs")}?drawer=1&view=artifacts&tree=1`);
  await page.waitForFunction(() => window.__taskPanelProbe !== undefined);
  await nextFrames(page, 6);
  await page.evaluate(() => {
    for (const type of ["pointerdown", "click"]) {
      document.addEventListener(type, (event) => {
        const el = event.target as HTMLElement;
        console.log(`${type} ${el.tagName} ${el.getAttribute("data-testid") ?? ""}`);
      }, true);
    }
  });
  const chevOf = (id: string) => page.getByTestId(`epic-sidebar-item-task-panel-tabs-${id}`).getByTestId("tree-finger-chevron");
  const state = async (label: string) => {
    logs.push(`${label} items=${await page.locator('[data-testid^="epic-sidebar-item-"]').evaluateAll((els) => els.map((e) => e.getAttribute("data-testid")?.replace("epic-sidebar-item-task-panel-tabs-", "")).join(","))} tiles=${JSON.stringify(await page.evaluate(() => window.__taskPanelProbe?.openedTiles()))}`);
  };
  await state("start");
  await chevOf("ticket").tap({ force: true });
  await page.waitForTimeout(1200);
  await state("sub unfolded");
  await chevOf("plan").tap({ force: true });
  await page.waitForTimeout(1200);
  await state("plan folded");
  const b = await chevOf("plan").boundingBox();
  logs.push(`plan chevron ${JSON.stringify(b)} hit=${await page.evaluate((box) => { if (!box) return "none"; const e = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2); return `${e?.tagName} ${e?.getAttribute("data-testid") ?? ""}`; }, b)}`);
  await chevOf("plan").tap({ force: true });
  await page.waitForTimeout(1200);
  await state("plan unfolded");
  console.log("LOGS\n" + logs.join("\n"));
});
declare global { interface Window { __taskPanelProbe?: { readonly closeCount: () => number; readonly openedTiles: () => ReadonlyArray<string> } } }
